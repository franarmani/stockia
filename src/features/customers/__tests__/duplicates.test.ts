import { describe, it, expect } from 'vitest'
import { findDuplicateGroups, suggestKeep } from '../duplicates'

describe('findDuplicateGroups', () => {
  it('agrupa por nombre sin tildes y por documento', () => {
    const list = [
      { id: '1', name: 'Celendano SA', doc_nro: '33' },
      { id: '2', name: 'CELENDANO sa', doc_nro: '' },
      { id: '3', name: 'Otro nombre', doc_nro: '33' },
      { id: '4', name: 'Solo', doc_nro: '0' },
      { id: '5', name: 'Otro', doc_nro: '0' },
    ]
    const g = findDuplicateGroups(list)
    expect(g).toHaveLength(1)
    expect(g[0].map((c) => c.id).sort()).toEqual(['1', '2', '3'])
  })
  it('sugiere el de mayor deuda', () => {
    expect(suggestKeep([{ id: 'a', name: 'x', balance: 0 }, { id: 'b', name: 'x', balance: 50 }]).id).toBe('b')
  })
})
