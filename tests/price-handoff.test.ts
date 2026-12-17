import { describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'

vi.mock('@/lib/supabase', () => ({ getAdminClient: () => ({}) }))
const { priceHandoffRows, priceHandoffXlsx } = await import('../lib/price-handoff')

const qb = new Map([
  ['T1', [{ sku: 'T1', full_name: 'Tumblers:T1', sales_desc: 'Glitter tumbler', item_type: 'Inventory', sales_price: 0, is_active: true }]],
  ['P2', [{ sku: 'p2', full_name: 'Plush:p2', sales_desc: null, item_type: 'Inventory', sales_price: 3.5, is_active: true }]],
])

describe('priceHandoffRows', () => {
  const rows = priceHandoffRows([
    { sku: 'Z9', name: 'No photo', category: 'Bags', hasPhoto: false, casePieces: null, barcode: null },
    { sku: 't1', name: 'Tumbler', category: 'Tumblers', hasPhoto: true, casePieces: 24, barcode: '737879071908' },
    { sku: 'P2', name: 'Bear', category: 'Plush', hasPhoto: true, casePieces: 12, barcode: null },
  ], qb as never)

  it('photo first (they show once priced), then category, then SKU', () => {
    expect(rows.map((r) => r.SKU)).toEqual(['P2', 't1', 'Z9'])
    expect(rows[2]['Has photo']).toBe('No')
  })
  it('QuickBooks item, description and price, matched case-insensitively; a blank column to fill in', () => {
    expect(rows[1]).toMatchObject({ 'QuickBooks item': 'Tumblers:T1', 'QuickBooks description': 'Glitter tumbler', 'QuickBooks price now': 0, 'Pieces per case': 24, Barcode: '737879071908', 'Case price per piece (fill in)': '' })
    expect(rows[0]['QuickBooks price now']).toBe(3.5)
    expect(rows[2]['QuickBooks item']).toBe('not in QuickBooks')
  })
})

describe('priceHandoffXlsx', () => {
  it('a real two-tab spreadsheet, rows intact', () => {
    const buf = priceHandoffXlsx(priceHandoffRows([{ sku: 'T1', name: 'Tumbler', category: 'Tumblers', hasPhoto: true, casePieces: 24, barcode: null }], qb as never))
    const wb = XLSX.read(buf, { type: 'buffer' })
    expect(wb.SheetNames).toEqual(['Needs price', 'How to use'])
    const back = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Needs price'])
    expect(back[0]).toMatchObject({ SKU: 'T1', 'QuickBooks item': 'Tumblers:T1', 'Pieces per case': 24 })
  })
  it('an empty list still opens', () => {
    const wb = XLSX.read(priceHandoffXlsx([]), { type: 'buffer' })
    expect(XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Needs price'])[0].SKU).toBe('Nothing waiting for a price.')
  })
})
