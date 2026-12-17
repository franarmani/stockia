import type { Sale, SaleItem, Product } from '@/types/database'

export type CustomerSaleWithItems = Sale & {
  sale_items?: (SaleItem & { product?: Pick<Product, 'id' | 'name' | 'code'> | null })[]
}

export interface CustomerPaymentRecord {
  id: string
  amount: number
  description: string
  created_at: string
}

export type CreditSaleStatus = 'paid' | 'partial' | 'pending'

export interface CreditSaleAllocation {
  sale: CustomerSaleWithItems
  total: number
  paidAmount: number
  remainingAmount: number
  status: CreditSaleStatus
  itemsSummary: string
}

export interface LedgerEntry {
  id: string
  date: string
  type: 'charge' | 'payment'
  concept: string
  itemsSummary?: string
  charge: number
  payment: number
  balance: number
  saleId?: string | null
}

/** Normaliza texto para búsquedas sin distinguir mayúsculas ni tildes (ej: "FOGON" === "Fogón"). */
// Código interno de idempotencia que agrega la sincronización a la nota de las ventas; no es para el usuario.
export const cleanNote = (n?: string | null) => (n || '').replace(/\s*\[offline:[^\]]*\]/g, '').trim()

export function normalizeSearchText(text: string | null | undefined): string {
  if (!text) return ''
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export function formatSaleItemsSummary(sale: CustomerSaleWithItems): string {
  const items = sale.sale_items ?? []
  if (items.length === 0) return cleanNote(sale.note) || 'Compra a cuenta corriente'
  return items
    .map((item) => {
      const name = item.product?.name || 'Producto'
      const qty = Number(item.quantity) || 1
      return qty === 1 ? name : `${qty}x ${name}`
    })
    .join(', ')
}

/**
 * Extrae el prefijo de ID de venta si un pago fue registrado como contrapartida explícita
 * de una venta (formato "[ref:XXXXXXXX]").
 */
function extractReferencedSalePrefix(description: string): string | null {
  const match = description.match(/\[ref:([a-f0-9-]{6,36})\]/i)
  return match ? match[1].toLowerCase() : null
}

/** Limpia la etiqueta técnica [ref:...] para mostrar la descripción amigable al usuario. */
export function cleanPaymentDescription(description: string): string {
  return description.replace(/\s*\[ref:[a-f0-9-]{6,36}\]/gi, '').trim()
}

/**
 * Calcula qué compras en cuenta corriente ya están pagadas, parcialmente pagadas o pendientes.
 * 1) Primero imputa pagos que referencien explícitamente una venta ([ref:id]).
 * 2) Luego imputa el resto de pagos por orden FIFO (de la compra más vieja a la más nueva).
 */
export function computeCreditSaleAllocations(
  sales: CustomerSaleWithItems[],
  payments: CustomerPaymentRecord[],
): CreditSaleAllocation[] {
  const creditSales = sales
    .filter((s) => s.payment_method === 'account' && !s.voided)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))

  const paidBySaleId = new Map<string, number>()
  for (const s of creditSales) {
    paidBySaleId.set(s.id, 0)
  }

  let unallocatedPayments = 0

  for (const p of payments) {
    const amount = Math.max(0, Number(p.amount) || 0)
    if (amount <= 0) continue

    const refPrefix = extractReferencedSalePrefix(p.description || '')
    if (refPrefix) {
      const matched = creditSales.find((s) => s.id.toLowerCase().startsWith(refPrefix))
      if (matched) {
        const currentPaid = paidBySaleId.get(matched.id) ?? 0
        const saleTotal = Math.max(0, Number(matched.total) || 0)
        const canApply = Math.min(amount, Math.max(0, saleTotal - currentPaid))
        paidBySaleId.set(matched.id, Math.round((currentPaid + canApply) * 100) / 100)
        const leftover = Math.round((amount - canApply) * 100) / 100
        if (leftover > 0) unallocatedPayments = Math.round((unallocatedPayments + leftover) * 100) / 100
        continue
      }
    }

    unallocatedPayments = Math.round((unallocatedPayments + amount) * 100) / 100
  }

  // Aplicar saldo de pagos restantes en orden FIFO (de la venta más antigua a la más nueva)
  for (const s of creditSales) {
    if (unallocatedPayments <= 0) break
    const saleTotal = Math.max(0, Number(s.total) || 0)
    const currentPaid = paidBySaleId.get(s.id) ?? 0
    const pending = Math.max(0, Math.round((saleTotal - currentPaid) * 100) / 100)
    if (pending <= 0) continue

    const applied = Math.min(pending, unallocatedPayments)
    paidBySaleId.set(s.id, Math.round((currentPaid + applied) * 100) / 100)
    unallocatedPayments = Math.round((unallocatedPayments - applied) * 100) / 100
  }

  // Devolver de más nueva a más vieja para mostrar en la UI
  return creditSales
    .map((sale) => {
      const total = Math.max(0, Number(sale.total) || 0)
      const paidAmount = Math.min(total, paidBySaleId.get(sale.id) ?? 0)
      const remainingAmount = Math.max(0, Math.round((total - paidAmount) * 100) / 100)
      const status: CreditSaleStatus =
        remainingAmount <= 0.01 ? 'paid' : paidAmount > 0.01 ? 'partial' : 'pending'

      return {
        sale,
        total,
        paidAmount,
        remainingAmount,
        status,
        itemsSummary: formatSaleItemsSummary(sale),
      }
    })
    .sort((a, b) => b.sale.created_at.localeCompare(a.sale.created_at))
}

/**
 * Construye el libro mayor de cuenta corriente (Debe / Haber / Saldo acumulado)
 * combinando compras en cuenta corriente con pagos / contrapartidas.
 */
export function buildCustomerLedger(
  sales: CustomerSaleWithItems[],
  payments: CustomerPaymentRecord[],
): LedgerEntry[] {
  const raw: Omit<LedgerEntry, 'balance'>[] = []

  for (const sale of sales) {
    if (sale.payment_method !== 'account' || sale.voided) continue
    const summary = formatSaleItemsSummary(sale)
    raw.push({
      id: `sale-${sale.id}`,
      date: sale.created_at,
      type: 'charge',
      concept: summary,
      itemsSummary: summary,
      charge: Math.max(0, Number(sale.total) || 0),
      payment: 0,
      saleId: sale.id,
    })
  }

  for (const p of payments) {
    const clean = cleanPaymentDescription(p.description || '')
    raw.push({
      id: `pay-${p.id}`,
      date: p.created_at,
      type: 'payment',
      concept: clean || 'Pago / Contrapartida',
      charge: 0,
      payment: Math.max(0, Number(p.amount) || 0),
      saleId: null,
    })
  }

  raw.sort((a, b) => a.date.localeCompare(b.date))

  let running = 0
  const withBalance: LedgerEntry[] = raw.map((entry) => {
    running = Math.round((running + entry.charge - entry.payment) * 100) / 100
    return { ...entry, balance: running }
  })

  // Mostrar del más reciente al más antiguo
  return withBalance.reverse()
}
