import type { getAdminClient } from '@/lib/supabase'
import { buildPlan, paceSeconds, type CountPlan, type PlanProduct } from '@/lib/count-plan'
import { loadReorder } from '@/lib/reorder-load'

type Db = ReturnType<typeof getAdminClient>

// Loads the stock count plan (lib/count-plan.ts) from the reorder report's
// data (sales rate, stock, count first), wholesale prices, the latest applied
// count per product, and open counts. Read-only.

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

export interface OpenCount { id: string; label: string; status: string; products: number }

export interface LoadedPlan extends CountPlan {
  /** Measured seconds per product, null until there are enough counts. */
  paceSeconds: number | null
  openCounts: OpenCount[]
  products: Map<string, PlanProduct>
}

export async function loadCountPlan(db: Db, now = new Date()): Promise<LoadedPlan> {
  const [{ rows }, prices, applied, { data: open, error: oe }] = await Promise.all([
    loadReorder(db, now),
    readAll<{ id: string; case_price_cents: number | null }>((a, b) => db.from('products').select('id, case_price_cents').eq('is_active', true).order('id').range(a, b)),
    readAll<{ product_id: string; count_id: string; counted_at: string | null; applied_at: string }>((a, b) =>
      db.from('stock_count_lines').select('product_id, count_id, counted_at, applied_at').not('applied_at', 'is', null).not('counted_qty', 'is', null).order('id').range(a, b)),
    db.from('stock_counts').select('id, label, status').in('status', ['open', 'submitted']),
  ])
  if (oe) throw new Error(oe.message)
  const unit = new Map(prices.map((p) => [p.id, p.case_price_cents]))
  const last = new Map<string, string>()
  const timesByCount = new Map<string, string[]>()
  for (const l of applied) {
    const at = l.counted_at ?? l.applied_at
    if (!last.has(l.product_id) || at > last.get(l.product_id)!) last.set(l.product_id, at)
    if (l.counted_at) timesByCount.set(l.count_id, [...(timesByCount.get(l.count_id) ?? []), l.counted_at])
  }
  const openIds = (open ?? []).map((c) => c.id as string)
  const openLines = openIds.length
    ? await readAll<{ product_id: string; count_id: string }>((a, b) => db.from('stock_count_lines').select('product_id, count_id').in('count_id', openIds).order('id').range(a, b))
    : []
  const products: PlanProduct[] = rows.map((r) => ({
    id: r.id, sku: r.sku, name: r.name, category: r.category || '(no category)', stock: r.stock, ratePerDay: r.ratePerDay,
    unitCents: unit.get(r.id) ?? null, lastCounted: last.get(r.id) ?? null, countFirst: r.status === 'count_first',
  }))
  const plan = buildPlan(products, new Set(openLines.map((l) => l.product_id)), now)
  return {
    ...plan,
    paceSeconds: paceSeconds([...timesByCount.values()]),
    openCounts: (open ?? []).map((c) => ({ id: c.id, label: c.label, status: c.status, products: openLines.filter((l) => l.count_id === c.id).length })),
    products: new Map(products.map((p) => [p.id, p])),
  }
}
