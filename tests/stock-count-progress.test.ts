import { describe, expect, it } from 'vitest'
import { buildProgress } from '../lib/stock-count-progress'

const now = new Date('2026-12-17T12:00:00Z')
const p = (id: string, o: Partial<{ stock_qty: number; pick_bin_id: string | null; category_id: string }> = {}) => ({ id, stock_qty: 1000, pick_bin_id: null, category_id: 'cat-1', ...o })

describe('buildProgress', () => {
  const r = buildProgress({
    products: [
      p('a', { pick_bin_id: 'bin-1', stock_qty: 12 }),        // counted recently
      p('b', { pick_bin_id: 'bin-1' }),                       // never counted, fake 1000, best seller
      p('c', { pick_bin_id: 'bin-2', stock_qty: 40 }),        // counted 120 days ago: stale
      p('d'),                                                  // category, never counted, fake 1000
      p('e', { stock_qty: 7 }),                                // category, never counted, real stock
    ],
    lastCounted: new Map([['a', '2026-12-10T10:00:00Z'], ['c', '2026-08-19T10:00:00Z']]),
    stores90: new Map([['b', 9]]),
    bins: new Map([['bin-1', '01-01-1'], ['bin-2', '01-01-2']]),
    categories: new Map([['cat-1', 'Tumblers']]),
    now,
  })

  it('totals: counted, still on placeholder stock (never counted), stale', () => {
    expect(r).toMatchObject({ products: 5, counted: 2, stillFake: 2, stale: 1 })
  })
  it('one row per bin, and per category for products with no bin', () => {
    expect(r.locations.map((l) => [l.label, l.products, l.counted, l.neverCounted, l.stale])).toEqual([
      ['01-01-1', 2, 1, 1, 0], ['01-01-2', 1, 1, 0, 1], ['Tumblers', 2, 0, 2, 0],
    ])
    expect(r.locations[0].lastCounted).toBe('2026-12-10T10:00:00Z')
  })
  it('count next: uncounted or stale first, best sellers weighted up', () => {
    // bin-1: b never counted, 9 stores -> 10; Tumblers: 2 uncounted -> 2; bin-2: stale -> 1.
    expect(r.next.map((l) => [l.label, l.priority])).toEqual([['01-01-1', 10], ['Tumblers', 2], ['01-01-2', 1]])
  })
  it('everything counted recently: nothing to count next', () => {
    const done = buildProgress({ products: [p('a', { pick_bin_id: 'bin-1' })], lastCounted: new Map([['a', '2026-12-16T00:00:00Z']]), stores90: new Map(), bins: new Map([['bin-1', 'X']]), categories: new Map(), now })
    expect(done.next).toEqual([])
    expect(done.stillFake).toBe(0)
  })
})

describe('placeholder stock (same rule as the reorder report)', () => {
  it('1000, 999, 0 and blank all count as placeholders until counted; real stock and counted ones do not', () => {
    const r = buildProgress({
      products: [
        p('a'), p('b', { stock_qty: 999 }), p('c', { stock_qty: 0 }), { ...p('d'), stock_qty: null },
        p('e', { stock_qty: 7 }), p('f', { stock_qty: 0 }),
      ],
      lastCounted: new Map([['f', '2026-12-16T10:00:00Z']]), // counted at a real 0
      stores90: new Map(), bins: new Map(), categories: new Map([['cat-1', 'Tumblers']]), now,
    })
    expect(r.stillFake).toBe(4)
  })
})
