-- Une clientes duplicados: mueve todo su historial al cliente que se conserva y elimina los demás.
CREATE OR REPLACE FUNCTION public.merge_customers(p_business_id uuid, p_keep_id uuid, p_merge_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ids uuid[];
  v_balance numeric := 0;
  v_points integer := 0;
  v_acc_balance numeric := 0;
  r record;
BEGIN
  IF p_business_id IS DISTINCT FROM public.get_user_business_id() THEN RAISE EXCEPTION 'Negocio invalido'; END IF;
  v_ids := array_remove(p_merge_ids, p_keep_id);
  IF coalesce(array_length(v_ids, 1), 0) = 0 THEN RAISE EXCEPTION 'No hay clientes para unir'; END IF;
  IF (SELECT count(*) FROM customers WHERE business_id = p_business_id AND id = ANY (v_ids || p_keep_id)) <> array_length(v_ids, 1) + 1 THEN
    RAISE EXCEPTION 'Algun cliente no existe o pertenece a otro negocio';
  END IF;

  -- Todas las tablas que apuntan a un cliente, salvo la cuenta corriente (se suma aparte).
  FOR r IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = 'public' AND c.column_name = 'customer_id' AND c.table_name <> 'customer_accounts'
  LOOP
    EXECUTE format('UPDATE public.%I SET customer_id = $1 WHERE customer_id = ANY ($2)', r.table_name) USING p_keep_id, v_ids;
  END LOOP;

  SELECT coalesce(sum(balance), 0) INTO v_acc_balance FROM customer_accounts WHERE business_id = p_business_id AND customer_id = ANY (v_ids);
  IF v_acc_balance <> 0 OR EXISTS (SELECT 1 FROM customer_accounts WHERE customer_id = ANY (v_ids)) THEN
    INSERT INTO customer_accounts (business_id, customer_id, balance) VALUES (p_business_id, p_keep_id, v_acc_balance)
    ON CONFLICT (business_id, customer_id) DO UPDATE SET balance = customer_accounts.balance + EXCLUDED.balance, updated_at = now();
    DELETE FROM customer_accounts WHERE customer_id = ANY (v_ids);
  END IF;

  SELECT coalesce(sum(balance), 0), coalesce(sum(loyalty_points), 0) INTO v_balance, v_points
  FROM customers WHERE id = ANY (v_ids);

  UPDATE customers k SET
    balance = k.balance + v_balance,
    loyalty_points = k.loyalty_points + v_points,
    phone = coalesce(nullif(k.phone, ''), (SELECT m.phone FROM customers m WHERE m.id = ANY (v_ids) AND nullif(m.phone, '') IS NOT NULL LIMIT 1)),
    email = coalesce(nullif(k.email, ''), (SELECT m.email FROM customers m WHERE m.id = ANY (v_ids) AND nullif(m.email, '') IS NOT NULL LIMIT 1)),
    address = coalesce(nullif(k.address, ''), (SELECT m.address FROM customers m WHERE m.id = ANY (v_ids) AND nullif(m.address, '') IS NOT NULL LIMIT 1))
  WHERE k.id = p_keep_id;

  DELETE FROM customers WHERE id = ANY (v_ids) AND business_id = p_business_id;
  RETURN jsonb_build_object('ok', true, 'merged', array_length(v_ids, 1));
END;
$$;
REVOKE ALL ON FUNCTION public.merge_customers(uuid, uuid, uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.merge_customers(uuid, uuid, uuid[]) TO authenticated;
