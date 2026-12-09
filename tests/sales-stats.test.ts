import { describe, expect, it } from 'vitest'
import { buildSalesStats, median, rebuildSalesStats, salesStatsStale, bestSellerIds, pairedIds, MAX_PRODUCTS_PER_INVOICE, PAIRS_PER_PRODUCT, type LineRow, type ProductRow } from '../lib/sales-stats'

// Sales summaries from QuickBooks invoice lines (migration 0115).

const now = new Date('2026-12-09T12:00:00Z')
const day = (n: number) => new Date(now.getTime() - n * 864e5).toISOString().slice(0, 10)
const L = (cust: string, txn: string, daysAgo: number, sku: string | null): LineRow => ({ customer_list_id: cust, txn_id: txn, txn_date: day(daysAgo), sku })
const P = (id: string, sku: string | null, extra: Partial<ProductRow> = {}): ProductRow => ({ id, sku, is_active: true, manually_hidden: false, ...extra })

describe('buildSalesStats', () => {
  it('per product: stores in 90 days and 12 months, invoices, last sold; SKUs matched case-insensitively', () => {
    const { stats, matchedLines } = buildSalesStats(
      [L('c1', 't1', 10, 'a1'), L('c1', 't2', 200, 'A1'), L('c2', 't3', 100, 'A1'), L('c3', 't4', 5, 'B2'), L('c3', 't4', 5, 'ZZZ'), L('c4', 't5', 5, null)],
      [P('p1', 'A1'), P('p2', 'b2')],
      now,
    )
    expect(matchedLines).toBe(4)
    expect(stats.sort((x, y) => x.product_id.localeCompare(y.product_id))).toEqual([
      { product_id: 'p1', sku: 'A1', stores_90d: 1, stores_365d: 2, invoices_365d: 3, last_sold: day(10) },
      { product_id: 'p2', sku: 'b2', stores_90d: 1, stores_365d: 1, invoices_365d: 1, last_sold: day(5) },
    ])
  })

  it('a SKU shared by a hidden duplicate goes to the storefront product', () => {
    const { stats } = buildSalesStats([L('c1', 't1', 1, 'X1')], [P('hidden', 'X1', { manually_hidden: true }), P('shown', 'x1')], now)
    expect(stats.map((s) => s.product_id)).toEqual(['shown'])
  })

  it('pairs: on 3+ invoices together, both directions, top 8, most first', () => {
    const lines: LineRow[] = []
    for (let i = 0; i < 3; i++) lines.push(L('c', `t${i}`, 5, 'A'), L('c', `t${i}`, 5, 'B'))
    lines.push(L('c', 't0', 5, 'C'), L('c', 't1', 5, 'C')) // A+C twice: under 3
    lines.push(L('c', 't3', 5, 'A'), L('c', 't3', 5, 'B')) // A+B a 4th time
    const { pairs } = buildSalesStats(lines, [P('a', 'A'), P('b', 'B'), P('c', 'C')], now)
    expect(pairs).toEqual(expect.arrayContaining([{ product_id: 'a', other_product_id: 'b', together: 4 }, { product_id: 'b', other_product_id: 'a', together: 4 }]))
    expect(pairs.some((p) => p.product_id === 'c' || p.other_product_id === 'c')).toBe(false)
  })

  it('pairs keep only the top 8 per product, and big stock-up invoices are skipped', () => {
    const products = Array.from({ length: 12 }, (_, i) => P(`p${i}`, `S${i}`))
    const lines: LineRow[] = []
    for (let t = 0; t < 3; t++) for (let i = 0; i < 12; i++) lines.push(L('c', `t${t}`, 5, `S${i}`))
    const { pairs } = buildSalesStats(lines, products, now)
    expect(pairs.filter((p) => p.product_id === 'p0')).toHaveLength(PAIRS_PER_PRODUCT)
    const big = Array.from({ length: MAX_PRODUCTS_PER_INVOICE + 1 }, (_, i) => P(`q${i}`, `Q${i}`))
    const bigLines = [0, 1, 2].flatMap((t) => big.map((p) => L('c', `b${t}`, 5, p.sku)))
    expect(buildSalesStats(bigLines, big, now).pairs).toEqual([])
  })

  it('reorder rhythm: 3+ purchase dates, median gap, last date; same-day invoices count once', () => {
    const { cadence } = buildSalesStats(
      [L('c1', 't1', 90, 'A'), L('c1', 't2', 60, 'A'), L('c1', 't3', 40, 'A'), L('c1', 't4', 40, 'A'), L('c1', 't5', 10, 'A'), L('c2', 'u1', 30, 'A'), L('c2', 'u2', 20, 'A')],
      [P('a', 'A')],
      now,
    )
    expect(cadence).toEqual([{ customer_list_id: 'c1', product_id: 'a', purchases: 4, median_gap_days: 30, last_date: day(10) }])
  })

  it('median', () => {
    expect([median([5]), median([30, 20, 10]), median([10, 30]), median([10, 11])]).toEqual([5, 20, 20, 11])
  })
})

// A tiny in-memory database for the writer and readers.
type Row = Record<string, unknown>
function fakeDb(tables: Record<string, Row[]>, missing: string[] = []) {
  const from = (table: string) => {
    let op = 'select'
    let payload: Row[] = []
    const filters: ((r: Row) => boolean)[] = []
    const order: [string, boolean][] = []
    let lim = Infinity
    let range: [number, number] | null = null
    const rows = () => (tables[table] ??= [])
    const run = () => {
      if (missing.includes(table)) return { data: null, error: { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` } }
      if (op === 'upsert') {
        const key = table === 'product_sales_stats' ? ['product_id'] : table === 'product_pairs' ? ['product_id', 'other_product_id'] : ['customer_list_id', 'product_id']
        for (const r of payload) {
          const i = rows().findIndex((x) => key.every((k) => x[k] === r[k]))
          if (i >= 0) rows()[i] = { ...rows()[i], ...r }
          else rows().push({ ...r })
        }
        return { data: null, error: null }
      }
      let hit = rows().filter((r) => filters.every((f) => f(r)))
      if (op === 'delete') { tables[table] = rows().filter((r) => !hit.includes(r)); return { data: null, error: null } }
      for (const [k, asc] of [...order].reverse()) hit = [...hit].sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : String(a[k]) > String(b[k]) ? 1 : 0) * (asc ? 1 : -1))
      if (range) hit = hit.slice(range[0], range[1] + 1)
      return { data: hit.slice(0, lim), error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      gt: (k: string, v: number) => { filters.push((r) => Number(r[k]) > v); return b },
      lt: (k: string, v: string) => { filters.push((r) => String(r[k]) < v); return b },
      order: (k: string, o?: { ascending?: boolean }) => { order.push([k, o?.ascending !== false]); return b },
      limit: (n: number) => { lim = n; return b },
      range: (a: number, z: number) => { range = [a, z]; return b },
      upsert: (p: Row[]) => { op = 'upsert'; payload = p; return b },
      delete: () => { op = 'delete'; return b },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { from } as any
}

describe('rebuild and readers', () => {
  const lines = () => [
    { customer_list_id: 'c1', txn_id: 't1', line_no: 1, txn_date: day(5), sku: 'A', pulled_at: '2026-12-09T10:00:00Z' },
    { customer_list_id: 'c2', txn_id: 't2', line_no: 1, txn_date: day(6), sku: 'A', pulled_at: '2026-12-09T10:00:00Z' },
    { customer_list_id: 'c1', txn_id: 't3', line_no: 1, txn_date: day(7), sku: 'B', pulled_at: '2026-12-09T10:00:00Z' },
  ]

  it('writes the summaries, then drops rows the new build did not produce', async () => {
    const tables: Record<string, Row[]> = {
      qb_invoice_lines: lines(),
      products: [P('a', 'A'), P('b', 'B')] as unknown as Row[],
      product_sales_stats: [{ product_id: 'gone', sku: 'G', stores_90d: 9, stores_365d: 9, invoices_365d: 9, last_sold: day(300), built_at: '2026-01-01T00:00:00Z' }],
    }
    const db = fakeDb(tables)
    const r = await rebuildSalesStats(db, now)
    expect(r).toMatchObject({ ok: true, lines: 3, matchedLines: 3, products: 2 })
    expect(tables.product_sales_stats.map((s) => s.product_id).sort()).toEqual(['a', 'b'])
    expect(await bestSellerIds(db)).toEqual(['a', 'b']) // a: 2 stores, b: 1
    expect(await pairedIds(db, 'a')).toEqual([])
  })

  it('stale only when lines are newer than the last build', async () => {
    const tables: Record<string, Row[]> = { qb_invoice_lines: lines(), product_sales_stats: [] }
    expect(await salesStatsStale(fakeDb(tables))).toBe(true)
    tables.product_sales_stats = [{ product_id: 'a', built_at: '2026-12-09T11:00:00Z' }]
    expect(await salesStatsStale(fakeDb(tables))).toBe(false)
    tables.qb_invoice_lines = []
    expect(await salesStatsStale(fakeDb(tables))).toBe(false)
  })

  it('no lines, or no tables yet: a clear message, readers return nothing, never throws', async () => {
    expect(await rebuildSalesStats(fakeDb({ qb_invoice_lines: [], products: [] }), now)).toMatchObject({ ok: false, message: 'No invoice lines yet: run Pull invoice history first.' })
    expect(await rebuildSalesStats(fakeDb({}, ['qb_invoice_lines']), now)).toMatchObject({ ok: false, message: 'Invoice lines not set up (migration 0111).' })
    expect(await rebuildSalesStats(fakeDb({ qb_invoice_lines: lines(), products: [P('a', 'A')] as unknown as Row[] }, ['product_sales_stats']), now)).toMatchObject({ ok: false, message: 'Sales summaries not set up (migration 0115).' })
    const none = fakeDb({}, ['product_sales_stats', 'product_pairs', 'qb_invoice_lines'])
    expect([await bestSellerIds(none), await pairedIds(none, 'a'), await salesStatsStale(none)]).toEqual([[], [], false])
  })
})
