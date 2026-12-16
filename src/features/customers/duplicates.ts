import { normalizeSearchText } from './accountLedger'

export interface DupCustomer {
  id: string
  name: string
  doc_nro?: string | null
  balance?: number | null
  created_at?: string
}

const isRealDoc = (d?: string | null) => !!d && !/^0*$/.test(d.trim())

/** Agrupa clientes con el mismo nombre (sin tildes/mayúsculas) o el mismo documento. */
export function findDuplicateGroups<T extends DupCustomer>(customers: T[]): T[][] {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let r = x
    while (parent.get(r) !== r) r = parent.get(r)!
    parent.set(x, r)
    return r
  }
  const union = (a: string, b: string) => parent.set(find(a), find(b))
  customers.forEach((c) => parent.set(c.id, c.id))

  const firstBy = new Map<string, string>()
  for (const c of customers) {
    const keys = [`n:${normalizeSearchText(c.name)}`]
    if (isRealDoc(c.doc_nro)) keys.push(`d:${c.doc_nro!.trim()}`)
    for (const k of keys) {
      const seen = firstBy.get(k)
      if (seen) union(seen, c.id)
      else firstBy.set(k, c.id)
    }
  }
  const groups = new Map<string, T[]>()
  for (const c of customers) {
    const root = find(c.id)
    groups.set(root, [...(groups.get(root) ?? []), c])
  }
  return [...groups.values()].filter((g) => g.length > 1)
}

/** Cliente sugerido para conservar: el que tiene más deuda, y a igualdad el más antiguo. */
export function suggestKeep<T extends DupCustomer>(group: T[]): T {
  return [...group].sort(
    (a, b) => (Number(b.balance) || 0) - (Number(a.balance) || 0) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))
  )[0]
}
