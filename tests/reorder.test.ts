import { describe, expect, it } from 'vitest'
import { compareReorder, COVER_DAYS, LEAD_DAYS, reorderFor, SAFETY_DAYS, salesRate } from '../lib/reorder'

describe('settings (owner, 2026-12-22)', () => {
  it('60 days lead, 90 days cover, 14 days safety', () => {
    expect([LEAD_DAYS, COVER_DAYS, SAFETY_DAYS]).toEqual([60, 90, 14])
  })
})

describe('salesRate', () => {
  it('last 90 days for a product that sold at least a case in them', () => {
    expect(salesRate(900, 2000, 300)).toBe(10)
  })
  it('a slow seller (under a case in 90 days): the last 12 months', () => {
    expect(salesRate(100, 730, 300)).toBe(2)
  })
  it('nothing sold: 0', () => {
    expect(salesRate(0, 0, 12)).toBe(0)
  })
})

describe('reorderFor', () => {
  const base = { counted: true, sold90: 900, sold365: 3000, casePieces: 120 } // 10 pieces a day
  it('stock lasting 74 days or less: reorder enough for 150 days, in whole cases', () => {
    const r = reorderFor({ ...base, stock: 500 }) // 50 days left
    expect(r).toMatchObject({ status: 'reorder', ratePerDay: 10, daysLeft: 50 })
    // 10 x (60 + 90) - 500 = 1000 pieces -> 9 cases of 120 = 1080
    expect([r.suggestCases, r.suggestPieces]).toEqual([9, 1080])
  })
  it('exactly 74 days: reorder; 75 to 104: watch; more: fine', () => {
    expect(reorderFor({ ...base, stock: 740 }).status).toBe('reorder')
    expect(reorderFor({ ...base, stock: 750 }).status).toBe('watch')
    expect(reorderFor({ ...base, stock: 1040 }).status).toBe('watch')
    expect(reorderFor({ ...base, stock: 1050 }).status).toBe('ok')
  })
  it('never counted and on a placeholder (1000, 999, 0, or blank): count first, no suggestion', () => {
    for (const stock of [1000, 999, 0, null]) expect(reorderFor({ ...base, counted: false, stock })).toMatchObject({ status: 'count_first', suggestCases: null, daysLeft: null })
    // Counted at exactly 1000 is real stock (100 days at 10 a day: watch).
    expect(reorderFor({ ...base, counted: true, stock: 1000 }).status).toBe('watch')
    // Never counted but real stock from receiving (not 1000): used as is.
    expect(reorderFor({ ...base, counted: false, stock: 300 }).status).toBe('reorder')
  })
  it('no sales in 12 months: not this report, counted or not (never "count first")', () => {
    expect(reorderFor({ ...base, sold90: 0, sold365: 0, stock: 5 }).status).toBe('no_sales')
    for (const stock of [1000, 999, 0, null]) expect(reorderFor({ ...base, counted: false, sold90: 0, sold365: 0, stock }).status).toBe('no_sales')
  })
  it('never counted and below 0 (Erply sold more than it had): stock unknown, count first', () => {
    expect(reorderFor({ ...base, counted: false, stock: -12 })).toMatchObject({ status: 'count_first', suggestCases: null })
    // Counted, then sold below 0: real, reorder now.
    expect(reorderFor({ ...base, counted: true, stock: -12 }).status).toBe('reorder')
  })
  it('out of stock or negative stock: reorder now, the full 150 days', () => {
    const r = reorderFor({ ...base, counted: true, stock: -20 })
    expect(r).toMatchObject({ status: 'reorder', daysLeft: 0, suggestPieces: 1560, suggestCases: 13 })
  })
  it('no case size: suggestion in pieces', () => {
    expect(reorderFor({ ...base, casePieces: null, stock: 500 })).toMatchObject({ suggestCases: null, suggestPieces: 1000 })
  })
})

describe('compareReorder', () => {
  it('reorder (soonest first), watch, count first, fine', () => {
    const rows = [
      reorderFor({ counted: true, sold90: 900, sold365: 3000, casePieces: 120, stock: 2000 }),  // ok
      reorderFor({ counted: false, sold90: 900, sold365: 3000, casePieces: 120, stock: 1000 }), // count first
      reorderFor({ counted: true, sold90: 900, sold365: 3000, casePieces: 120, stock: 600 }),   // reorder, 60 days
      reorderFor({ counted: true, sold90: 900, sold365: 3000, casePieces: 120, stock: 100 }),   // reorder, 10 days
      reorderFor({ counted: true, sold90: 900, sold365: 3000, casePieces: 120, stock: 900 }),   // watch
    ]
    expect([...rows].sort(compareReorder).map((r) => `${r.status}:${r.daysLeft ?? '-'}`)).toEqual(['reorder:10', 'reorder:60', 'watch:90', 'count_first:-', 'ok:200'])
  })
})

describe('stock on order (sent purchase orders)', () => {
  const base = { counted: true, sold90: 900, sold365: 3000, casePieces: 120 } // 10 pieces a day
  it('counts toward days left: an ordered product stops showing as reorder', () => {
    expect(reorderFor({ ...base, stock: 500 }).status).toBe('reorder')
    expect(reorderFor({ ...base, stock: 500, onOrder: 600 })).toMatchObject({ status: 'ok', daysLeft: 110 })
    expect(reorderFor({ ...base, stock: 500, onOrder: 300 })).toMatchObject({ status: 'watch', daysLeft: 80 })
  })
  it('comes off the suggestion', () => {
    // 1500 - (200 + 300) = 1000 -> 9 cases
    expect(reorderFor({ ...base, stock: 200, onOrder: 300 })).toMatchObject({ status: 'reorder', daysLeft: 50, suggestCases: 9, suggestPieces: 1080 })
  })
  it('count first stays count first (stock unknown)', () => {
    expect(reorderFor({ ...base, counted: false, stock: 1000, onOrder: 5000 }).status).toBe('count_first')
  })
})
