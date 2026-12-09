import { describe, expect, it } from 'vitest'
import { DEFAULT_FILTERS, filterQuery, parseFilters, slowCsv, slowMovers, type ProductIn, type StatIn } from '../lib/slow-movers'

// Slow-moving stock report (/admin/slow-movers, lib/slow-movers.ts).

const now = new Date('2026-12-09T12:00:00Z')
const old = '2025-06-01T00:00:00Z'
const P = (id: string, stock: number, price: number, extra: Partial<ProductIn> = {}): ProductIn => ({
  id, sku: id.toUpperCase(), name: `Item ${id}`, stock_qty: stock, price_cents: price, is_active: true, manually_hidden: false, created_at: old, category_name: 'Toys', ...extra,
})
const S = (id: string, invoices: number, last: string | null = '2026-03-01'): StatIn => ({ product_id: id, invoices_365d: invoices, last_sold: last })

const products = [
  P('a', 10, 500),                               // no sales, $50
  P('b', 100, 300),                              // 2 invoices, $300
  P('c', 5, 100),                                // 3 invoices: sells, left out
  P('d', 0, 900),                                // no stock: left out
  P('e', 1000, 200),                             // placeholder stock
  P('f', 20, 100, { created_at: '2026-11-20T00:00:00Z' }), // new: left out
  P('g', 4, 250, { manually_hidden: true, category_name: 'Candles' }), // hidden, no sales, $10
  P('h', 7, 0, { is_active: false, category_name: null }),             // inactive, no price
]
const stats = [S('b', 2), S('c', 3), S('e', 0, null)]

describe('slowMovers', () => {
  it('stock on hand with 0–2 invoices, not new, biggest value first; placeholder stock left out by default', () => {
    const r = slowMovers(products, stats, DEFAULT_FILTERS, now)
    expect(r.rows.map((x) => [x.id, x.valueCents, x.invoices])).toEqual([['b', 30000, 2], ['a', 5000, 0], ['g', 1000, 0], ['h', 0, 0]])
    expect(r.totals).toEqual({ none: 3, slow: 1, valueCents: 36000, placeholderHidden: 1 })
    expect(r.rows.find((x) => x.id === 'a')).toMatchObject({ lastSold: null, visibility: 'visible', department: expect.any(String) })
    expect(r.rows.find((x) => x.id === 'h')).toMatchObject({ visibility: 'inactive', department: 'No category' })
  })

  it('placeholder stock can be included, and is marked', () => {
    const r = slowMovers(products, stats, { ...DEFAULT_FILTERS, placeholder: true }, now)
    expect(r.rows[0]).toMatchObject({ id: 'e', placeholder: true, valueCents: 200000 })
    expect(r.totals.placeholderHidden).toBe(0)
  })

  it('filters: no sales / slow, visible / hidden, department', () => {
    const ids = (f: Partial<typeof DEFAULT_FILTERS>) => slowMovers(products, stats, { ...DEFAULT_FILTERS, ...f }, now).rows.map((x) => x.id)
    expect(ids({ sales: 'none' })).toEqual(['a', 'g', 'h'])
    expect(ids({ sales: 'slow' })).toEqual(['b'])
    expect(ids({ visibility: 'visible' })).toEqual(['b', 'a'])
    expect(ids({ visibility: 'hidden' })).toEqual(['g', 'h'])
    const dept = slowMovers(products, stats, DEFAULT_FILTERS, now).rows.find((x) => x.id === 'g')!.department
    expect(ids({ department: dept })).toEqual(['g'])
  })
})

describe('filters in the URL', () => {
  it('parses known values, ignores the rest, and builds the same query back', () => {
    const f = parseFilters({ sales: 'none', show: 'hidden', dept: 'Toys', placeholder: '1' })
    expect(f).toEqual({ sales: 'none', visibility: 'hidden', department: 'Toys', placeholder: true })
    expect(filterQuery(f)).toBe('?sales=none&show=hidden&dept=Toys&placeholder=1')
    expect(parseFilters({ sales: 'bogus', show: ['visible', 'x'] })).toEqual({ ...DEFAULT_FILTERS, visibility: 'visible' })
    expect(filterQuery(DEFAULT_FILTERS)).toBe('')
  })
})

describe('slowCsv', () => {
  it('a header, dollars, and quoted awkward names', () => {
    const r = slowMovers([P('a', 3, 1250, { name: 'Bow, "red"' })], [], DEFAULT_FILTERS, now)
    const csv = slowCsv(r.rows)
    expect(csv.split('\r\n')[0]).toBe('sku,name,department,stock,list_price,stock_value,invoices_12_months,last_sold,on_storefront,placeholder_stock')
    expect(csv).toContain('A,"Bow, ""red""",')
    expect(csv).toContain(',3,12.50,37.50,0,,visible,\r\n')
  })
})
