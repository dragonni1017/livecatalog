import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { reorderFor } from '../lib/reorder'
import { reorderNotes, reorderXlsx, type ReorderRow } from '../lib/reorder-load'
import { seasonOf } from '../lib/seasons'

const row = (sku: string, stock: number, counted: boolean): ReorderRow => {
  const input = { stock, counted, sold90: 900, sold365: 3000, casePieces: 120 }
  return {
    ...reorderFor(input), id: `p-${sku}`, sku, name: `Item ${sku}`, category: 'Cups', stock,
    casePieces: 120, sold90: 900, sold365: 3000, counted, arrivedAt: '2026-10-01T00:00:00Z', season: null, notes: sku === 'A' ? ['one order was 80% of 90-day sales'] : [],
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
    expect(sheet('Watch')[0]).toMatchObject({ SKU: 'B', 'Days left': 90 })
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
