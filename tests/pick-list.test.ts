import { describe, expect, it } from 'vitest'
import { buildPickList, pickQtyText } from '../lib/pick-list'

// The warehouse pick list (lib/pick-list.ts): walking order by bin,
// quantities in cases / packs / pieces.

describe('pickQtyText', () => {
  it('cases, packs and pieces from the pack spec', () => {
    expect(pickQtyText('Bow - 12/pk 10bx/cs cs.120', 280)).toBe('2 cases + 3 packs + 4 pcs')
    expect(pickQtyText('Bow - 12/pk 10bx/cs cs.120', 120)).toBe('1 case')
    expect(pickQtyText('Bow - 12/pk 10bx/cs cs.120', 12)).toBe('1 pack')
    expect(pickQtyText('Basket - 1/pk 12bx/cs', 14)).toBe('1 case + 2 pcs')
    expect(pickQtyText('Loose ribbon', 5)).toBe('5 pcs')
    expect(pickQtyText('Loose ribbon', 1)).toBe('1 pc')
  })
})

describe('buildPickList', () => {
  const items = [
    { sku: 'C3', name: 'Tag', qty: 5, product_id: 'p3' },
    { sku: 'A1', name: 'Bow - 1/pk 12bx/cs', qty: 14, product_id: 'p1', backorder_qty: 2 },
    { sku: 'Z9', name: 'No bin item', qty: 1, product_id: 'p9' },
    { sku: 'B2', name: 'Box', qty: 3, product_id: 'p2' },
    { sku: 'D4', name: 'Deleted product', qty: 2, product_id: null },
  ]
  const bins = new Map([
    ['p1', '1314-08-1'],
    ['p2', '0708-09-1'],
    ['p3', '0708-09-1'],
  ])

  it('sorted aisle -> rack -> level, then SKU; no-bin lines last', () => {
    const { lines, noBin, pieces } = buildPickList(items, bins)
    expect(lines.map((l) => `${l.bin ?? '-'} ${l.sku}`)).toEqual(['0708-09-1 B2', '0708-09-1 C3', '1314-08-1 A1', '- D4', '- Z9'])
    expect(noBin).toBe(2)
    expect(pieces).toBe(25)
  })

  it('carries the quantity text and what was short', () => {
    const a1 = buildPickList(items, bins).lines.find((l) => l.sku === 'A1')!
    expect(a1).toMatchObject({ qtyText: '1 case + 2 pcs', short: 2 })
  })

  it('before any bins are loaded: everything listed by SKU', () => {
    const { lines, noBin } = buildPickList(items, new Map())
    expect(lines.map((l) => l.sku)).toEqual(['A1', 'B2', 'C3', 'D4', 'Z9'])
    expect(noBin).toBe(5)
  })
})
