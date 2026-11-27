import { useEffect, useState } from 'react'
import CryptoPanel from './CryptoPanel'
import { normalizePlan } from '@/config/plans'
import { Navigate } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import { openExternal } from '@/desktop/openExternal'
import Modal from '@/components/ui/Modal'
import { useAuthStore } from '@/stores/authStore'
import {
  Users, CheckCircle2, Clock, XCircle,
  Search, RefreshCw, MessageCircle, LogOut,
  Building2, TrendingUp, AlertTriangle, Copy,
  CreditCard, ImageIcon, ThumbsUp, ThumbsDown,
  Calendar, Smartphone,
} from 'lucide-react'
import { toast } from 'sonner'
import { format, addDays } from 'date-fns'
import { es } from 'date-fns/locale'

const WA_NUMBER = '5492915716099'
const ALIAS = 'farmani2.ppay'

/* ─── Types ─── */
interface BusinessRow {
  id: string
  name: string
  email: string
  phone: string | null
  plan: string
  subscription_status: string
  trial_ends_at: string | null
  created_at: string
  cuit: string | null
  custom_monthly_amount?: number | null
  pending_discount_note?: string | null
}

interface PaymentRequest {
  id: string
  business_id: string
  user_id: string
  amount: string
  proof_url: string | null
  status: string
  note: string | null
  reviewed_at: string | null
  created_at: string
  business?: { name: string; email: string; pending_discount_pct: number; pending_discount_note: string | null }
}

function statusLabel(b: BusinessRow) {
  if (b.subscription_status === 'active') return 'Activo'
  if (b.subscription_status === 'expired') return 'Vencido'
  if (b.subscription_status === 'trial') {
    if (b.trial_ends_at && new Date(b.trial_ends_at) < new Date()) return 'Trial vencido'
    return 'Trial'
  }
  return b.subscription_status
}

function statusColor(b: BusinessRow): string {
  const s = statusLabel(b)
  if (s === 'Activo') return 'bg-green-500/15 text-green-400 border-green-500/25'
  if (s === 'Trial') return 'bg-blue-500/15 text-blue-400 border-blue-500/25'
  if (s === 'Trial vencido') return 'bg-amber-500/15 text-amber-400 border-amber-500/25'
  return 'bg-red-500/15 text-red-400 border-red-500/25'
}

/* ─── Main Component ─── */
export default function AdminPage() {
  const { profile, user, signOut, loading: authLoading } = useAuthStore()
  const [tab, setTab] = useState<'businesses' | 'payments' | 'usdt'>('businesses')
  const [businesses, setBusinesses] = useState<BusinessRow[]>([])
  const [paymentRequests, setPaymentRequests] = useState<PaymentRequest[]>([])
  const [loadingPayments, setLoadingPayments] = useState(false)
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'trial' | 'active' | 'expired'>('all')
  const [updating, setUpdating] = useState<string | null>(null)

  const isSuperadmin = !!profile?.is_superadmin
  const isAdminUser = profile?.email === 'francoarmani107@gmail.com'
  const canManagePlans = isSuperadmin && isAdminUser


  // Instancias de Z-API asignadas a mano (hasta tener cuenta de partner)
  const [waAssigned, setWaAssigned] = useState<Set<string>>(new Set())
  const [waBusiness, setWaBusiness] = useState<BusinessRow | null>(null)
  const [waForm, setWaForm] = useState({ instance_id: '', instance_token: '', client_token: '' })
  const [waSaving, setWaSaving] = useState(false)

  async function waCall<T>(body: Record<string, unknown>): Promise<T> {
    const { data, error } = await supabase.functions.invoke('whatsapp-admin', { body })
    if (error) {
      const detail = await (error as any).context?.json?.().catch(() => null)
      throw new Error(detail?.error || error.message)
    }
    return data as T
  }

  async function fetchWaAssigned() {
    try {
      const { assigned } = await waCall<{ assigned: Array<{ business_id: string }> }>({ action: 'list' })
      setWaAssigned(new Set(assigned.map(row => row.business_id)))
    } catch {}
  }

  async function saveWaInstance() {
    if (!waBusiness) return
    setWaSaving(true)
    try {
      const result = await waCall<{ webhook_configured: boolean }>({ action: 'assign', business_id: waBusiness.id, ...waForm })
      toast.success(result.webhook_configured
        ? 'WhatsApp asignado. El negocio ya puede escanear el QR desde CajaGo.'
        : 'Instancia guardada, pero no se pudo configurar el webhook en Z-API: revisá el ID, el token y el Client-Token.')
      setWaBusiness(null)
      fetchWaAssigned()
    } catch (error: any) {
      toast.error(error.message)
    } finally {
      setWaSaving(false)
    }
  }

  async function removeWaInstance() {
    if (!waBusiness || !confirm(`¿Quitar la instancia de WhatsApp de ${waBusiness.name}?`)) return
    try {
      await waCall({ action: 'unassign', business_id: waBusiness.id })
      toast.success('Instancia quitada')
      setWaBusiness(null)
      fetchWaAssigned()
    } catch (error: any) {
      toast.error(error.message)
    }
  }

  useEffect(() => {
    if (!isSuperadmin) return
    fetchAll()
    fetchPaymentRequests()
    fetchWaAssigned()
  }, [isSuperadmin])

  // Guard: only superadmin (AFTER hooks to comply with React rules)
  // Sin sesión (por ejemplo, en un dominio nuevo): a iniciar sesión; el superadmin vuelve directo acá.
  if (!profile) return authLoading ? null : <Navigate to="/login?next=/admin" replace />
  if (!isSuperadmin) return <Navigate to="/menu" replace />

  async function fetchPaymentRequests() {
    setLoadingPayments(true)
    const { data, error } = await supabase
      .from('payment_requests')
      .select('*')
      .order('created_at', { ascending: false })
    if (error) toast.error('Error cargando solicitudes: ' + error.message)
    else {
      const requests = data ?? []
      const businessIds = [...new Set(requests.map(request => request.business_id))]
      const { data: linkedBusinesses } = businessIds.length
        ? await supabase
            .from('businesses')
            .select('id, name, email, pending_discount_pct, pending_discount_note')
            .in('id', businessIds)
        : { data: [] }
      const businessesById = new Map((linkedBusinesses ?? []).map(business => [business.id, business]))
      setPaymentRequests(requests.map(request => ({
        ...request,
        business: businessesById.get(request.business_id),
      })))
    }
    setLoadingPayments(false)
  }

  // Los comprobantes son privados: se abren con un link que vence en 10 minutos.
  async function openProof(proof: string) {
    const path = proof.includes('/payment-proofs/') ? proof.split('/payment-proofs/')[1].split('?')[0] : proof
    const { data, error } = await supabase.storage.from('payment-proofs').createSignedUrl(path, 600)
    if (error || !data) { toast.error('No se pudo abrir el comprobante'); return }
    openExternal(data.signedUrl)
  }

  async function approvePayment(req: PaymentRequest) {
    setUpdating(req.id)
    // Extiende 30 días el negocio (y los vinculados), aplica el plan elegido y marca los referidos.
    const { error: reqErr } = await supabase.rpc('approve_payment_request' as any, { p_request_id: req.id })
    if (reqErr) { toast.error(reqErr.message); setUpdating(null); return }
    toast.success('✅ Pago aprobado: cuenta activa por 30 días')
    setPaymentRequests(prev => prev.map(r => r.id === req.id ? { ...r, status: 'approved' } : r))
    setUpdating(null)
  }

  async function rejectPayment(req: PaymentRequest) {
    setUpdating(req.id)
    const { error } = await supabase
      .from('payment_requests')
      .update({ status: 'rejected', reviewed_at: new Date().toISOString() })
      .eq('id', req.id)
    if (error) { toast.error(error.message); setUpdating(null); return }
    toast.success('Solicitud rechazada')
    setPaymentRequests(prev => prev.map(r => r.id === req.id ? { ...r, status: 'rejected' } : r))
    setUpdating(null)
  }

  async function fetchAll() {
    setLoading(true)
    const { data, error } = await supabase
      .from('businesses')
      .select('id, name, email, phone, plan, subscription_status, trial_ends_at, created_at, cuit, custom_monthly_amount, pending_discount_note')
      .order('created_at', { ascending: false })

    if (error) {
      toast.error('Error cargando negocios: ' + error.message)
    } else {
      setBusinesses(data ?? [])
    }
    setLoading(false)
  }

  async function setStatus(id: string, status: 'active' | 'expired') {
    setUpdating(id)
    const yesterday = new Date(Date.now() - 86400000).toISOString()
    const updates: Partial<BusinessRow> =
      status === 'active'
        ? { subscription_status: 'active', trial_ends_at: new Date(Date.now() + 30 * 86400000).toISOString() }
        : { subscription_status: 'expired', trial_ends_at: yesterday }

    const { error } = await supabase
      .from('businesses')
      .update(updates)
      .eq('id', id)

    if (error) {
      toast.error('Error: ' + error.message)
    } else {
      toast.success(status === 'active' ? '✅ Cuenta activada' : '🔒 Cuenta desactivada')
      setBusinesses(prev =>
        prev.map(b => b.id === id ? { ...b, subscription_status: status, trial_ends_at: status === 'expired' ? yesterday : b.trial_ends_at } : b)
      )
    }
    setUpdating(null)
  }

  async function updatePlan(id: string, plan: string) {
    if (!canManagePlans) return
    setUpdating(id)
    const { error } = await supabase
      .from('businesses')
      .update({ plan })
      .eq('id', id)

    if (error) {
      toast.error('Error: ' + error.message)
    } else {
      toast.success('Plan actualizado ✅')
      setBusinesses(prev => prev.map(b => b.id === id ? { ...b, plan } : b))
    }
    setUpdating(null)
  }

  async function addSubscriptionDays(id: string, currentTrialEnds: string | null) {
    setUpdating(id)
    const baseDate = (currentTrialEnds && new Date(currentTrialEnds) > new Date())
      ? new Date(currentTrialEnds)
      : new Date()
    
    const newDate = addDays(baseDate, 30).toISOString()
    
    const { error } = await supabase
      .from('businesses')
      .update({ 
        trial_ends_at: newDate,
        subscription_status: 'trial' // Ensure it's active
      })
      .eq('id', id)

    if (error) {
      toast.error('Error: ' + error.message)
    } else {
      toast.success('📅 +30 días agregados')
      setBusinesses(prev => prev.map(b => b.id === id ? { ...b, trial_ends_at: newDate, subscription_status: 'trial' } : b))
    }
    setUpdating(id === updating ? null : updating) // Fixed potential state conflict
    setUpdating(null)
  }

  async function updateTrialDate(id: string, dateStr: string) {
    if (!dateStr) return
    setUpdating(id)
    const newDate = new Date(dateStr).toISOString()
    const { error } = await supabase
      .from('businesses')
      .update({ trial_ends_at: newDate })
      .eq('id', id)

    if (error) {
      toast.error('Error: ' + error.message)
    } else {
      toast.success('Fecha actualizada ✅')
      setBusinesses(prev => prev.map(b => b.id === id ? { ...b, trial_ends_at: newDate } : b))
    }
    setUpdating(null)
  }

  function openWA(business: BusinessRow, type: 'activar' | 'vencido') {
    const msg = type === 'activar'
      ? `Hola! Tu cuenta en CajaGo ha sido activada ✅. Si todavía no instalaste el programa, descargalo en https://cajago.net/descargar — Cualquier consulta avisame. Saludos, Fran`
      : `Hola! Tu período de prueba en CajaGo ha vencido 📅. Para seguir usando el sistema transferí el valor de tu plan (Básico $38.000, Premium $70.000 o VIP $110.000) al alias *${ALIAS}* y avisame por acá. Saludos, Fran`

    const phone = business.phone?.replace(/\D/g, '') || ''
    const url = phone
      ? `https://wa.me/${phone}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`
    window.open(url, '_blank')
  }

  function copyAlias() {
    navigator.clipboard.writeText(ALIAS)
    toast.success('Alias copiado: ' + ALIAS)
  }

  // Stats
  const total = businesses.length
  const activos = businesses.filter(b => b.subscription_status === 'active').length
  const trials = businesses.filter(b => b.subscription_status === 'trial' && (!b.trial_ends_at || new Date(b.trial_ends_at) >= new Date())).length
  const vencidos = businesses.filter(b =>
    b.subscription_status === 'expired' ||
    (b.subscription_status === 'trial' && !!b.trial_ends_at && new Date(b.trial_ends_at) < new Date())
  ).length
  const pendingPayments = paymentRequests.filter(r => r.status === 'pending').length

  // Filter + search
  const filtered = businesses.filter(b => {
    const matchSearch = !search ||
      b.name.toLowerCase().includes(search.toLowerCase()) ||
      b.email.toLowerCase().includes(search.toLowerCase()) ||
      (b.phone ?? '').includes(search)

    const st = statusLabel(b)
    const matchFilter =
      filter === 'all' ? true :
      filter === 'active' ? st === 'Activo' :
      filter === 'trial' ? (st === 'Trial' || st === 'Trial vencido') :
      filter === 'expired' ? (st === 'Vencido' || st === 'Trial vencido') :
      true

    return matchSearch && matchFilter
  })

  return (
    <div className="min-h-screen app-bg text-white">

      {/* Header */}
      <header className="glass-header sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-green-500/20 flex items-center justify-center">
              <Building2 className="w-4 h-4 text-green-400" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-white">Panel Admin — CajaGo</h1>
              <p className="text-[10px] text-white/35">{user?.email}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* Alias de cobro */}
            <button
              onClick={copyAlias}
              className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 glass-card text-xs text-white/60 hover:text-white rounded-xl transition-colors"
            >
              <Copy className="w-3 h-3" />
              {ALIAS}
            </button>
            <button
              onClick={fetchAll}
              className="w-8 h-8 glass-card rounded-xl flex items-center justify-center text-white/50 hover:text-white transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading || loadingPayments ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={signOut}
              className="w-8 h-8 glass-card rounded-xl flex items-center justify-center text-white/50 hover:text-red-400 transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">

        {/* Alias banner */}
        <div className="glass-card p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 border border-green-500/20 bg-green-500/5">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-green-500/10 border border-green-500/20 flex items-center justify-center shrink-0">
              <CreditCard className="w-7 h-7 text-green-400" />
            </div>
            <div>
              <p className="text-[10px] text-green-400 font-black uppercase tracking-[0.2em] mb-1">Alias de cobro principal</p>
              <p className="text-2xl font-black text-white tracking-tight">{ALIAS}</p>
              <p className="text-xs text-white/40 font-medium">Básico $38.000 · Premium $70.000 · VIP $110.000 por mes</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={copyAlias}
              className="inline-flex items-center gap-1.5 px-4 py-2 glass-card text-sm text-white/70 hover:text-white rounded-xl transition-colors"
            >
              <Copy className="w-3.5 h-3.5" /> Copiar alias
            </button>
            <a
              href={`https://wa.me/${WA_NUMBER}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-green-600/80 hover:bg-green-600 text-white text-sm font-semibold rounded-xl transition-colors"
            >
              <MessageCircle className="w-3.5 h-3.5" /> Mi WA
            </a>
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {[
            { label: 'Total negocios', val: total, icon: Users, color: 'text-white', bg: 'bg-white/5' },
            { label: 'Activos', val: activos, icon: CheckCircle2, color: 'text-green-400', bg: 'bg-green-500/10' },
            { label: 'En trial', val: trials, icon: Clock, color: 'text-blue-400', bg: 'bg-blue-500/10' },
            { label: 'Vencidos', val: vencidos, icon: XCircle, color: 'text-red-400', bg: 'bg-red-500/10' },
          ].map((s, i) => (
            <div key={i} className="glass-card p-5 flex flex-col gap-3 relative overflow-hidden group hover:border-white/10 transition-all">
              <div className={`w-10 h-10 rounded-xl ${s.bg} border border-white/5 flex items-center justify-center shrink-0 transition-transform group-hover:scale-110`}>
                <s.icon className={`w-5 h-5 ${s.color}`} />
              </div>
              <div>
                <p className={`text-2xl font-black ${s.color} tracking-tight`}>{s.val}</p>
                <p className="text-[11px] text-white/30 font-bold uppercase tracking-widest">{s.label}</p>
              </div>
              <div className={`absolute -right-4 -bottom-4 w-20 h-20 ${s.bg} rounded-full blur-3xl opacity-50`} />
            </div>
          ))}
        </div>

        {/* Tab switcher */}
        <div className="flex gap-2">
          <button
            onClick={() => setTab('businesses')}
            className={`flex items-center gap-2 px-4 h-9 rounded-xl text-sm font-semibold transition-colors ${tab === 'businesses' ? 'gradient-primary text-white' : 'glass-card text-white/50 hover:text-white'}`}
          >
            <Building2 className="w-4 h-4" />
            Negocios
          </button>
          <button
            onClick={() => setTab('payments')}
            className={`flex items-center gap-2 px-4 h-9 rounded-xl text-sm font-semibold transition-colors ${tab === 'payments' ? 'gradient-primary text-white' : 'glass-card text-white/50 hover:text-white'}`}
          >
            <CreditCard className="w-4 h-4" />
            Solicitudes de pago
            {pendingPayments > 0 && (
              <span className="ml-1 bg-amber-500 text-white text-[10px] font-black rounded-full w-4 h-4 flex items-center justify-center">
                {pendingPayments}
              </span>
            )}
          </button>
          <button
            onClick={() => setTab('usdt')}
            className={`flex items-center gap-2 px-4 h-9 rounded-xl text-sm font-semibold transition-colors ${tab === 'usdt' ? 'gradient-primary text-white' : 'glass-card text-white/50 hover:text-white'}`}
          >
            <CreditCard className="w-4 h-4" />
            USDT
          </button>
        </div>

        {tab === 'usdt' ? (
          <CryptoPanel />
        ) : tab === 'payments' ? (
          /* ─── Payment Requests Tab ─── */
          <div className="glass-card overflow-hidden">
            {loadingPayments ? (
              <div className="flex items-center justify-center py-16">
                <RefreshCw className="w-6 h-6 text-white/30 animate-spin" />
              </div>
            ) : paymentRequests.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 gap-2">
                <CreditCard className="w-8 h-8 text-white/20" />
                <p className="text-sm text-white/30">No hay solicitudes de pago</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-white/8">
                      <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Negocio</th>
                      <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Monto</th>
                      <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Comprobante</th>
                      <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Estado</th>
                      <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Fecha</th>
                      <th className="text-right px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paymentRequests.map((req, i) => (
                      <tr key={req.id} className={`border-b border-white/5 last:border-0 ${i % 2 === 0 ? '' : 'bg-white/1'}`}>
                        <td className="px-4 py-3">
                          <p className="text-sm font-semibold text-white">{req.business?.name ?? '—'}</p>
                          <p className="text-[11px] text-white/30">{req.business?.email ?? ''}</p>
                          {!!req.business?.pending_discount_pct && (
                            <p className="text-[11px] text-amber-400 font-semibold mt-0.5">🎁 {req.business.pending_discount_pct}% off — {req.business.pending_discount_note}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm text-white/70 font-semibold">{req.amount}</td>
                        <td className="px-4 py-3">
                          {req.proof_url ? (
                            <button onClick={() => openProof(req.proof_url!)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-400 text-xs font-semibold transition-colors">
                              <ImageIcon className="w-3.5 h-3.5" />
                              Ver imagen
                            </button>
                          ) : (
                            <span className="text-white/25 text-xs">Sin comprobante</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                            req.status === 'approved' ? 'bg-green-500/15 text-green-400 border-green-500/25' :
                            req.status === 'rejected' ? 'bg-red-500/15 text-red-400 border-red-500/25' :
                            'bg-amber-500/15 text-amber-400 border-amber-500/25'
                          }`}>
                            {req.status === 'approved' ? 'Aprobado' : req.status === 'rejected' ? 'Rechazado' : 'Pendiente'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-white/40">
                          {format(new Date(req.created_at), "d MMM yyyy", { locale: es })}
                        </td>
                        <td className="px-4 py-3">
                          {req.status === 'pending' && (
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                disabled={updating === req.id}
                                onClick={() => approvePayment(req)}
                                className="flex items-center gap-1 px-2.5 h-8 rounded-lg bg-green-500/20 hover:bg-green-500/35 text-green-400 text-xs font-bold transition-colors disabled:opacity-50"
                              >
                                <ThumbsUp className="w-3.5 h-3.5" />
                                {updating === req.id ? '...' : 'Aprobar'}
                              </button>
                              <button
                                disabled={updating === req.id}
                                onClick={() => rejectPayment(req)}
                                className="flex items-center gap-1 px-2.5 h-8 rounded-lg bg-red-500/15 hover:bg-red-500/30 text-red-400 text-xs font-bold transition-colors disabled:opacity-50"
                              >
                                <ThumbsDown className="w-3.5 h-3.5" />
                                {updating === req.id ? '...' : 'Rechazar'}
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : (
          <>
        {/* Filtros + búsqueda */}
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-white/30" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Buscar por nombre, email o teléfono..."
              className="w-full pl-9 pr-4 h-10 bg-white/5 border border-white/10 rounded-xl text-sm text-white placeholder-white/25 focus:outline-none focus:border-green-500/50"
            />
          </div>
          <div className="flex gap-1.5">
            {(['all', 'active', 'trial', 'expired'] as const).map(f => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 h-10 rounded-xl text-xs font-semibold transition-colors ${
                  filter === f
                    ? 'gradient-primary text-white'
                    : 'glass-card text-white/50 hover:text-white'
                }`}
              >
                {f === 'all' ? 'Todos' : f === 'active' ? 'Activos' : f === 'trial' ? 'Trial' : 'Vencidos'}
              </button>
            ))}
          </div>
        </div>

        {/* Tabla de clientes */}
        <div className="glass-card overflow-hidden">
          {loading ? (
            <div className="flex items-center justify-center py-16">
              <RefreshCw className="w-6 h-6 text-white/30 animate-spin" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 gap-2">
              <AlertTriangle className="w-8 h-8 text-white/20" />
              <p className="text-sm text-white/30">No se encontraron resultados</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-white/8">
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Negocio</th>
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Contacto</th>
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Estado</th>
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Plan</th>
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Activo hasta</th>
                    <th className="text-left px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Registro</th>
                    <th className="text-right px-4 py-3 text-[11px] font-semibold text-white/35 uppercase tracking-wider">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((b, i) => {
                    const st = statusLabel(b)
                    const isExpiredOrTrialExpired = st === 'Vencido' || st === 'Trial vencido'
                    const isActive = st === 'Activo'
                    return (
                      <tr key={b.id} className={`border-b border-white/5 last:border-0 ${i % 2 === 0 ? '' : 'bg-white/1'}`}>
                        <td className="px-4 py-3">
                          <p className="text-sm font-semibold text-white">{b.name}</p>
                          {b.cuit && <p className="text-[11px] text-white/30">CUIT: {b.cuit}</p>}
                          {b.custom_monthly_amount && (
                            <span className="inline-block mt-0.5 text-[10px] font-bold text-amber-300 bg-amber-500/15 border border-amber-500/25 px-1.5 py-0.5 rounded">
                              Abono esp: ${Number(b.custom_monthly_amount).toLocaleString('es-AR')}
                            </span>
                          )}
                          {b.pending_discount_note && (
                            <p className="text-[10px] text-amber-200/80 italic mt-0.5 max-w-xs truncate" title={b.pending_discount_note}>
                              {b.pending_discount_note}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <p className="text-xs text-white/60">{b.email}</p>
                          {b.phone && <p className="text-[11px] text-white/30">{b.phone}</p>}
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-bold border ${statusColor(b)}`}>
                            {st}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {canManagePlans ? (
                            <select
                              value={normalizePlan(b.plan)}
                              onChange={(e) => updatePlan(b.id, e.target.value)}
                              disabled={updating === b.id}
                              className="bg-white/5 border border-white/10 rounded-lg text-[11px] font-bold px-2 py-1 text-white focus:outline-none focus:border-green-500/50"
                            >
                              <option value="basic" className="bg-slate-900">Básico</option>
                              <option value="premium" className="bg-slate-900">Premium</option>
                              <option value="vip" className="bg-slate-900">VIP</option>
                            </select>
                          ) : (
                            <span className="text-[11px] font-bold text-white/60 uppercase">
                              {b.plan || 'basic'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="date"
                            defaultValue={b.trial_ends_at ? b.trial_ends_at.split('T')[0] : ''}
                            onChange={(e) => updateTrialDate(b.id, e.target.value)}
                            disabled={updating === b.id}
                            className="bg-white/5 border border-white/10 rounded-lg text-[11px] font-bold px-2 py-1.5 text-white focus:outline-none focus:border-blue-500/50 w-[120px] transition-all hover:bg-white/10"
                          />
                        </td>
                        <td className="px-4 py-3 text-xs text-white/40">
                          {format(new Date(b.created_at), "d MMM yyyy", { locale: es })}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1.5">
                            {/* WhatsApp */}
                            <button
                              onClick={() => openWA(b, isExpiredOrTrialExpired ? 'vencido' : 'activar')}
                              className="w-8 h-8 rounded-lg bg-green-600/20 hover:bg-green-600/40 flex items-center justify-center text-green-400 transition-colors"
                              title="Enviar WhatsApp"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </button>

                            {/* Asignar instancia de WhatsApp IA */}
                            <button
                              onClick={() => { setWaBusiness(b); setWaForm({ instance_id: '', instance_token: '', client_token: '' }) }}
                              className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${waAssigned.has(b.id) ? 'bg-emerald-500/25 text-emerald-300' : 'bg-white/5 hover:bg-white/10 text-white/50'}`}
                              title={waAssigned.has(b.id) ? 'WhatsApp IA asignado' : 'Asignar WhatsApp IA'}
                            >
                              <Smartphone className="w-3.5 h-3.5" />
                            </button>

                            {/* Sumar 30 días */}
                            <button
                              disabled={updating === b.id}
                              onClick={() => addSubscriptionDays(b.id, b.trial_ends_at)}
                              className="w-8 h-8 rounded-lg bg-blue-500/15 hover:bg-blue-500/40 flex items-center justify-center text-blue-400 transition-colors"
                              title="Sumar 30 días"
                            >
                              <Calendar className="w-3.5 h-3.5" />
                            </button>

                            {/* Activar */}
                            {!isActive && (
                              <button
                                disabled={updating === b.id}
                                onClick={() => setStatus(b.id, 'active')}
                                className="px-2.5 h-8 rounded-lg bg-green-500/20 hover:bg-green-500/35 text-green-400 text-xs font-bold transition-colors disabled:opacity-50"
                                title="Activar cuenta"
                              >
                                {updating === b.id ? '...' : 'Activar'}
                              </button>
                            )}

                            {/* Desactivar */}
                            {isActive && (
                              <button
                                disabled={updating === b.id}
                                onClick={() => setStatus(b.id, 'expired')}
                                className="px-2.5 h-8 rounded-lg bg-red-500/15 hover:bg-red-500/30 text-red-400 text-xs font-bold transition-colors disabled:opacity-50"
                                title="Desactivar cuenta"
                              >
                                {updating === b.id ? '...' : 'Desactivar'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Instrucciones */}
        <div className="glass-card p-5 border border-amber-500/15 bg-amber-500/5">
          <div className="flex gap-3">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-amber-400">Cómo activar un cliente que pagó</p>
              <ol className="text-xs text-white/50 space-y-1 list-decimal ml-4">
                <li>El cliente te escribe por WhatsApp confirmando la transferencia al alias <span className="text-white font-medium">{ALIAS}</span></li>
                <li>Verificás el pago en tu banco/billetera</li>
                <li>Buscás su negocio en esta tabla y presionás <span className="text-green-400 font-semibold">Activar</span></li>
                <li>Opcionalmente le mandás un WA de confirmación con el botón verde</li>
              </ol>
            </div>
          </div>
        </div>
          </>
        )}

            <Modal open={!!waBusiness} onClose={() => setWaBusiness(null)} title={`WhatsApp IA · ${waBusiness?.name ?? ''}`} size="sm">
        <div className="space-y-3">
          <p className="text-[13px] leading-5 text-white/55">
            Creá una instancia en tu panel de Z-API (Instâncias → Criar instância) y pegá sus datos. El comercio después entra a
            WhatsApp IA en CajaGo, toca "Conectar" y escanea el QR con <b>su</b> celular.
          </p>
          {(['instance_id', 'instance_token', 'client_token'] as const).map(field => (
            <div key={field}>
              <label className="mb-1 block text-xs text-white/60">
                {field === 'instance_id' ? 'ID de la instancia' : field === 'instance_token' ? 'Token de la instancia' : 'Client-Token (opcional si ya está cargado en el servidor)'}
              </label>
              <input value={waForm[field]} onChange={e => setWaForm({ ...waForm, [field]: e.target.value })} autoComplete="off"
                className="h-10 w-full rounded-lg border border-white/10 bg-white/5 px-3 text-sm text-white focus:outline-none focus:border-primary/40" />
            </div>
          ))}
          <div className="flex items-center justify-between gap-2 pt-1">
            {waBusiness && waAssigned.has(waBusiness.id)
              ? <button onClick={removeWaInstance} className="h-9 rounded-lg px-3 text-[13px] font-semibold text-red-300/80 hover:bg-red-500/10">Quitar instancia</button>
              : <span />}
            <button onClick={saveWaInstance} disabled={waSaving || !waForm.instance_id.trim() || !waForm.instance_token.trim()}
              className="h-9 rounded-lg bg-[#6178ee] px-4 text-[13px] font-semibold text-white hover:bg-[#6f8cff] disabled:opacity-50">
              {waSaving ? 'Guardando…' : 'Asignar'}
            </button>
          </div>
        </div>
      </Modal>
</div>
    </div>
  )
}
