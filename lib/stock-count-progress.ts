import type { getAdminClient } from '@/lib/supabase'
import { PLACEHOLDER_STOCK } from '@/lib/reorder'

type Db = ReturnType<typeof getAdminClient>

// Stock counting progress (docs/STOCK-COUNT-PLAN.md phase 5), for the top of
// /admin/count and the dashboard: how much is counted, how much still reads
// a placeholder (1000 from the August test, 999 from an older one, 0 or
// blank: PLACEHOLDER_STOCK, the same rule as the reorder report), and which
// bin or category to count next.
//
// A product is "counted" once a count line for it was applied to Erply.
// "Stale" = last counted over STALE_DAYS ago. "Count next" ranks locations by
// what's uncounted or stale there, best sellers weighted up (1 + stores that
// bought it in 90 days, product_sales_stats): wrong stock on a fast seller
// costs most.

export const STALE_DAYS = 90
const DAY = 864e5

export interface ProgressProduct { id: string; stock_qty: number | null; pick_bin_id: string | null; category_id: string | null }
export interface LocationProgress {
  kind: 'bin' | 'category'
  id: string
  label: string
  products: number
  counted: number
  neverCounted: number
  stale: number
  lastCounted: string | null
  /** Higher = count sooner. */
  priority: number
}
export interface CountProgress {
  products: number
  counted: number
  stillFake: number
  stale: number
  locations: LocationProgress[]
  next: LocationProgress[]
}

/** Pure. lastCounted: product id -> ISO time of its latest applied count. */
export function buildProgress(input: {
  products: ProgressProduct[]
  lastCounted: Map<string, string>
  stores90: Map<string, number>
  bins: Map<string, string>
  categories: Map<string, string>
  now?: Date
}): CountProgress {
  const now = (input.now ?? new Date()).getTime()
  const isStale = (iso: string) => now - Date.parse(iso) > STALE_DAYS * DAY
  const loc = new Map<string, LocationProgress>()
  let counted = 0, stillFake = 0, stale = 0
  for (const p of input.products) {
    const last = input.lastCounted.get(p.id) ?? null
    if (last) counted++
    if (!last && PLACEHOLDER_STOCK.has(p.stock_qty ?? 0)) stillFake++
    if (last && isStale(last)) stale++
    // Where it's counted: its bin, or (no bin yet) its category.
    const kind = p.pick_bin_id ? 'bin' : 'category'
    const id = p.pick_bin_id ?? (p.category_id != null ? String(p.category_id) : '')
    if (!id) continue
    const key = `${kind}:${id}`
    const label = kind === 'bin' ? input.bins.get(id) ?? '(unknown bin)' : input.categories.get(id) ?? '(unknown category)'
    const l = loc.get(key) ?? { kind, id, label, products: 0, counted: 0, neverCounted: 0, stale: 0, lastCounted: null, priority: 0 }
    l.products++
    if (last) {
      l.counted++
      if (!l.lastCounted || last > l.lastCounted) l.lastCounted = last
      if (isStale(last)) { l.stale++; l.priority += 1 + (input.stores90.get(p.id) ?? 0) }
    } else {
      l.neverCounted++
      l.priority += 1 + (input.stores90.get(p.id) ?? 0)
    }
    loc.set(key, l)
  }
  const locations = [...loc.values()].sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
  const next = [...locations].filter((l) => l.priority > 0).sort((a, b) => b.priority - a.priority || a.label.localeCompare(b.label)).slice(0, 5)
  return { products: input.products.length, counted, stillFake, stale, locations, next }
}

async function readAll<T>(q: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let f = 0; ; f += 1000) {
    const { data, error } = await q(f, f + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || (data as T[]).length < 1000) break
  }
  return out
}

/** Loads everything buildProgress needs. Active products only. */
export async function loadProgress(db: Db): Promise<CountProgress> {
  const products = await readAll<ProgressProduct>((a, b) => db.from('products').select('id, stock_qty, pick_bin_id, category_id').eq('is_active', true).order('id').range(a, b))
  const lines = await readAll<{ product_id: string; counted_at: string | null; applied_at: string }>((a, b) =>
    db.from('stock_count_lines').select('product_id, counted_at, applied_at').not('applied_at', 'is', null).not('counted_qty', 'is', null).order('id').range(a, b))
  const lastCounted = new Map<string, string>()
  for (const l of lines) {
    const at = l.counted_at ?? l.applied_at
    if (!lastCounted.has(l.product_id) || at > lastCounted.get(l.product_id)!) lastCounted.set(l.product_id, at)
  }
  const stats = await readAll<{ product_id: string; stores_90d: number }>((a, b) => db.from('product_sales_stats').select('product_id, stores_90d').gt('stores_90d', 0).order('product_id').range(a, b)).catch(() => [])
  const binIds = [...new Set(products.map((p) => p.pick_bin_id).filter(Boolean))] as string[]
  const { data: bins } = binIds.length ? await db.from('bins').select('id, code').in('id', binIds) : { data: [] }
  const { data: cats } = await db.from('categories').select('id, name')
  return buildProgress({
    products,
    lastCounted,
    stores90: new Map(stats.map((s) => [s.product_id, s.stores_90d])),
    bins: new Map(((bins ?? []) as { id: string; code: string }[]).map((b) => [b.id, b.code])),
    categories: new Map(((cats ?? []) as { id: string; name: string }[]).map((c) => [String(c.id), c.name])),
  })
}
