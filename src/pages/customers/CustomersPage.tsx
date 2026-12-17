import { useState, useEffect, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/sync/syncEngine'
import { getLocalCustomers } from '@/sync/storage'
import { isOnline, withSyncNote } from '@/sync/connectivity'
import { cachedQuery } from '@/sync/remote'
import { usePlan } from '@/hooks/usePlan'
import { creditScore, GRADE_STYLES, type ChargeLite } from '@/features/customers/creditScore'
import { useAuthStore } from '@/stores/authStore'
import { useBusinessStore } from '@/stores/businessStore'
import { findDuplicateGroups, suggestKeep } from '@/features/customers/duplicates'
import { expireReadCache } from '@/sync/remote'
import { downloadStatementExcel, downloadStatementPdf, loadStatement } from '@/features/customers/accountStatement'
import {
  cleanNote,
  buildCustomerLedger,
  computeCreditSaleAllocations,
  formatSaleItemsSummary,
  normalizeSearchText,
  type CreditSaleAllocation,
  type CustomerPaymentRecord,
  type CustomerSaleWithItems,
} from '@/features/customers/accountLedger'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { toast } from 'sonner'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Badge from '@/components/ui/Badge'
import Modal from '@/components/ui/Modal'
import EmptyState from '@/components/ui/EmptyState'
import LoadingSpinner from '@/components/ui/LoadingSpinner'
import { SkeletonTable } from '@/components/ui/Skeleton'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/Table'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import type { Customer } from '@/types/database'
import { IVA_CONDITIONS, DOC_TIPOS } from '@/types/database'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import {
  Plus,
  Search,
  Users,
  Edit,
  Trash2,
  History,
  DollarSign,
  Phone,
  Mail,
  MapPin,
  FileText,
  CheckCircle2,
  Clock,
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
} from 'lucide-react'

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Efectivo',
  debit: 'Débito',
  credit: 'Crédito',
  transfer: 'Transferencia',
  account: 'Cta. Cte.',
  card: 'Tarjeta',
}

const customerSchema = z.object({
  name: z.string().min(1, 'Nombre requerido'),
  phone: z.string().optional(),
  email: z.string().email('Email inválido').optional().or(z.literal('')),
  address: z.string().optional(),
  doc_tipo: z.string().optional(),
  doc_nro: z.string().optional(),
  iva_condition: z.string().optional(),
  credit_limit: z.string().optional(),
  is_wholesale: z.boolean().optional(),
})

type CustomerForm = z.infer<typeof customerSchema>

export default function CustomersPage() {
  const { profile } = useAuthStore()
  const { isPremium } = usePlan()
  const [customers, setCustomers] = useState<Customer[]>([])
  // Cargos de cuenta corriente del último año, para calificar a cada cliente (Premium).
  const [chargesByCustomer, setChargesByCustomer] = useState<Map<string, ChargeLite[]>>(new Map())
  const [loading, setLoading] = useState(true)
  const [showMerge, setShowMerge] = useState(false)
  const [mergeKeep, setMergeKeep] = useState<Record<number, string>>({})
  const [merging, setMerging] = useState(false)
  const listFp = useRef('')
  const chargesFp = useRef('')
  const [search, setSearch] = useState('')
  const [searchParams] = useSearchParams()
  const [onlyWithDebt, setOnlyWithDebt] = useState(searchParams.get('deuda') === '1')
  const [showModal, setShowModal] = useState(false)
  const [showHistoryModal, setShowHistoryModal] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyTab, setHistoryTab] = useState<'credit' | 'ledger' | 'all'>('credit')
  const [creditStatusFilter, setCreditStatusFilter] = useState<'all' | 'pending' | 'paid'>('all')
  const [showPaymentModal, setShowPaymentModal] = useState(false)
  const [settlingAllocation, setSettlingAllocation] = useState<CreditSaleAllocation | null>(null)
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null)
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null)
  const [customerSales, setCustomerSales] = useState<CustomerSaleWithItems[]>([])
  const [paymentAmount, setPaymentAmount] = useState('')
  const [paymentDescription, setPaymentDescription] = useState('')
  const [customerPayments, setCustomerPayments] = useState<CustomerPaymentRecord[]>([])

  const { register, handleSubmit, reset, setValue, formState: { errors } } = useForm<CustomerForm>({
    resolver: zodResolver(customerSchema),
  })

  useEffect(() => {
    if (!profile?.business_id) return
    fetchCustomers()
    return syncEngine.onSynced(() => { fetchCustomers() })
  }, [profile?.business_id])

  // Primero lo que hay en este equipo (instantáneo y sin conexión), después el servidor.
  async function fetchCustomers() {
    try {
      await syncEngine.init()
      const sortByName = (list: Customer[]) => [...list].sort((a, b) => a.name.localeCompare(b.name, 'es'))
      // Evita redibujar la lista cuando una recarga en segundo plano trae lo mismo.
      const apply = (list: Customer[]) => {
        const fp = JSON.stringify(list.map((c: any) => [c.id, c.name, c.balance, c.credit_limit, c.phone, c.doc_nro, c.is_wholesale]))
        if (fp === listFp.current) return
        listFp.current = fp
        setCustomers(sortByName(list))
      }
      const local = await getLocalCustomers(profile!.business_id)
      if (local.length > 0) {
        apply(local as Customer[])
        setLoading(false)
      }
      const fresh = await syncEngine.pullLatestCustomers(profile!.business_id)
      apply(fresh as Customer[])
      if (isPremium) loadCharges()
    } catch (error) {
      console.error('[Customers] Error loading customers:', error)
      toast.error('Error al cargar clientes')
    } finally {
      setLoading(false)
    }
  }

  async function loadCharges() {
    const businessId = profile!.business_id
    const since = new Date(Date.now() - 365 * 86400000).toISOString()
    const { data } = await cachedQuery(`account_charges:${businessId}`, (supabase as any)
      .from('account_movements')
      .select('customer_id, amount, created_at')
      .eq('business_id', businessId)
      .eq('type', 'charge')
      .gte('created_at', since)
      .limit(10000))
    const map = new Map<string, ChargeLite[]>()
    for (const row of (data as any[]) ?? []) {
      const list = map.get(row.customer_id) ?? []
      list.push({ amount: Number(row.amount) || 0, created_at: row.created_at })
      map.set(row.customer_id, list)
    }
    const fp = JSON.stringify(((data as any[]) ?? []).map((r) => [r.customer_id, r.amount, r.created_at]))
    if (fp === chargesFp.current) return
    chargesFp.current = fp
    setChargesByCustomer(map)
  }

  const dupGroups = useMemo(() => findDuplicateGroups(customers as any[]) as Customer[][], [customers])

  async function mergeGroup(gi: number) {
    const group = dupGroups[gi]
    const keepId = mergeKeep[gi] || suggestKeep(group as any).id
    if (!isOnline()) { toast.error('Para unir clientes necesitás conexión'); return }
    if (!confirm(`Se unirán ${group.length} clientes en uno solo. Las ventas, cobros y deuda pasan al cliente que conservás y los demás se eliminan. No se puede deshacer. ¿Continuar?`)) return
    setMerging(true)
    try {
      const { error } = await (supabase as any).rpc('merge_customers', {
        p_business_id: profile!.business_id,
        p_keep_id: keepId,
        p_merge_ids: group.map((c) => c.id),
      })
      if (error) throw error
      toast.success('Clientes unidos')
      expireReadCache()
      await syncEngine.pullLatestCustomers(profile!.business_id, { forceRemote: true })
      await fetchCustomers()
      if (dupGroups.length <= 1) setShowMerge(false)
    } catch (e: any) {
      toast.error(e?.message || 'No se pudo unir los clientes')
    } finally {
      setMerging(false)
    }
  }

  function openCreate() {
    setEditingCustomer(null)
    reset({ name: '', phone: '', email: '', address: '', doc_tipo: '99', doc_nro: '', iva_condition: 'consumidor_final', credit_limit: '', is_wholesale: false })
    setShowModal(true)
  }

  function openEdit(customer: Customer) {
    setEditingCustomer(customer)
    setValue('name', customer.name)
    setValue('phone', customer.phone || '')
    setValue('email', customer.email || '')
    setValue('address', customer.address || '')
    setValue('doc_tipo', (customer as any).doc_tipo || '99')
    setValue('doc_nro', (customer as any).doc_nro || '')
    setValue('iva_condition', (customer as any).iva_condition || 'consumidor_final')
    setValue('credit_limit', (customer as any).credit_limit ? String((customer as any).credit_limit) : '')
    setValue('is_wholesale', !!(customer as any).is_wholesale)
    setShowModal(true)
  }

  async function viewHistory(customer: Customer, keepTab = false) {
    if (!isOnline()) {
      toast.info('El historial del cliente se consulta en el servidor. Disponible al volver la conexión.')
      return
    }
    setSelectedCustomer(customer)
    if (!keepTab) {
      setHistoryTab('credit')
      setCreditStatusFilter('all')
    }
    setShowHistoryModal(true)
    setHistoryLoading(true)
    try {
      const [salesRes, paymentsRes] = await Promise.all([
        supabase
          .from('sales')
          .select('*, sale_items(*, product:products(id, name, code))')
          .eq('business_id', profile!.business_id)
          .eq('customer_id', customer.id)
          .order('created_at', { ascending: false })
          .limit(200),
        supabase
          .from('customer_payments')
          .select('*')
          .eq('customer_id', customer.id)
          .order('created_at', { ascending: false })
          .limit(200),
      ])
      setCustomerSales((salesRes.data as unknown as CustomerSaleWithItems[]) || [])
      setCustomerPayments((paymentsRes.data || []).map(payment => ({
        id: payment.id,
        amount: Number(payment.amount) || 0,
        description: payment.notes || '',
        created_at: payment.created_at,
      })))
    } finally {
      setHistoryLoading(false)
    }
  }

  async function exportStatement(format: 'pdf' | 'excel') {
    if (!selectedCustomer) return
    if (!isOnline()) { toast.info('El estado de cuenta se arma con los datos del servidor. Disponible al volver la conexión.'); return }
    try {
      const rows = await loadStatement(profile!.business_id, selectedCustomer.id)
      const balance = Number(selectedCustomer.balance) || 0
      if (format === 'excel') downloadStatementExcel(selectedCustomer.name, rows, balance)
      else await downloadStatementPdf(useBusinessStore.getState().business?.name ?? '', selectedCustomer.name, rows, balance)
    } catch (error: any) {
      toast.error(error?.message || 'No se pudo generar el estado de cuenta')
    }
  }

  function openPayment(customer: Customer, allocation?: CreditSaleAllocation) {
    setSelectedCustomer(customer)
    if (allocation) {
      setSettlingAllocation(allocation)
      setPaymentAmount(String(allocation.remainingAmount))
      const shortDate = new Date(allocation.sale.created_at).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })
      const summary = allocation.itemsSummary.length > 60
        ? `${allocation.itemsSummary.slice(0, 60)}...`
        : allocation.itemsSummary
      setPaymentDescription(`Cobro: ${summary} (${shortDate})`)
    } else {
      setSettlingAllocation(null)
      setPaymentAmount('')
      setPaymentDescription('')
    }
    setShowPaymentModal(true)
  }

  async function handlePayment() {
    if (!selectedCustomer || !paymentAmount) return
    const amount = parseFloat(paymentAmount)
    if (isNaN(amount) || amount <= 0) {
      toast.error('Monto inválido')
      return
    }

    const baseNote = paymentDescription.trim() || 'Pago de deuda'
    const finalNote = settlingAllocation
      ? `${baseNote} [ref:${settlingAllocation.sale.id.slice(0, 8)}]`
      : baseNote

    try {
      await syncEngine.recordCustomerPayment(
        profile!.business_id,
        profile!.id,
        { id: selectedCustomer.id, balance: Number(selectedCustomer.balance) || 0 },
        amount,
        finalNote
      )
    } catch (error) {
      console.error('[Customers] payment failed:', error)
      toast.error('Error al registrar pago')
      return
    }

    const updatedBalance = Math.max(0, Math.round(((Number(selectedCustomer.balance) || 0) - amount) * 100) / 100)
    const updatedCustomer = { ...selectedCustomer, balance: updatedBalance }
    setSelectedCustomer(updatedCustomer)

    // Actualización optimista inmediata del historial abierto para que el estado pase a Pagado/Parcial al instante
    if (showHistoryModal) {
      setCustomerPayments((prev) => [
        {
          id: `local-${Date.now()}`,
          amount,
          description: finalNote,
          created_at: new Date().toISOString(),
        },
        ...prev,
      ])
    }

    toast.success(withSyncNote(settlingAllocation
      ? `Contrapartida de ${formatCurrency(amount)} registrada`
      : `Pago de ${formatCurrency(amount)} registrado`))
    setShowPaymentModal(false)
    setSettlingAllocation(null)
    fetchCustomers()
  }

  /** Cierra toda la cuenta del cliente de una vez: registra un cobro por el saldo completo. */
  async function settleAll(customer: Customer) {
    const balance = Math.round((Number(customer.balance) || 0) * 100) / 100
    if (balance <= 0) return
    if (!confirm(`¿Saldar toda la cuenta de ${customer.name}? Se registra un cobro de ${formatCurrency(balance)} y la deuda queda en $0.`)) return
    try {
      await syncEngine.recordCustomerPayment(
        profile!.business_id,
        profile!.id,
        { id: customer.id, balance },
        balance,
        'Cuenta saldada (cobro total)'
      )
    } catch (error) {
      console.error('[Customers] settle all failed:', error)
      toast.error('Error al saldar la cuenta')
      return
    }
    toast.success(withSyncNote(`Cuenta saldada: ${formatCurrency(balance)} cobrados`))
    if (showHistoryModal) {
      setSelectedCustomer({ ...customer, balance: 0 })
      viewHistory({ ...customer, balance: 0 }, true)
    }
    fetchCustomers()
  }

  async function onSubmit(data: CustomerForm) {
    const baseFields = {
      name: data.name,
      phone: data.phone || null,
      email: data.email || null,
      address: data.address || null,
      is_wholesale: !!data.is_wholesale,
    }
    const afipFields = {
      doc_tipo: data.doc_tipo || '99',
      doc_nro: data.doc_nro || null,
      iva_condition: data.iva_condition || 'consumidor_final',
      // Límite de crédito para ventas a cuenta (0 = sin límite). Solo se edita en Premium.
      ...(isPremium ? { credit_limit: Math.max(0, Number(data.credit_limit) || 0) } : {}),
    }

    // Se guarda local y se sincroniza (el motor reintenta sin columnas AFIP en bases viejas).
    try {
      if (editingCustomer) {
        await syncEngine.updateRow('customers', profile!.business_id, editingCustomer.id, { ...baseFields, ...afipFields })
        toast.success(withSyncNote('Cliente actualizado'))
      } else {
        await syncEngine.createRow('customers', profile!.business_id, {
          id: crypto.randomUUID(),
          ...baseFields,
          ...afipFields,
          balance: 0,
          created_at: new Date().toISOString(),
        })
        toast.success(withSyncNote('Cliente creado'))
      }
    } catch (error) {
      console.error(error)
      toast.error(editingCustomer ? 'Error al actualizar' : 'Error al crear cliente')
      return
    }

    setShowModal(false)
    fetchCustomers()
  }

  async function handleDelete(customer: Customer) {
    if (!confirm(`¿Eliminar "${customer.name}"?`)) return
    try {
      await syncEngine.deleteRow('customers', profile!.business_id, customer.id)
    } catch {
      toast.error('Error al eliminar')
      return
    }
    // Si tiene ventas asociadas, el servidor lo rechaza y queda marcado para revisar.
    toast.success(withSyncNote('Cliente eliminado'))
    fetchCustomers()
  }

  const creditAllocations = useMemo(
    () => computeCreditSaleAllocations(customerSales, customerPayments),
    [customerSales, customerPayments]
  )

  const ledgerEntries = useMemo(
    () => buildCustomerLedger(customerSales, customerPayments),
    [customerSales, customerPayments]
  )

  const filteredAllocations = useMemo(() => {
    if (creditStatusFilter === 'pending') return creditAllocations.filter((a) => a.status !== 'paid')
    if (creditStatusFilter === 'paid') return creditAllocations.filter((a) => a.status === 'paid')
    return creditAllocations
  }, [creditAllocations, creditStatusFilter])

  const pendingCreditCount = creditAllocations.filter((a) => a.status !== 'paid').length
  const totalCreditCharged = creditAllocations.reduce((s, a) => s + a.total, 0)
  const totalCreditPaid = customerPayments.reduce((s, p) => s + (Number(p.amount) || 0), 0)

  const customersWithDebtCount = customers.filter((c) => Number(c.balance) > 0).length

  const totalOwed = customers.reduce((sum, c) => sum + Math.max(0, Number(c.balance) || 0), 0)

  const filtered = customers.filter((c) => {
    if (onlyWithDebt && !(Number(c.balance) > 0)) return false
    const q = normalizeSearchText(search)
    if (!q) return true
    return (
      normalizeSearchText(c.name).includes(q) ||
      (c.phone && c.phone.includes(search)) ||
      (c.email && normalizeSearchText(c.email).includes(q)) ||
      ((c as any).doc_nro && String((c as any).doc_nro).includes(search))
    )
  })
  if (onlyWithDebt) filtered.sort((a, b) => Number(b.balance) - Number(a.balance))

  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
        <div>
          <h1 className="cg-title text-[clamp(1.6rem,3.5vw,2.25rem)]">Clientes</h1>
          <p className="text-muted-foreground text-[13px] mt-0.5">{customers.length} clientes registrados</p>
        </div>
        <Button size="sm" onClick={openCreate}>
          <Plus className="w-4 h-4" />
          Nuevo cliente
        </Button>
      </div>

      {onlyWithDebt && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm">
          <span className="text-rose-200">Te deben en total <b className="font-mono">{formatCurrency(totalOwed)}</b> · {customersWithDebtCount} {customersWithDebtCount === 1 ? 'cliente' : 'clientes'}. Tocá "Ver cuenta" para ver el detalle o "Cobrar" para registrar un pago.</span>
        </div>
      )}

      {dupGroups.length > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
          <span className="text-amber-200">Hay {dupGroups.length} {dupGroups.length === 1 ? 'cliente repetido' : 'clientes repetidos'} (mismo nombre o documento).</span>
          <Button size="sm" onClick={() => { setMergeKeep({}); setShowMerge(true) }}>Revisar y unir</Button>
        </div>
      )}

      <Modal open={showMerge} onClose={() => setShowMerge(false)} title="Unir clientes repetidos">
        <div className="space-y-4 max-h-[60vh] overflow-y-auto">
          {dupGroups.length === 0 && <p className="text-sm text-muted-foreground">No quedan clientes repetidos.</p>}
          {dupGroups.map((group, gi) => {
            const keepId = mergeKeep[gi] || suggestKeep(group as any).id
            return (
              <div key={group.map((c) => c.id).join('-')} className="rounded-xl border border-border p-3 space-y-2">
                <p className="text-xs text-muted-foreground">Elegí cuál conservar:</p>
                {group.map((c: any) => (
                  <label key={c.id} className="flex items-center gap-2 text-sm cursor-pointer">
                    <input type="radio" name={`keep-${gi}`} checked={keepId === c.id} onChange={() => setMergeKeep((m) => ({ ...m, [gi]: c.id }))} />
                    <span className="font-medium">{c.name}</span>
                    <span className="text-xs text-muted-foreground">{c.doc_nro ? `Doc ${c.doc_nro}` : 'sin documento'} · saldo {formatCurrency(Number(c.balance) || 0)}</span>
                  </label>
                ))}
                <Button size="sm" disabled={merging} onClick={() => mergeGroup(gi)}>Unir en uno solo</Button>
              </div>
            )
          })}
        </div>
      </Modal>

      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="flex-1">
          <Input
            placeholder="Buscar por nombre, teléfono, documento o email..."
            icon={<Search className="w-4 h-4" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="flex bg-surface border border-border rounded-xl p-1 gap-1 shrink-0 self-start">
          <button
            type="button"
            onClick={() => setOnlyWithDebt(false)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              !onlyWithDebt
                ? 'bg-primary text-white shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Todos ({customers.length})
          </button>
          <button
            type="button"
            onClick={() => setOnlyWithDebt(true)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              onlyWithDebt
                ? 'bg-rose-600 text-white shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Con deuda ({customersWithDebtCount})
          </button>
        </div>
      </div>

      {loading ? (
        <SkeletonTable rows={6} />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<Users className="w-8 h-8" />}
          title="No hay clientes"
          description="Agregá tu primer cliente para llevar el registro de compras y cuenta corriente."
          action={<Button onClick={openCreate}><Plus className="w-4 h-4" /> Nuevo cliente</Button>}
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Cliente</TableHead>
              <TableHead>Documento</TableHead>
              <TableHead>Contacto</TableHead>
              <TableHead>Saldo</TableHead>
              <TableHead>Acciones</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((customer) => (
              <TableRow key={customer.id}>
                <TableCell>
                  <p className="font-medium">{customer.name}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {IVA_CONDITIONS.find(c => c.id === (customer as any).iva_condition)?.label || 'Consumidor Final'}
                  </p>
                </TableCell>
                <TableCell>
                  <div className="space-y-0.5">
                    {(customer as any).doc_nro ? (
                      <div className="flex items-center gap-1 text-xs">
                        <FileText className="w-3 h-3 text-muted-foreground" />
                        <span className="font-medium">{DOC_TIPOS.find(d => String(d.id) === (customer as any).doc_tipo)?.code || 'Doc'}: {(customer as any).doc_nro}</span>
                      </div>
                    ) : <span className="text-xs text-muted-foreground">-</span>}
                    {customer.phone && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Phone className="w-3 h-3" />{customer.phone}
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="space-y-0.5">
                    {customer.email && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Mail className="w-3 h-3" />{customer.email}
                      </div>
                    )}
                    {customer.address && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span className="truncate max-w-50">{customer.address}</span>
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  {(customer as any).is_wholesale && <Badge variant="outline" className="mr-1">Mayorista</Badge>}
                  {customer.balance > 0 ? (
                    <Badge variant="destructive">{formatCurrency(customer.balance)}</Badge>
                  ) : (
                    <Badge variant="success">Al día</Badge>
                  )}
                  {isPremium && (() => {
                    const limit = Number((customer as any).credit_limit) || 0
                    const score = creditScore({ balance: Number(customer.balance) || 0, creditLimit: limit, charges: chargesByCustomer.get(customer.id) ?? [] })
                    return (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        <span
                          className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${GRADE_STYLES[score.grade]}`}
                          title={score.oldestUnpaidDays > 0 ? `Deuda más vieja: ${score.oldestUnpaidDays} días` : 'Sin deuda'}
                        >
                          {score.grade} · {score.label}
                        </span>
                        {limit > 0 && (
                          <span className={`text-[10px] ${score.overLimit ? 'text-red-400 font-bold' : 'text-muted-foreground'}`}>
                            Límite {formatCurrency(limit)}
                          </span>
                        )}
                      </div>
                    )
                  })()}
                </TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    {onlyWithDebt ? (
                      <>
                        <Button variant="outline" size="sm" onClick={() => viewHistory(customer)}>
                          <History className="w-3.5 h-3.5" /> Ver cuenta
                        </Button>
                        <Button size="sm" onClick={() => openPayment(customer)} className="bg-emerald-600 hover:bg-emerald-500 text-white">
                          <DollarSign className="w-3.5 h-3.5" /> Cobrar
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => settleAll(customer)}>
                          <CheckCircle2 className="w-3.5 h-3.5" /> Saldar todo
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button variant="ghost" size="icon" onClick={() => viewHistory(customer)} title="Historial / cuenta corriente">
                          <History className="w-4 h-4" />
                        </Button>
                        {customer.balance > 0 && (
                          <Button variant="ghost" size="icon" onClick={() => openPayment(customer)} title="Registrar pago">
                            <DollarSign className="w-4 h-4 text-green-600" />
                          </Button>
                        )}
                      </>
                    )}
                    <Button variant="ghost" size="icon" onClick={() => openEdit(customer)}>
                      <Edit className="w-4 h-4" />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => handleDelete(customer)}>
                      <Trash2 className="w-4 h-4 text-destructive" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {/* Create/Edit Modal */}
      <Modal open={showModal} onClose={() => setShowModal(false)} title={editingCustomer ? 'Editar cliente' : 'Nuevo cliente'}>
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
          <Input label="Nombre *" error={errors.name?.message} {...register('name')} />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold text-white/50 uppercase tracking-widest block mb-1.5">Tipo doc.</label>
              <select
                {...register('doc_tipo')}
                className="w-full h-10 px-3 rounded-xl border border-white/15 bg-white/8 text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary/50"
              >
                {DOC_TIPOS.map(d => <option key={d.id} value={d.id} className="bg-[#07142f]">{d.label}</option>)}
              </select>
            </div>
            <Input label="Nro. documento" {...register('doc_nro')} placeholder="Ej: 20-12345678-9" />
          </div>
          <div>
            <label className="text-xs font-semibold text-white/50 uppercase tracking-widest block mb-1.5">Cond. IVA</label>
            <select
              {...register('iva_condition')}
              className="w-full h-10 px-3 rounded-xl border border-white/15 bg-white/8 text-white text-sm focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary/50"
            >
              {IVA_CONDITIONS.map(c => <option key={c.id} value={c.id} className="bg-[#07142f]">{c.label}</option>)}
            </select>
          </div>
          <Input label="Teléfono" {...register('phone')} />
          <Input label="Email" type="email" error={errors.email?.message} {...register('email')} />
          <Input label="Dirección" {...register('address')} />
          {isPremium && (
            <Input
              label="Límite de crédito en cuenta corriente ($, vacío = sin límite)"
              type="number"
              min={0}
              {...register('credit_limit')}
            />
          )}
          <label className="flex items-center gap-2.5 text-sm text-white/80 cursor-pointer">
            <input type="checkbox" className="h-4 w-4 accent-[#6178ee]" {...register('is_wholesale')} />
            Cliente mayorista (se le cobra el precio mayorista de cada producto)
          </label>
          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setShowModal(false)}
              className="flex-1 h-10 rounded-xl border border-white/12 bg-white/6 text-white/70 font-semibold text-sm hover:bg-white/10 transition"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="flex-1 h-10 rounded-xl bg-primary text-white font-semibold text-sm hover:bg-primary/90 active:scale-[0.98] transition shadow-lg shadow-primary/20"
            >
              {editingCustomer ? 'Actualizar' : 'Crear cliente'}
            </button>
          </div>
        </form>
      </Modal>

      {/* History / Cuenta Corriente Modal */}
      <Modal
        open={showHistoryModal}
        onClose={() => setShowHistoryModal(false)}
        title={`Cuenta corriente · ${selectedCustomer?.name ?? ''}`}
        size="xl"
      >
        <div className="space-y-4">
          {/* Resumen KPIs + acciones rápidas */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className={`rounded-xl p-3 border ${
              (selectedCustomer?.balance ?? 0) > 0
                ? 'bg-rose-500/10 border-rose-500/30'
                : 'bg-emerald-500/10 border-emerald-500/30'
            }`}>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Saldo pendiente
              </p>
              <p className={`text-lg font-extrabold font-mono mt-0.5 ${
                (selectedCustomer?.balance ?? 0) > 0 ? 'text-rose-400' : 'text-emerald-400'
              }`}>
                {(selectedCustomer?.balance ?? 0) > 0
                  ? formatCurrency(selectedCustomer!.balance)
                  : 'Al día ($0)'}
              </p>
            </div>
            <div className="rounded-xl p-3 border border-white/10 bg-white/[0.03]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Compras a cuenta
              </p>
              <p className="text-lg font-bold font-mono text-foreground mt-0.5">
                {formatCurrency(totalCreditCharged)}
              </p>
            </div>
            <div className="rounded-xl p-3 border border-white/10 bg-white/[0.03]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Total pagado
              </p>
              <p className="text-lg font-bold font-mono text-emerald-400 mt-0.5">
                {formatCurrency(totalCreditPaid)}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedCustomer && (
                <Button
                  size="sm"
                  onClick={() => openPayment(selectedCustomer)}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white"
                >
                  <DollarSign className="w-3.5 h-3.5" />
                  Registrar pago / entrega
                </Button>
              )}
              {selectedCustomer && Number(selectedCustomer.balance) > 0 && (
                <Button size="sm" variant="outline" onClick={() => settleAll(selectedCustomer)}>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Saldar todo
                </Button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <Button variant="outline" size="sm" onClick={() => exportStatement('pdf')}>PDF</Button>
              <Button variant="outline" size="sm" onClick={() => exportStatement('excel')}>Excel</Button>
            </div>
          </div>

          <details className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-bold text-foreground">¿Cómo funciona la cuenta corriente?</summary>
            <ol className="list-decimal pl-4 mt-2 space-y-1">
              <li>Al vender, elegí el cliente y el pago <b>Cuenta corriente</b>: la compra queda anotada como deuda y el cliente se lleva la mercadería sin pagar.</li>
              <li>Cada compra a cuenta se ve acá con sus productos y un estado: <b>Pendiente</b> (nada pagado), <b>Parcial</b> (pagó una parte) o <b>Pagado</b>.</li>
              <li>Cuando el cliente paga, tocá <b>Saldar</b> en esa compra. Se registra el cobro (la contrapartida) y la deuda baja. Podés cobrar menos y queda como Parcial.</li>
              <li>En <b>Debe / Haber</b> ves cada cargo y cada pago con el saldo que queda después. El <b>saldo</b> es lo que el cliente todavía debe.</li>
            </ol>
          </details>

          {/* Pestañas */}
          <div className="flex bg-white/[0.04] border border-white/10 rounded-xl p-1 gap-1">
            <button
              type="button"
              onClick={() => setHistoryTab('credit')}
              className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                historyTab === 'credit'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Cta. Cte. {pendingCreditCount > 0 ? `(${pendingCreditCount} pend.)` : `(${creditAllocations.length})`}
            </button>
            <button
              type="button"
              onClick={() => setHistoryTab('ledger')}
              className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                historyTab === 'ledger'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Debe / Haber ({ledgerEntries.length})
            </button>
            <button
              type="button"
              onClick={() => setHistoryTab('all')}
              className={`flex-1 py-1.5 px-2.5 rounded-lg text-xs font-bold transition-all ${
                historyTab === 'all'
                  ? 'bg-primary text-white shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Todas las compras ({customerSales.length})
            </button>
          </div>

          {historyLoading ? (
            <div className="py-10 flex justify-center">
              <LoadingSpinner />
            </div>
          ) : historyTab === 'credit' ? (
            <div className="space-y-3">
              {/* Filtro Pendientes / Pagadas */}
              {creditAllocations.length > 0 && (
                <div className="flex items-center gap-1.5 text-xs">
                  {([
                    { id: 'all', label: `Todas (${creditAllocations.length})` },
                    { id: 'pending', label: `Pendientes (${pendingCreditCount})` },
                    { id: 'paid', label: `Pagadas (${creditAllocations.length - pendingCreditCount})` },
                  ] as const).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCreditStatusFilter(f.id)}
                      className={`px-2.5 py-1 rounded-lg font-semibold border transition-colors ${
                        creditStatusFilter === f.id
                          ? 'bg-white/10 border-white/25 text-white'
                          : 'bg-transparent border-white/10 text-muted-foreground hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}

              {filteredAllocations.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">
                  {creditAllocations.length === 0
                    ? 'Este cliente no tiene compras en cuenta corriente.'
                    : 'No hay compras en esta categoría.'}
                </p>
              ) : (
                <div className="space-y-2 max-h-[45vh] overflow-y-auto pr-1">
                  {filteredAllocations.map((alloc) => (
                    <div
                      key={alloc.sale.id}
                      className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                        alloc.status === 'paid'
                          ? 'bg-emerald-500/[0.04] border-emerald-500/20'
                          : alloc.status === 'partial'
                          ? 'bg-amber-500/[0.06] border-amber-500/30'
                          : 'bg-white/[0.03] border-white/10'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          {alloc.status === 'paid' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" /> Pagado
                            </span>
                          ) : alloc.status === 'partial' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                              <Clock className="w-3 h-3" /> Parcial
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">
                              <AlertCircle className="w-3 h-3" /> Pendiente
                            </span>
                          )}
                          <span className="text-[11px] text-muted-foreground">
                            {formatDateTime(alloc.sale.created_at)}
                          </span>
                        </div>
                        <p className={`text-sm font-semibold ${alloc.status === 'paid' ? 'text-white/60 line-through' : 'text-white'}`}>
                          {alloc.itemsSummary}
                        </p>
                        {cleanNote(alloc.sale.note) && (
                          <p className="text-[11px] text-muted-foreground">Nota: {cleanNote(alloc.sale.note)}</p>
                        )}
                        {alloc.status === 'partial' && (
                          <p className="text-[11px] text-amber-300 font-medium">
                            Pagado: {formatCurrency(alloc.paidAmount)} · Falta: <strong>{formatCurrency(alloc.remainingAmount)}</strong>
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div className="text-right">
                          <p className={`text-sm font-extrabold font-mono ${alloc.status === 'paid' ? 'text-emerald-400' : 'text-white'}`}>
                            {formatCurrency(alloc.total)}
                          </p>
                          {alloc.status !== 'paid' && alloc.paidAmount > 0 && (
                            <p className="text-[10px] text-rose-300 font-mono">
                              Resta {formatCurrency(alloc.remainingAmount)}
                            </p>
                          )}
                        </div>
                        {alloc.status !== 'paid' && selectedCustomer && (
                          <Button
                            size="sm"
                            onClick={() => openPayment(selectedCustomer, alloc)}
                            className="bg-emerald-600 hover:bg-emerald-500 text-white text-xs h-8 px-3"
                            title="Registrar contrapartida para cancelar esta compra"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Saldar
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : historyTab === 'ledger' ? (
            <div className="max-h-[45vh] overflow-y-auto">
              {ledgerEntries.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">Sin movimientos en cuenta corriente</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Fecha</TableHead>
                      <TableHead>Detalle / Contrapartida</TableHead>
                      <TableHead className="text-right">Cargo</TableHead>
                      <TableHead className="text-right">Pago</TableHead>
                      <TableHead className="text-right">Saldo</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ledgerEntries.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="text-xs whitespace-nowrap">{formatDateTime(entry.date)}</TableCell>
                        <TableCell className="text-xs max-w-[240px]">
                          <div className="flex items-center gap-1.5">
                            {entry.type === 'charge' ? (
                              <ArrowUpRight className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            ) : (
                              <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            )}
                            <span className="truncate" title={entry.concept}>{entry.concept}</span>
                          </div>
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs text-rose-400">
                          {entry.charge > 0 ? formatCurrency(entry.charge) : '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-semibold text-emerald-400">
                          {entry.payment > 0 ? `-${formatCurrency(entry.payment)}` : '—'}
                        </TableCell>
                        <TableCell className="text-right font-mono text-xs font-bold">
                          {formatCurrency(entry.balance)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          ) : (
            <div className="max-h-[45vh] overflow-y-auto">
              {customerSales.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-8">No hay compras registradas</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Fecha</TableHead>
                      <TableHead>Productos</TableHead>
                      <TableHead>Pago</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customerSales.map((sale) => (
                      <TableRow key={sale.id} className={sale.voided ? 'opacity-40' : ''}>
                        <TableCell className="text-xs whitespace-nowrap">{formatDateTime(sale.created_at)}</TableCell>
                        <TableCell className="text-xs max-w-[240px]">
                          <span className="block truncate" title={formatSaleItemsSummary(sale)}>
                            {formatSaleItemsSummary(sale)}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">{PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method}</Badge>
                        </TableCell>
                        <TableCell className={`text-right font-semibold font-mono ${sale.voided ? 'line-through text-rose-400' : ''}`}>
                          {formatCurrency(sale.total)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          )}
        </div>
      </Modal>

      {/* Payment / Contrapartida Modal */}
      <Modal
        open={showPaymentModal}
        onClose={() => { setShowPaymentModal(false); setSettlingAllocation(null) }}
        title={settlingAllocation ? 'Cobrar esta compra' : 'Registrar pago / entrega'}
        size="sm"
      >
        <div className="space-y-4">
          {settlingAllocation ? (
            <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-3 space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                Compra a cuenta que vas a cobrar
              </p>
              <p className="text-xs font-bold text-white">{settlingAllocation.itemsSummary}</p>
              <p className="text-xs text-muted-foreground">
                Resta cobrar: <strong className="text-emerald-300 font-mono">{formatCurrency(settlingAllocation.remainingAmount)}</strong>
              </p>
            </div>
          ) : (
            <div className="bg-white/[0.04] border border-white/10 rounded-xl p-3 flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] text-muted-foreground">Deuda actual de {selectedCustomer?.name}</p>
                <p className="text-lg font-bold text-rose-400 font-mono">{formatCurrency(selectedCustomer?.balance || 0)}</p>
              </div>
              {(selectedCustomer?.balance || 0) > 0 && (
                <button
                  type="button"
                  onClick={() => setPaymentAmount(String(selectedCustomer!.balance))}
                  className="px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 text-xs font-bold border border-emerald-500/30 transition-colors"
                >
                  Saldar todo
                </button>
              )}
            </div>
          )}
          <Input
            label="¿Cuánto te pagó? (si paga una parte, poné menos y queda como Parcial)"
            type="number"
            step="0.01"
            value={paymentAmount}
            onChange={(e) => setPaymentAmount(e.target.value)}
            placeholder="0.00"
          />
          <Input
            label="Descripción / Comprobante"
            value={paymentDescription}
            onChange={(e) => setPaymentDescription(e.target.value)}
            placeholder="Ej: Pago parcial, transferencia, efectivo"
          />
          <div className="flex gap-3">
            <Button variant="outline" className="flex-1" onClick={() => { setShowPaymentModal(false); setSettlingAllocation(null) }}>Cancelar</Button>
            <Button className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white" onClick={handlePayment}>
              {settlingAllocation ? 'Confirmar cobro' : 'Registrar pago'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
