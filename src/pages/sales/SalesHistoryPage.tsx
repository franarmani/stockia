import { useState, useEffect, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/sync/syncEngine'
import { getLocalCustomers, getLocalProducts } from '@/sync/storage'
import { isOnline } from '@/sync/connectivity'
import { cachedQuery, todayKey, expireReadCache } from '@/sync/remote'
import { useAuthStore } from '@/stores/authStore'
import { formatCurrency } from '@/lib/utils'
import { normalizeSearchText, cleanNote } from '@/features/customers/accountLedger'
import { SkeletonTable } from '@/components/ui/Skeleton'
import Modal from '@/components/ui/Modal'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import { toast } from 'sonner'
import { useManagerApproval } from '@/features/roles/managerApproval'
import type { Sale, SaleItem, Product, Customer } from '@/types/database'
import { useBusinessStore } from '@/stores/businessStore'
import InvoicePreviewModal from '@/components/pdf/InvoicePreviewModal'
import { downloadInvoicePDF } from '@/lib/pdfDownloader'
import type { InvoicePDFData } from '@/lib/invoicePdf'
import {
  Search, Receipt, CreditCard, Banknote,
  ArrowRightLeft, ChevronRight, ShoppingBag,
  CircleDollarSign, Ban, Filter, Eye, Download, Loader2, X, Package, Truck,
} from 'lucide-react'

type SaleWithItems = Sale & {
  sale_items: (SaleItem & { product: Product })[]
  customer: Customer | null
  seller: { name: string } | null
}

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Efectivo', debit: 'Débito', credit: 'Crédito',
  transfer: 'Transfer.', account: 'Cta. Cte.', card: 'Tarjeta',
}
const PAYMENT_ICONS: Record<string, typeof Banknote> = {
  cash: Banknote, debit: CreditCard, credit: CreditCard,
  transfer: ArrowRightLeft, account: CircleDollarSign, card: CreditCard,
}

const PAGE_SIZE = 30


export default function SalesHistoryPage() {
  const { profile } = useAuthStore()
  const { business } = useBusinessStore()
  const [sales, setSales] = useState<SaleWithItems[]>([])
  const [sellers, setSellers] = useState<{ id: string; name: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [searchResults, setSearchResults] = useState<SaleWithItems[] | null>(null)
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'all'>('today')
  const [sellerFilter, setSellerFilter] = useState('')
  const [paymentFilter, setPaymentFilter] = useState('')
  const [selectedSale, setSelectedSale] = useState<SaleWithItems | null>(null)
  const [voiding, setVoiding] = useState(false)
  const [totalCount, setTotalCount] = useState(0)
  const [totalAmount, setTotalAmount] = useState(0)
  const [page, setPage] = useState(1)
  const [showPreviewModal, setShowPreviewModal] = useState(false)
  const [previewPdfData, setPreviewPdfData] = useState<InvoicePDFData | null>(null)
  const [downloadingSale, setDownloadingSale] = useState(false)

  // Debounce de búsqueda para consultar en todo el historial sin saturar el servidor
  useEffect(() => {
    const trimmed = search.trim()
    if (!trimmed) {
      setDebouncedSearch('')
      setSearchResults(null)
      setSearching(false)
      return
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 280)
    return () => clearTimeout(timer)
  }, [search])

  useEffect(() => {
    setPage(1)
  }, [period, sellerFilter, paymentFilter])

  useEffect(() => {
    if (profile?.business_id) {
      fetchSales()
      fetchSellers()
    }
  }, [profile?.business_id, period, sellerFilter, paymentFilter, page])

  useEffect(() => {
    if (profile?.business_id) fetchSalesTotal()
  }, [profile?.business_id, period, sellerFilter, paymentFilter])

  useEffect(() => {
    if (!profile?.business_id || !debouncedSearch) return
    searchSalesGlobally(debouncedSearch)
  }, [profile?.business_id, debouncedSearch, sellerFilter, paymentFilter])

  useEffect(() => {
    if (!profile?.business_id) return
    return syncEngine.onSynced(() => {
      fetchSales()
      fetchSalesTotal()
      if (debouncedSearch) searchSalesGlobally(debouncedSearch)
    })
  }, [profile?.business_id, period, sellerFilter, paymentFilter, page, debouncedSearch])

  const filterKey = () => `${profile!.business_id}:${period}:${sellerFilter}:${paymentFilter}:${todayKey()}`

  // Ventas hechas en este equipo que todavía no llegaron al servidor, con los mismos filtros.
  async function pendingSalesForFilters() {
    const start = periodStart()
    return (await syncEngine.getPendingSales(profile!.business_id)).filter(p =>
      (!start || p.sale.created_at >= start) &&
      (!sellerFilter || p.sale.seller_id === sellerFilter) &&
      (!paymentFilter || p.sale.payment_method === paymentFilter))
  }

  function periodStart(): string | null {
    const now = new Date()
    if (period === 'today') return new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString()
    if (period === 'week') return new Date(now.getTime() - 7 * 86400000).toISOString()
    if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
    return null
  }

  async function fetchSellers() {
    const { data } = await cachedQuery(`sellers:${profile!.business_id}`, supabase.from('users').select('id, name').eq('business_id', profile!.business_id))
    setSellers((data as any[]) || [])
  }

  async function fetchSales() {
    setLoading(true)
    let query = supabase
      .from('sales')
      .select('*, sale_items(*, product:products(*)), customer:customers(*), seller:users!sales_seller_id_fkey(name)')
      .eq('business_id', profile!.business_id)
      .order('created_at', { ascending: false })

    const start = periodStart()
    if (start) query = query.gte('created_at', start)
    if (sellerFilter) query = query.eq('seller_id', sellerFilter)
    if (paymentFilter) query = query.eq('payment_method', paymentFilter)

    const from = (page - 1) * PAGE_SIZE
    const [{ data }, pending, products, customers] = await Promise.all([
      cachedQuery(`sales_history:${filterKey()}:${page}`, query.range(from, from + PAGE_SIZE - 1)),
      page === 1 ? pendingSalesForFilters() : Promise.resolve([]),
      getLocalProducts(profile!.business_id),
      getLocalCustomers(profile!.business_id),
    ])
    const pendingRows = pending.map(p => ({
      ...p.sale,
      voided: false,
      pending_sync: true,
      note: [p.sale.note, 'Pendiente de sincronizar'].filter(Boolean).join(' · '),
      customer: customers.find(c => c.id === p.sale.customer_id) ?? p.customerToCreate ?? null,
      seller: { name: profile!.name },
      sale_items: p.items.map(item => ({ ...item, product: products.find(product => product.id === item.product_id) ?? null })),
    })) as unknown as SaleWithItems[]
    setSales([...pendingRows, ...((data as unknown as SaleWithItems[]) || [])])
    setLoading(false)
  }

  // Total real del período, sin paginar (para el monto y el conteo totales)
  async function fetchSalesTotal() {
    let query = supabase
      .from('sales')
      .select('total, voided')
      .eq('business_id', profile!.business_id)

    const start = periodStart()
    if (start) query = query.gte('created_at', start)
    if (sellerFilter) query = query.eq('seller_id', sellerFilter)
    if (paymentFilter) query = query.eq('payment_method', paymentFilter)

    const [{ data }, pending] = await Promise.all([
      cachedQuery(`sales_total:${filterKey()}`, query),
      pendingSalesForFilters(),
    ])
    const rows = [...((data as any[]) || []), ...pending.map(p => ({ total: p.sale.total, voided: false }))]
    setTotalCount(rows.length)
    setTotalAmount(rows.filter((s) => !s.voided).reduce((sum, s) => sum + s.total, 0))
  }

  // Búsqueda global en TODO el historial (sin límite de página ni fecha, ignorando tildes y mayúsculas)
  async function searchSalesGlobally(rawQuery: string) {
    const businessId = profile!.business_id
    const qNorm = normalizeSearchText(rawQuery)
    if (!qNorm) {
      setSearchResults(null)
      return
    }
    setSearching(true)
    try {
      const [localProducts, localCustomers, allPending] = await Promise.all([
        getLocalProducts(businessId),
        getLocalCustomers(businessId),
        syncEngine.getPendingSales(businessId),
      ])

      // 1. Ventas pendientes locales que coincidan
      const pendingMatches = allPending
        .filter((p) =>
          (!sellerFilter || p.sale.seller_id === sellerFilter) &&
          (!paymentFilter || p.sale.payment_method === paymentFilter)
        )
        .map((p) => ({
          ...p.sale,
          voided: false,
          pending_sync: true,
          note: [p.sale.note, 'Pendiente de sincronizar'].filter(Boolean).join(' · '),
          customer: localCustomers.find((c) => c.id === p.sale.customer_id) ?? p.customerToCreate ?? null,
          seller: { name: profile!.name },
          sale_items: p.items.map((item) => ({
            ...item,
            product: localProducts.find((product) => product.id === item.product_id) ?? null,
          })),
        }) as unknown as SaleWithItems)
        .filter((s) => matchesSaleQuery(s, qNorm))

      if (!isOnline()) {
        // Sin conexión: filtrar sobre ventas cargadas + pendientes
        const merged = [...pendingMatches, ...sales.filter((s) => matchesSaleQuery(s, qNorm))]
        setSearchResults(merged)
        return
      }

      // 2. Identificar productos y clientes que coinciden (match sin tildes sobre catálogo local + fallback servidor)
      let matchedProductIds = localProducts
        .filter((p) =>
          normalizeSearchText(p.name).includes(qNorm) ||
          normalizeSearchText((p as any).code).includes(qNorm) ||
          normalizeSearchText(p.barcode).includes(qNorm)
        )
        .map((p) => p.id)

      let matchedCustomerIds = localCustomers
        .filter((c) => normalizeSearchText(c.name).includes(qNorm))
        .map((c) => c.id)

      // Si el catálogo local aún no tenía todo o el producto fue dado de baja, buscar también directo en Supabase
      const [{ data: remoteProds }, { data: remoteCusts }] = await Promise.all([
        supabase
          .from('products')
          .select('id, name, code, barcode')
          .eq('business_id', businessId)
          .or(`name.ilike.%${rawQuery}%,code.ilike.%${rawQuery}%,barcode.ilike.%${rawQuery}%`)
          .limit(300),
        supabase
          .from('customers')
          .select('id, name')
          .eq('business_id', businessId)
          .ilike('name', `%${rawQuery}%`)
          .limit(200),
      ])

      if (remoteProds) {
        const set = new Set(matchedProductIds)
        for (const p of remoteProds) set.add(p.id)
        matchedProductIds = Array.from(set)
      }
      if (remoteCusts) {
        const set = new Set(matchedCustomerIds)
        for (const c of remoteCusts) set.add(c.id)
        matchedCustomerIds = Array.from(set)
      }

      // 3. Buscar IDs de ventas por producto, cliente o nota en todo el historial
      const matchedSaleIds = new Set<string>()
      const chunkSize = 80

      // 3a. Ventas que contienen cualquiera de los productos coincidentes
      // El servidor devuelve como máximo 1000 filas por pedido: se pide de a páginas hasta traer todo.
      const PAGE = 1000
      for (let i = 0; i < matchedProductIds.length; i += chunkSize) {
        const chunk = matchedProductIds.slice(i, i + chunkSize)
        for (let from = 0; ; from += PAGE) {
          const { data: itemRows, error: itemErr } = await supabase
            .from('sale_items')
            .select('sale_id')
            .in('product_id', chunk)
            .order('id')
            .range(from, from + PAGE - 1)
          if (itemErr) throw itemErr
          for (const r of (itemRows as { sale_id: string }[]) ?? []) {
            matchedSaleIds.add(r.sale_id)
          }
          if (!itemRows || itemRows.length < PAGE) break
        }
      }

      // 3b. Ventas de clientes coincidentes
      for (let i = 0; i < matchedCustomerIds.length; i += chunkSize) {
        const chunk = matchedCustomerIds.slice(i, i + chunkSize)
        for (let from = 0; ; from += PAGE) {
          const { data: custSales } = await supabase
            .from('sales')
            .select('id')
            .eq('business_id', businessId)
            .in('customer_id', chunk)
            .order('id')
            .range(from, from + PAGE - 1)
          for (const r of (custSales as { id: string }[]) ?? []) {
            matchedSaleIds.add(r.id)
          }
          if (!custSales || custSales.length < PAGE) break
        }
      }

      // 3c. Ventas cuya nota coincide
      const { data: noteSales } = await supabase
        .from('sales')
        .select('id')
        .eq('business_id', businessId)
        .ilike('note', `%${rawQuery}%`)
        .limit(500)
      for (const r of (noteSales as { id: string }[]) ?? []) {
        matchedSaleIds.add(r.id)
      }

      // 4. Traer las ventas completas ordenadas de más nueva a más vieja
      const allIds = Array.from(matchedSaleIds)
      const fetched: SaleWithItems[] = []
      for (let i = 0; i < allIds.length; i += chunkSize) {
        const chunk = allIds.slice(i, i + chunkSize)
        let q = supabase
          .from('sales')
          .select('*, sale_items(*, product:products(*)), customer:customers(*), seller:users!sales_seller_id_fkey(name)')
          .eq('business_id', businessId)
          .in('id', chunk)
        if (sellerFilter) q = q.eq('seller_id', sellerFilter)
        if (paymentFilter) q = q.eq('payment_method', paymentFilter)
        const { data } = await q
        if (data) fetched.push(...(data as unknown as SaleWithItems[]))
      }

      fetched.sort((a, b) => b.created_at.localeCompare(a.created_at))
      setSearchResults([...pendingMatches, ...fetched])
    } catch (err) {
      console.error('[SalesHistory] Error en búsqueda global:', err)
      // Fallback local
      setSearchResults(sales.filter((s) => matchesSaleQuery(s, qNorm)))
    } finally {
      setSearching(false)
    }
  }

  function matchesSaleQuery(s: SaleWithItems, qNorm: string): boolean {
    if (!qNorm) return true
    return (
      normalizeSearchText(s.customer?.name).includes(qNorm) ||
      normalizeSearchText(s.note).includes(qNorm) ||
      (s.sale_items?.some((i) =>
        normalizeSearchText(i.product?.name).includes(qNorm) ||
        normalizeSearchText(i.product?.code).includes(qNorm) ||
        normalizeSearchText(i.product?.barcode).includes(qNorm)
      ) ?? false)
    )
  }

  const isGlobalSearchActive = Boolean(debouncedSearch)

  const filtered = useMemo(() => {
    if (isGlobalSearchActive) return searchResults ?? []
    const qNorm = normalizeSearchText(search)
    if (!qNorm) return sales
    return sales.filter((s) => matchesSaleQuery(s, qNorm))
  }, [isGlobalSearchActive, searchResults, sales, search])

  // Resumen automático de productos vendidos cuando hay una búsqueda activa
  const searchSummary = useMemo(() => {
    if (!isGlobalSearchActive || !searchResults) return null
    const qNorm = normalizeSearchText(debouncedSearch)
    const activeSales = searchResults.filter((s) => !s.voided)
    let matchedUnits = 0
    let matchedProductTotal = 0
    let firstDate: string | null = null
    const byProduct = new Map<string, { name: string; units: number; amount: number }>()
    for (const s of activeSales) {
      for (const item of s.sale_items || []) {
        if (
          normalizeSearchText(item.product?.name).includes(qNorm) ||
          normalizeSearchText(item.product?.code).includes(qNorm) ||
          normalizeSearchText(item.product?.barcode).includes(qNorm)
        ) {
          const qty = Number(item.quantity) || 0
          const amount = qty * (Number(item.price) || 0)
          matchedUnits += qty
          matchedProductTotal += amount
          if (!firstDate || s.created_at < firstDate) firstDate = s.created_at
          const key = item.product?.name || 'Producto'
          const cur = byProduct.get(key) ?? { name: key, units: 0, amount: 0 }
          cur.units += qty
          cur.amount += amount
          byProduct.set(key, cur)
        }
      }
    }
    const totalSalesAmount = activeSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0)
    return {
      salesCount: activeSales.length,
      totalSalesAmount,
      matchedUnits,
      matchedProductTotal,
      firstDate,
      products: [...byProduct.values()].sort((a, b) => b.units - a.units),
    }
  }, [isGlobalSearchActive, searchResults, debouncedSearch])

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  const periodTabs = [
    { id: 'today' as const, label: 'Hoy' },
    { id: 'week' as const, label: '7 días' },
    { id: 'month' as const, label: 'Mes' },
    { id: 'all' as const, label: 'Todo' },
  ]

  async function handleVoidSale() {
    if (!selectedSale || voiding) return
    if ((selectedSale as any).pending_sync) {
      toast.error('Esta venta todavía no se sincronizó. Podés anularla cuando vuelva la conexión.')
      return
    }
    if (!isOnline()) {
      toast.error('Anular una venta requiere conexión con el servidor.')
      return
    }
    if (!confirm('¿Estás seguro de anular esta venta? Se repondrá el stock.')) return
    // Quien no es administrador necesita el código de un encargado (se verifica en el servidor).
    let pin: string | null = null
    if (profile?.role !== 'admin') {
      pin = await useManagerApproval.getState().request('Anular la venta')
      if (!pin) return
    }
    setVoiding(true)
    try {
      const { data: result, error } = await (supabase as any).rpc('void_sale', { p_sale_id: selectedSale.id, p_pin: pin })
      if (error) throw error
      if (result === 'bad_pin') { toast.error('Código de encargado incorrecto'); return }
      expireReadCache()
      toast.success('Venta anulada correctamente')
      setSelectedSale(null)
      fetchSales()
    } catch (error: any) {
      toast.error(error?.message ? `No se pudo anular: ${error.message}` : 'Error al anular la venta')
    } finally {
      setVoiding(false)
    }
  }

  function buildPDFDataFromSale(sale: SaleWithItems): InvoicePDFData | null {
    if (!business) return null
    const cartItems = (sale.sale_items || []).map((i) => ({
      product: i.product,
      quantity: i.quantity,
      price: i.price,
    }))
    return {
      businessName: business.name,
      businessCuit: business.cuit,
      businessAddress: business.address,
      businessPhone: business.phone,
      businessEmail: business.email,
      ivaCondition: business.iva_condition,
      iibb: (business as any).iibb,
      razonSocial: (business as any).razon_social,
      domicilioComercial: (business as any).domicilio_comercial,
      inicioActividades: (business as any).inicio_actividades,
      invoiceType: sale.receipt_type || 'ticket',
      invoiceNumber: (sale as any).invoice_number || 0,
      puntoVenta: (sale as any).punto_venta || 1,
      cae: (sale as any).cae || null,
      caeExpiry: (sale as any).cae_expiry || null,
      date: new Date(sale.created_at),
      customerName: sale.customer?.name || 'Consumidor Final',
      items: cartItems,
      subtotal: cartItems.reduce((sum, item) => sum + item.price * item.quantity, 0) || sale.total,
      discount: sale.discount || 0,
      surchargeAmount: 0,
      total: sale.total,
      paymentMethod: sale.payment_method || 'cash',
      installments: sale.installments,
      receiptFooter: business.receipt_footer,
      logoUrl: business.logo_url,
      primaryColor: (business as any).primary_color,
    }
  }

  function handleOpenRemito(sale: SaleWithItems) {
    const data = buildPDFDataFromSale(sale)
    if (!data) {
      toast.error('No se pudo generar el remito')
      return
    }
    setPreviewPdfData({ ...data, documentKind: 'remito', remitoRef: sale.id.slice(0, 8).toUpperCase() })
    setShowPreviewModal(true)
  }

  function handleOpenSalePreview(sale: SaleWithItems) {
    const data = buildPDFDataFromSale(sale)
    if (!data) {
      toast.error('No se pudo generar la vista previa')
      return
    }
    setPreviewPdfData(data)
    setShowPreviewModal(true)
  }

  async function handleDownloadSalePDF(sale: SaleWithItems) {
    const data = buildPDFDataFromSale(sale)
    if (!data) return
    setDownloadingSale(true)
    const toastId = toast.loading('Generando PDF...')
    try {
      await downloadInvoicePDF(data, { mode: 'color' })
      toast.success('¡PDF descargado con éxito!', { id: toastId })
    } catch (err) {
      console.error(err)
      toast.error('Error al generar el PDF', { id: toastId })
    } finally {
      setDownloadingSale(false)
    }
  }

  return (
    <div className="animate-fade-in space-y-5 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="cg-title text-[clamp(1.6rem,3.5vw,2.25rem)]">Historial de ventas</h1>
          <p className="text-xs text-muted-foreground mt-1 font-medium">
            {totalCount} ventas — Total acumulado: <span className="text-emerald-400 font-mono font-bold">{formatCurrency(totalAmount)}</span>
          </p>
        </div>
      </div>

      {/* Period tabs + search */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className={`flex bg-surface border border-border rounded-xl p-1 gap-1 shrink-0 shadow-sm transition-opacity ${isGlobalSearchActive ? 'opacity-50' : ''}`}>
          {periodTabs.map((t) => (
            <button
              key={t.id}
              onClick={() => { setSearch(''); setPeriod(t.id) }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                period === t.id && !isGlobalSearchActive
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-900/30'
                  : 'text-text-secondary hover:text-foreground hover:bg-surface-secondary'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
          <input
            type="text"
            placeholder="Buscar producto o cliente en todo el historial (ej: fogón, ladrillo)..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full h-10 pl-10 pr-9 rounded-xl border border-border bg-surface text-sm text-foreground placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-blue-500/40 focus:border-blue-500/50 transition-all shadow-sm"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-surface-secondary transition-colors"
              title="Limpiar búsqueda"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Global search summary bar */}
      {isGlobalSearchActive && !searching && searchSummary && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-xs">
          <div className="flex flex-wrap items-center gap-2 text-blue-200">
            <Package className="w-4 h-4 text-blue-400 shrink-0" />
            <span>
              Resultados en <strong>todo el historial</strong> para <strong>"{debouncedSearch}"</strong>:
            </span>
            <span className="px-2 py-0.5 rounded-md bg-blue-500/20 text-white font-bold">
              {searchSummary.salesCount} {searchSummary.salesCount === 1 ? 'venta' : 'ventas'}
            </span>
            {searchSummary.matchedUnits > 0 && (
              <>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 font-bold">
                  {searchSummary.matchedUnits} {searchSummary.matchedUnits === 1 ? 'unidad vendida' : 'unidades vendidas'}
                </span>
                <span className="text-emerald-300 font-mono font-bold">
                  ({formatCurrency(searchSummary.matchedProductTotal)})
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSearch('')}
            className="text-blue-300 hover:text-white font-semibold underline underline-offset-2"
          >
            Volver al listado por fecha
          </button>
        </div>
      )}

      {isGlobalSearchActive && !searching && searchSummary && searchSummary.products.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs space-y-1.5">
          <p className="text-muted-foreground">
            Total vendido por producto{searchSummary.firstDate ? ` desde el ${new Date(searchSummary.firstDate).toLocaleDateString('es-AR')} (primera venta registrada)` : ''}. No incluye ventas anuladas.
          </p>
          {searchSummary.products.slice(0, 12).map((p) => (
            <div key={p.name} className="flex items-center justify-between gap-3">
              <span className="font-semibold text-foreground truncate">{p.name}</span>
              <span className="shrink-0 font-mono">
                <b className="text-emerald-300">{p.units}</b> u · {formatCurrency(p.amount)}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Filters row */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-medium">
          <Filter className="w-3.5 h-3.5 text-blue-400" /> Filtros:
        </div>
        <select
          value={sellerFilter}
          onChange={(e) => setSellerFilter(e.target.value)}
          className="h-8 px-2.5 rounded-xl border border-border bg-surface text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary/50 shadow-sm cursor-pointer"
        >
          <option value="" >Todos los vendedores</option>
          {sellers.map(s => <option key={s.id} value={s.id} >{s.name}</option>)}
        </select>
        <select
          value={paymentFilter}
          onChange={(e) => setPaymentFilter(e.target.value)}
          className="h-8 px-2.5 rounded-xl border border-border bg-surface text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 focus:border-primary/50 shadow-sm cursor-pointer"
        >
          <option value="" >Todos los pagos</option>
          {Object.entries(PAYMENT_LABELS).map(([k, v]) => <option key={k} value={k} >{v}</option>)}
        </select>
        {(sellerFilter || paymentFilter) && (
          <button
            onClick={() => { setSellerFilter(''); setPaymentFilter('') }}
            className="h-8 px-2.5 rounded-xl text-xs font-semibold text-rose-400 hover:text-rose-300 hover:bg-rose-500/10 transition-colors"
          >
            Limpiar filtros
          </button>
        )}
      </div>

      {/* Sales list */}
      {(loading && !isGlobalSearchActive) || searching ? (
        <SkeletonTable rows={6} />
      ) : filtered.length === 0 ? (
        <div className="cg-card text-center py-16 text-text-muted">
          <Receipt className="w-12 h-12 mx-auto mb-3 opacity-20 text-blue-400" />
          <p className="text-sm font-semibold text-text-secondary">
            {isGlobalSearchActive ? `No se encontraron ventas para "${debouncedSearch}"` : 'Sin ventas en este período'}
          </p>
          <p className="text-xs text-text-muted mt-1">
            {isGlobalSearchActive ? 'Probá con otra palabra o revisá los filtros de vendedor/pago' : 'Prueba cambiando el rango de fechas o los filtros'}
          </p>
        </div>
      ) : (
        <div className="cg-card divide-y divide-border overflow-hidden">
          {filtered.map((sale) => {
            const Icon = PAYMENT_ICONS[sale.payment_method] || ArrowRightLeft
            const qNorm = isGlobalSearchActive ? normalizeSearchText(debouncedSearch) : ''
            const matchedItems = qNorm
              ? (sale.sale_items || []).filter((i) =>
                  normalizeSearchText(i.product?.name).includes(qNorm) ||
                  normalizeSearchText(i.product?.code).includes(qNorm)
                )
              : []
            return (
              <button
                key={sale.id}
                onClick={() => setSelectedSale(sale)}
                className={`w-full flex items-center gap-3.5 px-4 py-3.5 hover:bg-surface-secondary transition-colors text-left group ${sale.voided ? 'opacity-40' : ''}`}
              >
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                  sale.voided
                    ? 'bg-rose-500/10 border-rose-500/20 text-rose-400'
                    : 'bg-blue-500/10 border-blue-500/20 text-blue-400 group-hover:scale-105 transition-transform'
                }`}>
                  {sale.voided ? <Ban className="w-4 h-4" /> : <ShoppingBag className="w-4 h-4" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-xs sm:text-sm font-bold text-foreground truncate group-hover:text-primary transition-colors">
                      {sale.sale_items?.map((i: SaleWithItems['sale_items'][number]) =>
                        i.quantity > 1 ? `${i.quantity}x ${i.product?.name}` : i.product?.name
                      ).filter(Boolean).join(', ') || 'Venta'}
                    </p>
                    {sale.voided && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                        Anulada
                      </span>
                    )}
                    {matchedItems.length > 0 && !sale.voided && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30 shrink-0">
                        {matchedItems.reduce((s, i) => s + (Number(i.quantity) || 0), 0)} u. coinciden
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 mt-0.5 text-xs text-muted-foreground">
                    <span className="text-text-secondary font-medium">
                      {new Date(sale.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: isGlobalSearchActive ? '2-digit' : undefined })}
                      {' '}
                      {new Date(sale.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    {sale.customer && <span>• <strong className="text-foreground font-medium">{sale.customer.name}</strong></span>}
                    {cleanNote(sale.note) && <span>• {cleanNote(sale.note)}</span>}
                    {sale.seller && <span>• {sale.seller.name}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right">
                    <p className={`text-sm sm:text-base font-extrabold font-mono tabular-nums ${
                      sale.voided ? 'text-rose-400 line-through' : 'text-foreground'
                    }`}>
                      {formatCurrency(sale.total)}
                    </p>
                    <div className="flex items-center gap-1 text-muted-foreground justify-end text-xs mt-0.5 font-medium">
                      <Icon className="w-3.5 h-3.5 text-blue-400" />
                      <span className="text-[11px]">{PAYMENT_LABELS[sale.payment_method] || sale.payment_method}</span>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-text-muted group-hover:text-foreground group-hover:translate-x-0.5 transition-all" />
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* Pagination (solo cuando no hay búsqueda global) */}
      {!loading && !isGlobalSearchActive && totalCount > PAGE_SIZE && (
        <div className="flex items-center justify-between text-sm pt-2">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Anterior
          </Button>
          <span className="text-xs text-white/50 font-medium">Página {page} de {totalPages}</span>
          <Button variant="secondary" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            Siguiente
          </Button>
        </div>
      )}

      {/* Detail Modal */}
      <Modal open={!!selectedSale} onClose={() => setSelectedSale(null)} title="Detalle de venta" size="md">
        {selectedSale && (
          <div className="space-y-4">
            {selectedSale.voided && (
              <div className="bg-rose-500/15 border border-rose-500/30 rounded-xl p-3 text-xs sm:text-sm text-rose-200 font-semibold text-center">
                Venta anulada {selectedSale.voided_at && `el ${new Date(selectedSale.voided_at).toLocaleDateString('es-AR')}`}
              </div>
            )}

            <div className="flex items-center justify-between text-xs sm:text-sm text-white/60">
              <span>
                {new Date(selectedSale.created_at).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' })}
                {' '}
                {new Date(selectedSale.created_at).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-500/30 text-blue-300 text-xs font-bold">
                {PAYMENT_LABELS[selectedSale.payment_method] || selectedSale.payment_method}
              </span>
            </div>

            {selectedSale.customer && (
              <div className="bg-white/[0.03] border border-white/[0.08] rounded-xl p-3 text-xs sm:text-sm text-white/80">
                <span className="text-white/40">Cliente:</span>{' '}
                <span className="font-bold text-white">{selectedSale.customer.name}</span>
              </div>
            )}

            {cleanNote(selectedSale.note) && (
              <div className="bg-white/[0.03] border border-white/[0.08] rounded-xl p-3 text-xs sm:text-sm text-white/80">
                <span className="text-white/40">Nota:</span>{' '}
                <span className="font-medium text-white">{cleanNote(selectedSale.note)}</span>
              </div>
            )}

            {selectedSale.seller && (
              <div className="text-xs text-white/50">
                Vendedor: <span className="font-semibold text-white">{selectedSale.seller.name}</span>
              </div>
            )}

            {selectedSale.receipt_type && selectedSale.receipt_type !== 'ticket' && (
              <div className="text-xs text-white/50">
                Comprobante: <span className="font-semibold text-white">Factura {selectedSale.receipt_type}</span>
              </div>
            )}

            <div className="space-y-2 border-t border-b border-white/[0.08] py-3">
              {selectedSale.sale_items?.map((item: SaleWithItems['sale_items'][number]) => (
                <div key={item.id} className="flex items-center justify-between py-1.5 text-xs sm:text-sm">
                  <div className="min-w-0">
                    <p className="font-bold text-white truncate">{item.product?.name || 'Producto'}</p>
                    <p className="text-white/40 text-[11px]">{item.quantity} x {formatCurrency(item.price)}</p>
                  </div>
                  <span className="font-bold font-mono tabular-nums text-white shrink-0">{formatCurrency(item.quantity * item.price)}</span>
                </div>
              ))}
            </div>

            {selectedSale.discount > 0 && (
              <div className="flex items-center justify-between text-xs sm:text-sm text-amber-400">
                <span>Descuento ({selectedSale.discount}%)</span>
                <span className="font-mono font-bold">-{formatCurrency(selectedSale.total * selectedSale.discount / (100 - selectedSale.discount))}</span>
              </div>
            )}

            {selectedSale.surcharge_pct > 0 && (
              <div className="flex items-center justify-between text-xs sm:text-sm text-blue-400">
                <span>Recargo ({selectedSale.surcharge_pct}%)</span>
                <span className="font-semibold">+recargo incluido</span>
              </div>
            )}

            {selectedSale.installments > 1 && (
              <div className="flex items-center justify-between text-xs sm:text-sm text-white/50">
                <span>Cuotas</span>
                <span className="font-mono font-semibold">{selectedSale.installments}x {formatCurrency(selectedSale.total / selectedSale.installments)}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <span className="text-base font-bold text-white">Total</span>
              <span className={`text-xl font-extrabold font-mono tabular-nums ${
                selectedSale.voided ? 'text-rose-400 line-through' : 'text-emerald-400'
              }`}>
                {formatCurrency(selectedSale.total)}
              </span>
            </div>

            {/* Actions */}
            <div className="flex gap-2 pt-2">
              <Button
                variant="outline"
                className="flex-1 gap-1.5"
                onClick={() => handleOpenSalePreview(selectedSale)}
              >
                <Eye className="w-4 h-4 text-blue-400" />
                <span>Vista Previa</span>
              </Button>
              <Button
                variant="outline"
                className="flex-1 gap-1.5"
                onClick={() => handleOpenRemito(selectedSale)}
                title="Remito de entrega: sin precios, con firma de quien recibe"
              >
                <Truck className="w-4 h-4 text-emerald-400" />
                <span>Remito</span>
              </Button>
              <Button
                className="flex-1 gap-1.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md shadow-blue-900/30"
                disabled={downloadingSale}
                onClick={() => handleDownloadSalePDF(selectedSale)}
              >
                {downloadingSale ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>Descargar PDF</span>
              </Button>
            </div>

            {/* Void button */}
            {!selectedSale.voided && (
              <Button variant="destructive" className="w-full mt-1" onClick={handleVoidSale} disabled={voiding}>
                <Ban className="w-4 h-4" />
                {voiding ? 'Anulando...' : 'Anular venta'}
              </Button>
            )}
          </div>
        )}
      </Modal>

      {/* Sale PDF Preview Modal */}
      <InvoicePreviewModal
        open={showPreviewModal}
        onClose={() => setShowPreviewModal(false)}
        invoiceData={previewPdfData}
      />
    </div>
  )
}
