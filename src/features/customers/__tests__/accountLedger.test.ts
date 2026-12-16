import { describe, it, expect } from 'vitest'
import {
  buildCustomerLedger,
  cleanPaymentDescription,
  computeCreditSaleAllocations,
  normalizeSearchText,
  type CustomerSaleWithItems,
} from '../accountLedger'

function makeSale(overrides: Partial<CustomerSaleWithItems> & { id: string; total: number; created_at: string }): CustomerSaleWithItems {
  return {
    business_id: 'biz-1',
    seller_id: 'usr-1',
    customer_id: 'cust-1',
    payment_method: 'account',
    discount: 0,
    surcharge_pct: 0,
    installments: 1,
    receipt_type: 'ticket',
    voided: false,
    voided_at: null,
    note: null,
    sale_items: [],
    ...overrides,
  } as unknown as CustomerSaleWithItems
}

describe('accountLedger', () => {
  it('normaliza búsquedas ignorando tildes y mayúsculas (FOGON === Fogón)', () => {
    expect(normalizeSearchText('FOGON')).toBe('fogon')
    expect(normalizeSearchText('Fogón Criollo 80cm')).toContain(normalizeSearchText('FOGON'))
    expect(normalizeSearchText('Ladrillo Común')).toContain(normalizeSearchText('COMUN'))
  })

  it('imputa pagos FIFO sobre compras en cuenta corriente y distingue Pagado, Parcial y Pendiente', () => {
    const sales = [
      makeSale({ id: 'sale-1', total: 50000, created_at: '2026-12-01T10:00:00Z' }),
      makeSale({ id: 'sale-2', total: 80000, created_at: '2026-12-05T10:00:00Z' }),
      makeSale({ id: 'sale-3', total: 40000, created_at: '2026-12-10T10:00:00Z' }),
      // Venta al contado: no entra en cuenta corriente
      makeSale({ id: 'sale-cash', total: 20000, payment_method: 'cash', created_at: '2026-12-11T10:00:00Z' }),
      // Venta anulada: se ignora
      makeSale({ id: 'sale-void', total: 99000, voided: true, created_at: '2026-12-12T10:00:00Z' }),
    ]

    const payments = [
      { id: 'p1', amount: 70000, description: 'Entrega efectivo', created_at: '2026-12-06T12:00:00Z' },
    ]

    const allocations = computeCreditSaleAllocations(sales, payments)
    expect(allocations).toHaveLength(3)

    const s1 = allocations.find((a) => a.sale.id === 'sale-1')!
    const s2 = allocations.find((a) => a.sale.id === 'sale-2')!
    const s3 = allocations.find((a) => a.sale.id === 'sale-3')!

    expect(s1.status).toBe('paid')
    expect(s1.remainingAmount).toBe(0)

    expect(s2.status).toBe('partial')
    expect(s2.paidAmount).toBe(20000)
    expect(s2.remainingAmount).toBe(60000)

    expect(s3.status).toBe('pending')
    expect(s3.remainingAmount).toBe(40000)
  })

  it('imputa primero una contrapartida explícita [ref:...] a la venta cancelada', () => {
    const sales = [
      makeSale({ id: 'aaaaaaaa-1111-2222-3333-444444444444', total: 50000, created_at: '2026-12-01T10:00:00Z' }),
      makeSale({ id: 'bbbbbbbb-1111-2222-3333-444444444444', total: 30000, created_at: '2026-12-10T10:00:00Z' }),
    ]
    const payments = [
      {
        id: 'p-ref',
        amount: 30000,
        description: 'Cancelación: 100x Ladrillos (10/12) [ref:bbbbbbbb]',
        created_at: '2026-12-12T15:00:00Z',
      },
    ]

    const allocations = computeCreditSaleAllocations(sales, payments)
    const older = allocations.find((a) => a.sale.id.startsWith('aaaaaaaa'))!
    const newer = allocations.find((a) => a.sale.id.startsWith('bbbbbbbb'))!

    expect(newer.status).toBe('paid')
    expect(older.status).toBe('pending')
    expect(cleanPaymentDescription(payments[0].description)).toBe('Cancelación: 100x Ladrillos (10/12)')
  })

  it('arma el libro mayor Debe / Haber / Saldo acumulado correctamente', () => {
    const sales = [
      makeSale({ id: 's1', total: 100000, created_at: '2026-12-01T10:00:00Z' }),
      makeSale({ id: 's2', total: 50000, created_at: '2026-12-05T10:00:00Z' }),
    ]
    const payments = [
      { id: 'p1', amount: 60000, description: 'Pago parcial', created_at: '2026-12-03T10:00:00Z' },
    ]

    const ledger = buildCustomerLedger(sales, payments)
    // Ordenado del más reciente al más antiguo
    expect(ledger).toHaveLength(3)
    expect(ledger[0].balance).toBe(90000) // 100k - 60k + 50k
    expect(ledger[1].balance).toBe(40000) // 100k - 60k
    expect(ledger[2].balance).toBe(100000) // 100k
  })
})
