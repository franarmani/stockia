import { useEffect, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/sync/syncEngine'
import { getLocalProducts, getLocalCustomers } from '@/sync/storage'
import { cachedQuery, todayKey } from '@/sync/remote'
import { useAuthStore } from '@/stores/authStore'
import { useBusinessStore } from '@/stores/businessStore'
import { formatCurrency } from '@/lib/utils'
import Badge from '@/components/ui/Badge'
import StatCard from '@/components/ui/StatCard'
import LoadingSpinner from '@/components/ui/LoadingSpinner'
import { useNavigate } from 'react-router-dom'
import {
  DollarSign,
  ShoppingCart,
  TrendingUp,
  AlertTriangle,
  ArrowRight,
  Plus,
  Wallet,
  Percent,
} from 'lucide-react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import type { Product } from '@/types/database'
import { UNIT_SHORT, type ProductUnit } from '@/types/database'
import { isDecimalUnit } from '@/stores/posStore'
import Button from '@/components/ui/Button'
import { getGlobalCopilotInsight, type AnalysisResult } from '@/services/intelligenceService'
import { Zap, Loader2, CheckCircle2, Info, ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { usePlan } from '@/hooks/usePlan'
import { MercadoPagoPromptBanner, SubscriptionStatusWidget } from '@/features/subscription'
import PaymentNotificationModal from '@/components/modals/PaymentNotificationModal'

interface DashboardData {
  todaySales: number
  todayCount: number
  todayCost: number
  todayMargin: number
  avgTicket: number
  lowStockProducts: Product[]
  debtTotal: number
  debtCount: number
  chartData: { name: string; ventas: number }[]
  cajaOpen: boolean
  cajaExpected: number
}

export default function DashboardPage() {
  const { profile } = useAuthStore()
  const { isPremium, hasFeature } = usePlan()
  const navigate = useNavigate()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [analyzing, setAnalyzing] = useState(false)
  const [insight, setInsight] = useState<AnalysisResult | null>(null)
  const [showPaymentModal, setShowPaymentModal] = useState(false)

  const { business } = useBusinessStore()

  useEffect(() => {
    // Relying on global blocker in App.tsx
  }, [business?.subscription_status])

  useEffect(() => {
    if (!profile?.business_id) return
    fetchDashboard()
    return syncEngine.onSynced(() => { fetchDashboard() })
  }, [profile?.business_id])

  async function fetchDashboard() {
    if (!profile) return
    const businessId = profile.business_id
    const today = new Date()
    const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString()
    const sevenDaysAgo = new Date()
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6)
    const startOfWeek = new Date(sevenDaysAgo.getFullYear(), sevenDaysAgo.getMonth(), sevenDaysAgo.getDate()).toISOString()

    // Servidor (o lo último guardado sin conexión) + ventas de este equipo todavía sin sincronizar.
    const day = todayKey()
    const [salesTodayRes, salesWeekRes, localProducts, sessions, salesDetailRes, pendingSales] = await Promise.all([
      cachedQuery(`dash_sales_today_v:${businessId}:${day}`, supabase.from('sales').select('total').eq('business_id', businessId).eq('voided', false).gte('created_at', startOfDay)),
      cachedQuery(`dash_sales_week_v:${businessId}:${day}`, supabase.from('sales').select('total, created_at').eq('business_id', businessId).eq('voided', false).gte('created_at', startOfWeek)),
      getLocalProducts(businessId),
      syncEngine.pullRows<any>('cash_sessions', businessId, () => supabase.from('cash_sessions').select('*').eq('business_id', businessId)),
      cachedQuery(`dash_sales_detail_v:${businessId}:${day}`, supabase.from('sales').select('*, sale_items(quantity, price, product:products(purchase_price))').eq('business_id', businessId).eq('voided', false).gte('created_at', startOfDay)),
      syncEngine.getPendingSales(businessId),
    ])

    const pendingToday = pendingSales.filter(p => p.sale.created_at >= startOfDay)
    const todayData = [...((salesTodayRes.data as any[]) || []), ...pendingToday.map(p => ({ total: p.sale.total }))]
    const weekData = [
      ...((salesWeekRes.data as any[]) || []),
      ...pendingSales.filter(p => p.sale.created_at >= startOfWeek).map(p => ({ total: p.sale.total, created_at: p.sale.created_at })),
    ]
    const todaySales = todayData.reduce((s: number, v: any) => s + v.total, 0)

    // Calculate real cost from sale_items
    const salesWithItems = (salesDetailRes.data as any[]) || []
    const todayCost = salesWithItems.reduce((total: number, sale: any) => {
      return total + (sale.sale_items || []).reduce((c: number, item: any) => {
        return c + (item.product?.purchase_price || 0) * item.quantity
      }, 0)
    }, 0) + pendingToday.reduce((total, p) => total + p.items.reduce((c, item) => c + item.cost_at_sale * item.quantity, 0), 0)
    const todayMargin = todaySales > 0 ? ((todaySales - todayCost) / todaySales) * 100 : 0

    // Cash register status
    const openSession = sessions.find((session: any) => session.status === 'open') || null
    let cajaExpected = 0
    if (openSession) {
      const movements = await syncEngine.pullRows<any>('cash_movements', businessId, () =>
        supabase.from('cash_movements').select('*').eq('session_id', openSession.id))
      const movs = movements.filter((m: any) => m.session_id === openSession.id)
      const salesTotal = movs.filter((m: any) => m.type === 'sale').reduce((s: number, m: any) => s + m.amount, 0)
      const incomeTotal = movs.filter((m: any) => m.type === 'income').reduce((s: number, m: any) => s + m.amount, 0)
      const withdrawals = movs.filter((m: any) => m.type === 'withdrawal').reduce((s: number, m: any) => s + m.amount, 0)
      cajaExpected = (openSession.opening_amount || 0) + salesTotal + incomeTotal - withdrawals
    }

    const dayNames = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
    const chartEntries: { name: string; ventas: number }[] = []
    for (let i = 0; i < 7; i++) {
      const d = new Date()
      d.setDate(d.getDate() - (6 - i))
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate())
      const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
      const dayTotal = weekData
        .filter((s: any) => { const sd = new Date(s.created_at); return sd >= dayStart && sd < dayEnd })
        .reduce((sum: number, s: any) => sum + s.total, 0)
      chartEntries.push({ name: dayNames[d.getDay()], ventas: dayTotal })
    }

    const debtors = (await getLocalCustomers(businessId)).filter((c) => Number(c.balance) > 0)
    const debtTotal = debtors.reduce((sum, c) => sum + Number(c.balance), 0)
    const debtCount = debtors.length
    const lowStockProducts = localProducts
      .filter(p => p.active !== false && p.stock <= 5 && p.stock <= p.stock_min)
      .sort((a, b) => a.stock - b.stock)
      .slice(0, 8) as unknown as Product[]

    setData({
      todaySales,
      todayCount: todayData.length,
      todayCost,
      todayMargin,
      avgTicket: todayData.length > 0 ? todaySales / todayData.length : 0,
      lowStockProducts,
      debtTotal,
      debtCount,
      chartData: chartEntries,
      cajaOpen: !!openSession,
      cajaExpected,
    })
    setLoading(false)
  }

  async function runGlobalAnalysis() {
    if (!data) return
    if (!hasFeature('intelligence')) {
      toast.info('El análisis inteligente con IA está en el plan VIP. Podés cambiar de plan en Configuración → Suscripción.')
      return
    }
    setAnalyzing(true)
    try {
      const result = await getGlobalCopilotInsight({
        totalSales: data.todaySales,
        productsSummary: `${data.lowStockProducts.length} con stock bajo`,
        lowStock: data.lowStockProducts.map(p => p.name).join(', ') || 'Ninguno',
        deadStock: 'Datos no disponibles aún',
        debts: 'Consultar módulo de clientes'
      })
      setInsight(result)
      toast.success('Análisis de negocio completado')
    } catch (error) {
      toast.error('Error al consultar al copiloto')
    } finally {
      setAnalyzing(false)
    }
  }

  if (loading) return <LoadingSpinner />
  if (!data) return null

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Alerta de suscripción a débito automático con Mercado Pago */}
      <MercadoPagoPromptBanner />

      {/* Días disponibles de suscripción */}
      <SubscriptionStatusWidget />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="cg-title text-[clamp(1.6rem,4vw,2.25rem)]">
            Hola, {profile?.name?.split(' ')[0]}
          </h1>
          <p className="text-muted-foreground text-[13px] mt-1 capitalize">
            {new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}
          </p>
        </div>
        <button onClick={() => navigate('/pos')} className="cg-btn-primary h-11 px-5 text-sm self-start sm:self-auto">
          <Plus className="w-4 h-4" />
          Nueva venta
        </button>
      </div>

      {/* Revenue card */}
      <div className="cg-card overflow-hidden relative p-6">
        <div className="flex items-center justify-between relative z-10">
          <div>
            <p className="text-white/60 text-xs font-medium mb-1">Facturación hoy</p>
            <p className="text-3xl font-bold text-white tracking-tight font-mono tabular-nums">
              {formatCurrency(data.todaySales)}
            </p>
            {data.todayCount > 0 && (
              <p className="text-white/50 text-[12px] mt-1.5">
                {data.todayCount} venta{data.todayCount !== 1 && 's'} · Ganancia: <span className="font-mono tabular-nums">{formatCurrency(data.todaySales - data.todayCost)}</span>
              </p>
            )}
          </div>
          <div className="w-14 h-14 rounded-2xl bg-white/10 flex items-center justify-center">
            <DollarSign className="w-7 h-7 text-white/80" />
          </div>
        </div>
        <div className="pointer-events-none absolute -top-16 -right-10 w-56 h-56 rounded-full bg-[radial-gradient(closest-side,rgba(154,169,255,0.18),transparent)]" />
      </div>

      {/* Cuentas corrientes */}
      <button
        type="button"
        onClick={() => navigate('/customers?deuda=1')}
        className="cg-card p-4 w-full flex items-center justify-between gap-3 text-left hover:border-primary/40 transition-colors"
      >
        <div>
          <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">Cuentas corrientes · por cobrar</p>
          <p className="text-xl font-bold text-foreground font-mono tabular-nums mt-1">{formatCurrency(data.debtTotal)}</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            {data.debtCount > 0 ? `${data.debtCount} ${data.debtCount === 1 ? 'cliente debe' : 'clientes deben'} plata` : 'Nadie te debe por ahora'}
          </p>
        </div>
        <span className="text-xs font-bold text-primary shrink-0">Ver cuentas →</span>
      </button>

      {/* Stats grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard title="Ventas" value={data.todayCount} icon={ShoppingCart} tone="primary" />
        <StatCard title="Ticket prom." value={formatCurrency(data.avgTicket)} icon={TrendingUp} tone="secondary" />
        <StatCard title="Margen" value={`${data.todayMargin.toFixed(1)}%`} icon={Percent} tone="secondary" />
        <div
          className="cg-card p-4 cursor-pointer"
          onClick={() => navigate('/cash-register')}
        >
          <div className="flex items-center justify-between mb-2">
            <p className="text-[11px] font-medium text-muted-foreground uppercase tracking-wide">
              {data.cajaOpen ? 'Caja' : 'Caja cerrada'}
            </p>
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${data.cajaOpen ? 'bg-primary/10' : 'bg-destructive/10'}`}>
              <Wallet className={`w-5 h-5 ${data.cajaOpen ? 'text-primary' : 'text-destructive'}`} />
            </div>
          </div>
          <p className="text-xl font-bold text-foreground font-mono tabular-nums">
            {data.cajaOpen ? formatCurrency(data.cajaExpected) : '—'}
          </p>
        </div>
      </div>

      {/* Low stock */}
      {data.lowStockProducts.length > 0 && (
        <div className="cg-card p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-destructive/10 flex items-center justify-center">
                <AlertTriangle className="w-5 h-5 text-destructive" />
              </div>
              <span className="text-sm font-semibold text-foreground">Stock bajo</span>
            </div>
            <button
              onClick={() => navigate('/products')}
              className="text-xs text-primary hover:text-primary-hover font-semibold flex items-center gap-0.5 transition-colors"
            >
              Ver todo <ArrowRight className="w-3 h-3" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {data.lowStockProducts.slice(0, 6).map((p) => (
              <div key={p.id} className="flex items-center justify-between bg-muted rounded-xl px-3 py-2">
                <span className="text-[13px] text-foreground truncate mr-2">{p.name}</span>
                <Badge variant={p.stock === 0 ? 'destructive' : 'warning'}>
                  {isDecimalUnit(p.unit) ? p.stock.toFixed(1) : p.stock} {UNIT_SHORT[(p.unit || 'u') as ProductUnit]}
                </Badge>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Chart */}
      <div className="cg-card p-5">
        <p className="text-sm font-semibold text-foreground mb-4">Últimos 7 días</p>
        {data.chartData.some(d => d.ventas > 0) ? (
          <ResponsiveContainer width="100%" height={180} minWidth={0}>
            <BarChart data={data.chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(183, 192, 184, 0.1)" vertical={false} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#98a39a' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 10, fill: '#98a39a' }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${(v / 1000).toFixed(0)}k`} />
              <Tooltip
                formatter={(value) => [formatCurrency(Number(value)), 'Ventas']}
                contentStyle={{ borderRadius: '12px', border: '1px solid rgba(183, 192, 184, 0.14)', background: '#182a21', fontSize: '12px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)' }}
                labelStyle={{ color: '#f3f1e7' }}
                itemStyle={{ color: '#f3f1e7' }}
              />
              <Bar dataKey="ventas" fill="#1f8a5e" radius={[6, 6, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div className="flex items-center justify-center h-40 text-muted-foreground text-sm">
            Sin ventas esta semana
          </div>
        )}
      </div>

      {/* Copiloto AI Section */}
      <div className="space-y-4 pb-10">
        <div className="glass-card border-primary/20 bg-primary/5 p-6 relative overflow-hidden group">
          <div className="absolute -top-12 -right-12 w-40 h-40 bg-primary/10 rounded-full blur-3xl" />
          
          <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="max-w-xl">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-10 h-10 rounded-xl bg-primary/20 flex items-center justify-center">
                  <Zap className="w-5 h-5 text-primary" />
                </div>
                <h2 className="text-xl font-bold text-white tracking-tight">Copiloto de Negocio</h2>
              </div>
              <p className="text-white/60 text-sm leading-relaxed">
                Dejá que la IA analice tus ventas, stock y deudas para decirte dónde podés ganar más dinero hoy.
              </p>
            </div>
            <Button 
              size="lg" 
              onClick={runGlobalAnalysis} 
              disabled={analyzing}
              className="gradient-primary shadow-xl shadow-green-900/40 h-14 px-5 sm:px-8 w-full md:w-auto md:min-w-[200px]"
            >
              {analyzing ? (
                <>
                  <Loader2 className="w-5 h-5 mr-3 animate-spin" />
                  Analizando Salud...
                </>
              ) : (
                <>
                  {insight ? 'Actualizar Análisis' : 'Analizar mi Negocio'}
                  <ChevronRight className="w-5 h-5 ml-2" />
                </>
              )}
            </Button>
          </div>
        </div>

        {insight && (
          <div className="animate-fade-in grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="glass-card p-6 border-primary/20 bg-primary/5">
              <div className="flex items-center gap-2 mb-4">
                <CheckCircle2 className="w-5 h-5 text-primary" />
                <h3 className="font-bold text-white">Diagnóstico del Copiloto</h3>
              </div>
              <p className="text-sm text-white/80 leading-relaxed">{insight.diagnosis}</p>
            </div>

            <div className="glass-card p-6 border-primary/20 bg-primary/5 flex flex-col justify-between">
              <div>
                <div className="flex items-center gap-2 mb-4">
                  <TrendingUp className="w-5 h-5 text-primary" />
                  <h3 className="font-bold text-white">Recomendación Clave</h3>
                </div>
                <p className="text-sm text-white/80 leading-relaxed italic">
                  "{insight.recommendations[0]}"
                </p>
              </div>
              <div className="mt-6 pt-4 border-t border-white/10 flex items-center justify-between">
                <span className="text-xs text-white/40 uppercase font-bold tracking-widest">Impacto</span>
                <span className="text-lg font-bold text-primary">{insight.impact}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {showPaymentModal && (
        <PaymentNotificationModal onClose={() => setShowPaymentModal(false)} />
      )}
    </div>
  )
}
