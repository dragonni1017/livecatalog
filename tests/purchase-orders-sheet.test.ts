import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { orderFor } from '../lib/reorder'
import { orderSheetXlsx, type PoLine, type PoOrder } from '../lib/purchase-orders-db'

const order: PoOrder = {
  id: 'o1', ref: 'PO-2026-001', supplier: 'Factory', status: 'draft', sent_at: null, expected_at: '2027-03-01',
  notes: 'Mark cartons with SKU', created_by: 'a@b.c', created_at: '2026-12-22T18:00:00Z', updated_at: '2026-12-22T18:00:00Z',
}
const line = (over: Partial<PoLine>): PoLine => ({
  id: 'l', product_id: 'p', sku: 'ABC', name: 'Thing', case_pieces: 120, unit_price_cents: 4550, cases: 9, pieces: 1080,
  received_pieces: 0, closed_short_at: null, remaining: 1080, image_url: 'https://img.example/abc.jpg',
  case_length_in: 20, case_width_in: 15, case_height_in: 10, case_weight_lb: 22.5, ...over,
})

describe('orderSheetXlsx', () => {
  const wb = XLSX.read(orderSheetXlsx(order, [
    line({}),
    line({ id: 'l2', sku: 'NOCASE', case_pieces: null, cases: null, pieces: 50, unit_price_cents: null, image_url: null, case_length_in: null }),
    line({ id: 'l3', sku: 'ZERO', pieces: 0, cases: 0 }),
  ]))
  const ws = wb.Sheets['PO-2026-001']
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false })

  it('header block: order number, supplier, date, wanted by, notes', () => {
    expect(rows.slice(0, 5)).toEqual([['Purchase order', 'PO-2026-001'], ['Supplier', 'Factory'], ['Date', '2026-12-22'], ['Wanted by', '2027-03-01'], ['Notes', 'Mark cartons with SKU']])
  })
  it('one row per product with a quantity; price in dollars, carton size, photo link; total', () => {
    const header = rows[5] as string[]
    expect(header).toEqual(['SKU', 'Name', 'Cases', 'Pieces', 'Pieces per case', 'Price (USD)', 'Price per', 'Carton L x W x H (in)', 'Carton weight (lb)', 'Photo'])
    expect(rows[6]).toEqual(['ABC', 'Thing', 9, 1080, 120, 45.5, 'case', '20 x 15 x 10', 22.5, 'Photo'])
    expect((rows[7] as unknown[]).slice(0, 4)).toEqual(['NOCASE', 'Thing', '', 50])
    expect(rows.some((r) => (r as unknown[])[0] === 'ZERO')).toBe(false)
    expect(rows[rows.length - 1]).toEqual(['', 'Total', 9, 1130])
    expect((ws['J8'] as { l?: { Target: string } } | undefined)?.l?.Target).toBe('https://img.example/abc.jpg')
  })
})

describe('orderFor (draft prefill, also for "watch" rows)', () => {
  it('150 days of sales minus stock, whole cases', () => {
    expect(orderFor(10, 900, 120)).toEqual({ suggestCases: 5, suggestPieces: 600 })
    expect(orderFor(10, 900, null)).toEqual({ suggestCases: null, suggestPieces: 600 })
    expect(orderFor(10, 2000, 120)).toEqual({ suggestCases: 0, suggestPieces: 0 })
  })
})
