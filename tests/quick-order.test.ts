import { describe, expect, it } from 'vitest'
import { parseQuickOrderCsv, parseQuickOrderText, readQtyUnit, resolveQuickOrderLine } from '@/lib/quick-order'

describe('readQtyUnit', () => {
  it('reads every spelling of the three units, glued or spaced', () => {
    for (const [q, u, unit, qty] of [
      ['2cs', undefined, 'case', 2], ['2', 'cs', 'case', 2], ['2', 'case', 'case', 2], ['2', 'CASES', 'case', 2], ['2ctn', undefined, 'case', 2],
      ['3pk', undefined, 'pack', 3], ['3', 'pks', 'pack', 3], ['3', 'pack', 'pack', 3], ['3', 'Packs', 'pack', 3], ['3box', undefined, 'pack', 3], ['3', 'bx', 'pack', 3],
      ['5pc', undefined, 'pc', 5], ['5', 'pcs', 'pc', 5], ['5', 'pieces', 'pc', 5], ['5', 'ea', 'pc', 5],
    ] as const) {
      expect(readQtyUnit(q, u)).toEqual({ qty, unit })
    }
  })
  it('defaults to pieces, and to 1 when there is no quantity', () => {
    expect(readQtyUnit('24')).toEqual({ qty: 24, unit: 'pc' })
    expect(readQtyUnit(undefined)).toEqual({ qty: 1, unit: 'pc' })
    expect(readQtyUnit('0')).toEqual({ qty: 1, unit: 'pc' })
  })
  it('reports an unknown unit instead of guessing', () => {
    expect(readQtyUnit('2', 'dozen')?.error).toMatch(/isn't a unit/)
    expect(readQtyUnit('abc')).toBeNull()
  })
})

describe('parseQuickOrderText', () => {
  it('splits on spaces, commas and tabs like before, plus a unit', () => {
    expect(parseQuickOrderText('ABC-123\nDEF-456 24\nGHI-789, 2cs\nJKL-1\t3 packs\n\n  MNO-2 5 pcs  ')).toEqual([
      { sku: 'ABC-123', qty: 1, unit: 'pc' },
      { sku: 'DEF-456', qty: 24, unit: 'pc' },
      { sku: 'GHI-789', qty: 2, unit: 'case' },
      { sku: 'JKL-1', qty: 3, unit: 'pack' },
      { sku: 'MNO-2', qty: 5, unit: 'pc' },
    ])
  })
  it('keeps a line with a bad unit so it can be reported', () => {
    const [l] = parseQuickOrderText('ABC-123 2 dozen')
    expect(l.sku).toBe('ABC-123')
    expect(l.error).toMatch(/dozen/)
  })
})

describe('parseQuickOrderCsv', () => {
  it('reads SKU, Qty[, Unit], skips the header, upper-cases SKUs', () => {
    expect(parseQuickOrderCsv('SKU,Qty,Unit\nabc-1,2,cs\n"DEF-2","3pk"\nGHI-3,10\nJKL-4\t4\tpack\nMNO-5;6;')).toEqual([
      { sku: 'ABC-1', qty: 2, unit: 'case' },
      { sku: 'DEF-2', qty: 3, unit: 'pack' },
      { sku: 'GHI-3', qty: 10, unit: 'pc' },
      { sku: 'JKL-4', qty: 4, unit: 'pack' },
      { sku: 'MNO-5', qty: 6, unit: 'pc' },
    ])
  })
  it('skips rows without a usable quantity, as before', () => {
    expect(parseQuickOrderCsv('ABC-1,lots')).toEqual([])
  })
})

describe('resolveQuickOrderLine', () => {
  const name = 'Glitter Bottle - 12/pk 10bx/cs cs.120'
  it('turns packs and cases into pieces with the unit recorded', () => {
    expect(resolveQuickOrderLine('A1', name, 2, 'case')).toEqual({ pieces: 240, unit: 'case', unitSize: 120, label: '2 cases (240 pcs)' })
    expect(resolveQuickOrderLine('A1', name, 3, 'pack')).toEqual({ pieces: 36, unit: 'pack', unitSize: 12, label: '3 packs (36 pcs)' })
    expect(resolveQuickOrderLine('A1', name, 5, 'pc')).toMatchObject({ pieces: 5, unit: 'pc', unitSize: 1 })
  })
  it('refuses a unit the product is not sold by, never guessing a size', () => {
    expect(resolveQuickOrderLine('A2', 'Dragon Toy', 2, 'case')).toEqual({ error: 'A2 is sold by the piece only' })
    // Sold singly, by the case: no pack.
    expect(resolveQuickOrderLine('A3', 'Crown - 1/pk 240bx/cs cs.240', 1, 'pack')).toEqual({ error: "A3 isn't sold by the pack: order by the piece or case" })
    // Ambiguous name (cs.N is the box count): piece only, like the Add button.
    expect(resolveQuickOrderLine('A4', 'Paper - 20/pk 50bx/cs cs.50', 1, 'case')).toEqual({ error: 'A4 is sold by the piece only' })
  })
})
