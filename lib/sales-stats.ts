// Sales summaries from QuickBooks invoice lines (migration 0115).
//
// qb_invoice_lines (0111, pulled weekly) is ~12 months of real wholesale
// sales: far more than the ~50 website orders. rebuildSalesStats() turns it
// into three small tables, matched to catalog products by SKU:
//   product_sales_stats   stores in 90 days / 12 months, invoices, last sold
//                         -> Best Sellers (by stores, 90 days), slow movers
//   product_pairs         top 8 products on the same invoices (3+ together)
//                         -> "Customers also ordered" on product pages
//   customer_item_cadence usual days between a customer's purchases of an
//                         item (3+ purchases) -> "Due to reorder" (later)
// Run by the nightly job when newer lines exist, or from the admin. Readers
// return [] when there's nothing (before 0115 or the first pull with lines),
// and the pages keep their old behaviour.

import type { getAdminClient } from '@/lib/supabase'
import { readPages } from '@/lib/paged'

type Db = ReturnType<typeof getAdminClient>

export const BEST_WINDOW_DAYS = 90
export const MIN_TOGETHER = 3
export const PAIRS_PER_PRODUCT = 8
export const MIN_PURCHASES = 3
// An invoice with more products than this is a big stock-up order; its
// pairs say little and would cost the most to count.
export const MAX_PRODUCTS_PER_INVOICE = 40

export interface LineRow { customer_list_id: string; txn_id: string; txn_date: string; sku: string | null }
export interface ProductRow { id: string; sku: string | null; is_active?: boolean; manually_hidden?: boolean }

export interface StatRow { product_id: string; sku: string; stores_90d: number; stores_365d: number; invoices_365d: number; last_sold: string | null }
export interface PairRow { product_id: string; other_product_id: string; together: number }
export interface CadenceRow { customer_list_id: string; product_id: string; purchases: number; median_gap_days: number; last_date: string }

const normSku = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()
const dayMs = 864e5
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / dayMs)

export function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

/** All three summaries from the lines. Lines whose SKU isn't a catalog product are ignored. Pure. */
export function buildSalesStats(lines: LineRow[], products: ProductRow[], now = new Date()): { stats: StatRow[]; pairs: PairRow[]; cadence: CadenceRow[]; matchedLines: number } {
  const idBySku = new Map<string, string>()
  const skuById = new Map<string, string>()
  // Two products can share a SKU (a hidden duplicate): the storefront one wins.
  const visibleFirst = [...products].sort((a, b) => Number(!(a.is_active !== false && !a.manually_hidden)) - Number(!(b.is_active !== false && !b.manually_hidden)))
  for (const p of visibleFirst) {
    const k = normSku(p.sku)
    if (k && !idBySku.has(k)) {
      idBySku.set(k, p.id)
      skuById.set(p.id, p.sku!.trim())
    }
  }
  const since90 = new Date(now.getTime() - BEST_WINDOW_DAYS * dayMs).toISOString().slice(0, 10)

  const per = new Map<string, { stores90: Set<string>; stores: Set<string>; invoices: Set<string>; last: string }>()
  const productsByTxn = new Map<string, Set<string>>()
  const datesByCustItem = new Map<string, Set<string>>()
  let matchedLines = 0

  for (const l of lines) {
    const pid = idBySku.get(normSku(l.sku))
    if (!pid) continue
    matchedLines++
    let s = per.get(pid)
    if (!s) per.set(pid, (s = { stores90: new Set(), stores: new Set(), invoices: new Set(), last: l.txn_date }))
    s.stores.add(l.customer_list_id)
    if (l.txn_date >= since90) s.stores90.add(l.customer_list_id)
    s.invoices.add(l.txn_id)
    if (l.txn_date > s.last) s.last = l.txn_date
    let t = productsByTxn.get(l.txn_id)
    if (!t) productsByTxn.set(l.txn_id, (t = new Set()))
    t.add(pid)
    const ck = `${l.customer_list_id}\u0000${pid}`
    let d = datesByCustItem.get(ck)
    if (!d) datesByCustItem.set(ck, (d = new Set()))
    d.add(l.txn_date)
  }

  const stats: StatRow[] = [...per.entries()].map(([pid, s]) => ({
    product_id: pid,
    sku: skuById.get(pid)!,
    stores_90d: s.stores90.size,
    stores_365d: s.stores.size,
    invoices_365d: s.invoices.size,
    last_sold: s.last,
  }))

  const together = new Map<string, number>()
  for (const set of productsByTxn.values()) {
    if (set.size < 2 || set.size > MAX_PRODUCTS_PER_INVOICE) continue
    const ids = [...set].sort()
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const k = `${ids[i]}\u0000${ids[j]}`
        together.set(k, (together.get(k) ?? 0) + 1)
      }
    }
  }
  const byProduct = new Map<string, { other: string; n: number }[]>()
  for (const [k, n] of together) {
    if (n < MIN_TOGETHER) continue
    const [a, b] = k.split('\u0000')
    for (const [x, y] of [[a, b], [b, a]]) {
      let list = byProduct.get(x)
      if (!list) byProduct.set(x, (list = []))
      list.push({ other: y, n })
    }
  }
  const pairs: PairRow[] = []
  for (const [pid, list] of byProduct) {
    list.sort((p, q) => q.n - p.n || p.other.localeCompare(q.other))
    for (const { other, n } of list.slice(0, PAIRS_PER_PRODUCT)) pairs.push({ product_id: pid, other_product_id: other, together: n })
  }

  const cadence: CadenceRow[] = []
  for (const [k, dates] of datesByCustItem) {
    if (dates.size < MIN_PURCHASES) continue
    const sorted = [...dates].sort()
    const gaps = sorted.slice(1).map((d, i) => daysBetween(sorted[i], d))
    const [customer_list_id, product_id] = k.split('\u0000')
    cadence.push({ customer_list_id, product_id, purchases: sorted.length, median_gap_days: median(gaps), last_date: sorted[sorted.length - 1] })
  }

  return { stats, pairs, cadence, matchedLines }
}

// ── Database ────────────────────────────────────────────────────────────────

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

/** Newer invoice lines than the last build? false before 0111 / 0115 or with no lines. */
export async function salesStatsStale(db: Db): Promise<boolean> {
  const [lines, stats] = await Promise.all([
    db.from('qb_invoice_lines').select('pulled_at').order('pulled_at', { ascending: false }).limit(1),
    db.from('product_sales_stats').select('built_at').order('built_at', { ascending: false }).limit(1),
  ])
  if (lines.error || stats.error) return false
  const newestLine = (lines.data?.[0] as { pulled_at?: string } | undefined)?.pulled_at
  if (!newestLine) return false
  const builtAt = (stats.data?.[0] as { built_at?: string } | undefined)?.built_at
  return !builtAt || newestLine > builtAt
}

async function writeAll(db: Db, table: string, rows: Record<string, unknown>[], builtAt: string): Promise<string | null> {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await db.from(table).upsert(rows.slice(i, i + 500).map((r) => ({ ...r, built_at: builtAt })))
    if (error) return `${table}: ${error.message}`
  }
  // Rows this build didn't produce (a product stopped selling, a pair fell
  // under 3) go only after every new row is in, so readers never see empty.
  const { error } = await db.from(table).delete().lt('built_at', builtAt)
  return error ? `${table} (old rows): ${error.message}` : null
}

export interface RebuildResult { ok: boolean; message: string; lines: number; matchedLines: number; products: number; pairs: number; cadence: number }

/** Reads the lines and products, writes the three tables. Never throws. */
export async function rebuildSalesStats(db: Db, now = new Date()): Promise<RebuildResult> {
  const empty = { lines: 0, matchedLines: 0, products: 0, pairs: 0, cadence: 0 }
  try {
    const [lines, products] = await Promise.all([
      readPages<LineRow>((a, b) => db.from('qb_invoice_lines').select('customer_list_id, txn_id, txn_date, sku').order('txn_id').order('line_no').range(a, b)),
      readPages<ProductRow>((a, b) => db.from('products').select('id, sku, is_active, manually_hidden').order('id').range(a, b)),
    ])
    if (lines.error) return { ok: false, message: isMissing(lines.error) ? 'Invoice lines not set up (migration 0111).' : `Reading invoice lines failed: ${lines.error.message}`, ...empty }
    if (products.error) return { ok: false, message: `Reading products failed: ${products.error.message}`, ...empty }
    if (lines.rows.length === 0) return { ok: false, message: 'No invoice lines yet: run Pull invoice history first.', ...empty }
    const built = buildSalesStats(lines.rows, products.rows, now)
    const at = now.toISOString()
    for (const [table, rows] of [['product_sales_stats', built.stats], ['product_pairs', built.pairs], ['customer_item_cadence', built.cadence]] as const) {
      const err = await writeAll(db, table, rows as unknown as Record<string, unknown>[], at)
      if (err) return { ok: false, message: /schema cache|does not exist/.test(err) ? 'Sales summaries not set up (migration 0115).' : err, ...empty }
    }
    const counts = { lines: lines.rows.length, matchedLines: built.matchedLines, products: built.stats.length, pairs: built.pairs.length, cadence: built.cadence.length }
    return { ok: true, message: `${counts.products.toLocaleString('en-US')} products from ${counts.matchedLines.toLocaleString('en-US')} of ${counts.lines.toLocaleString('en-US')} invoice lines; ${counts.pairs.toLocaleString('en-US')} pairs; ${counts.cadence.toLocaleString('en-US')} reorder rhythms`, ...counts }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), ...empty }
  }
}

// ── Readers (never throw; [] = no data, use the old behaviour) ──────────────

/** Product ids ranked by stores in the last 90 days, then invoices in 12 months. */
export async function bestSellerIds(db: Db, limit = 200): Promise<string[]> {
  try {
    const { data, error } = await db
      .from('product_sales_stats')
      .select('product_id')
      .gt('stores_90d', 0)
      .order('stores_90d', { ascending: false })
      .order('invoices_365d', { ascending: false })
      .order('product_id')
      .limit(limit)
    if (error) return []
    return ((data ?? []) as { product_id: string }[]).map((r) => r.product_id)
  } catch {
    return []
  }
}

/** Products most often on the same invoices as this one, most first. */
export async function pairedIds(db: Db, productId: string): Promise<string[]> {
  try {
    const { data, error } = await db
      .from('product_pairs')
      .select('other_product_id')
      .eq('product_id', productId)
      .order('together', { ascending: false })
      .order('other_product_id')
      .limit(PAIRS_PER_PRODUCT)
    if (error) return []
    return ((data ?? []) as { other_product_id: string }[]).map((r) => r.other_product_id)
  } catch {
    return []
  }
}
