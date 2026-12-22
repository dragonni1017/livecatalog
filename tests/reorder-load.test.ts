import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { reorderFor } from '../lib/reorder'
import { onOrderNote, reorderNotes, reorderXlsx, sumSales, type ReorderRow } from '../lib/reorder-load'
import { seasonOf } from '../lib/seasons'

const row = (sku: string, stock: number, counted: boolean): ReorderRow => {
  const input = { stock, counted, sold90: 900, sold365: 3000, casePieces: 120 }
  return {
    ...reorderFor(input), id: `p-${sku}`, sku, name: `Item ${sku}`, category: 'Cups', stock,
    casePieces: 120, sold90: 900, sold365: 3000, counted, arrivedAt: '2026-10-01T00:00:00Z', season: null, onOrder: sku === 'B' ? 240 : 0, onOrderDue: sku === 'B' ? '2027-02-01' : null, daysOnSale: null, notes: sku === 'A' ? ['one order was 80% of 90-day sales'] : [],
  }
}

describe('reorderXlsx', () => {
  const wb = XLSX.read(reorderXlsx([row('A', 500, true), row('B', 900, true), row('C', 1000, false)]))
  const sheet = (name: string) => XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[name])

  it('one sheet per group, plus how it works', () => {
    expect(wb.SheetNames).toEqual(['Reorder now', 'Watch', 'Count first', 'How it works'])
  })
  it('reorder sheet carries the suggestion in cases and pieces', () => {
    expect(sheet('Reorder now')).toEqual([expect.objectContaining({ SKU: 'A', 'Order cases': 9, 'Order pieces': 1080, Stock: 500, 'Days left': 50, 'Per day': 10, 'Last received': '2026-10-01', Notes: 'one order was 80% of 90-day sales' })])
  })
  it('watch and count first have no suggestion columns', () => {
    expect(sheet('Watch')[0]).toMatchObject({ SKU: 'B', 'Days left': 90, 'On order': 240, 'On order due': '2027-02-01' })
    expect(sheet('Reorder now')[0]).toMatchObject({ 'On order': '', 'On order due': '' })
    expect(sheet('Count first')[0]).toMatchObject({ SKU: 'C', 'Days left': '' })
    expect(Object.keys(sheet('Watch')[0])).not.toContain('Order cases')
  })
  it('an empty group still gets its sheet', () => {
    const empty = XLSX.read(reorderXlsx([]))
    expect(XLSX.utils.sheet_to_json(empty.Sheets['Reorder now'])).toEqual([{ SKU: 'Nothing here.' }])
  })
})

describe('reorderNotes', () => {
  it('one order over half the 90 days: says so', () => {
    expect(reorderNotes(null, 1000, 800)).toEqual(['one order was 80% of 90-day sales'])
    expect(reorderNotes(null, 1000, 500)).toEqual([])
  })
  it('a holiday closer than the lead time, and one inside the 90 days', () => {
    const dec22 = new Date('2026-12-22T12:00:00Z')
    expect(reorderNotes(seasonOf('Christmas Bun Squishy', dec22), 100, 10)).toEqual(['Christmas in 3 days: an order now arrives after it'])
    expect(reorderNotes(seasonOf('Halloween Dumple Squish', dec22), 100, 10)).toEqual(['90-day sales include Halloween'])
    expect(reorderNotes(seasonOf('Halloween Dumple Squish', new Date('2026-06-01T12:00:00Z')), 100, 10)).toEqual([])
  })
})

describe('onOrderNote', () => {
  const now = new Date('2026-12-22T12:00:00Z')
  it('warns when the shelf runs out before the order is due', () => {
    // 100 pieces at 10 a day = 10 days; due in 40.5 days (noon to midnight)
    expect(onOrderNote(100, 10, 600, '2027-02-01', now)).toBe('runs out about 31 days before the order is due')
  })
  it('quiet when stock lasts until it arrives, with nothing on order, no due date or no known stock', () => {
    expect(onOrderNote(1000, 10, 600, '2027-02-01', now)).toBeNull()
    expect(onOrderNote(100, 10, 0, '2027-02-01', now)).toBeNull()
    expect(onOrderNote(100, 10, 600, null, now)).toBeNull()
    expect(onOrderNote(null, 10, 600, '2027-02-01', now)).toBeNull()
  })
})

describe('sumSales (what the reorder report caches)', () => {
  it('pieces per SKU over 12 months and 90 days, biggest 90-day line, latest date; skips blanks and returns', () => {
    const s = sumSales([
      { sku: 'abc', qty: 10, txn_date: '2026-12-01' },
      { sku: 'ABC ', qty: '30', txn_date: '2026-11-01' },
      { sku: 'ABC', qty: 500, txn_date: '2026-03-01' },
      { sku: 'ABC', qty: -5, txn_date: '2026-12-10' },
      { sku: null, qty: 9, txn_date: '2026-12-20' },
    ], '2026-09-23')
    expect(s).toEqual({ rows: [['ABC', 40, 540, 30, '2026-03-01']], salesThrough: '2026-12-01' })
  })
})
