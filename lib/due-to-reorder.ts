// "Due to reorder" for reps: items a customer buys regularly and is now late
// on, from their own buying rhythm (customer_item_cadence, migration 0115,
// rebuilt by lib/sales-stats.ts from QuickBooks invoice lines).
//
// Rules (agreed 2026-12-09): an item bought on 3+ dates in 12 months has a
// usual gap (median days between purchases). It's due once the days since
// the last purchase pass DUE_FACTOR x the gap, and stops showing after
// LOST_FACTOR x (likely lost, not late). Gaps over MAX_GAP_DAYS are left out:
// those are seasonal items, which would look "late" all year.

import type { getAdminClient } from '@/lib/supabase'
import { readPages } from '@/lib/paged'

type Db = ReturnType<typeof getAdminClient>

export const DUE_FACTOR = 1.25
export const LOST_FACTOR = 3
export const MAX_GAP_DAYS = 120

export interface CadenceRow {
  customer_list_id: string
  product_id: string
  purchases: number
  median_gap_days: number
  last_date: string
}

export function daysSinceDate(date: string, now = new Date()): number {
  return Math.floor((now.getTime() - Date.parse(`${date}T00:00:00Z`)) / 864e5)
}

/** Is this item due, and by how much? Pure. */
export function dueInfo(row: Pick<CadenceRow, 'median_gap_days' | 'last_date'>, now = new Date()): { due: boolean; daysSince: number; lateness: number } {
  const gap = row.median_gap_days
  const daysSince = daysSinceDate(row.last_date, now)
  if (!(gap > 0) || gap > MAX_GAP_DAYS) return { due: false, daysSince, lateness: 0 }
  const lateness = daysSince / gap
  return { due: lateness > DUE_FACTOR && lateness <= LOST_FACTOR, daysSince, lateness }
}

export interface DueItem {
  productId: string
  sku: string
  name: string
  imageUrl: string | null
  purchases: number
  gapDays: number
  lastDate: string
  daysSince: number
  lateness: number
}

export interface DueData {
  /** customer_item_cadence readable (0115 applied). */
  ready: boolean
  /** Due items per customer, most overdue first. Only storefront products. */
  byCustomer: Map<string, DueItem[]>
}

const NOT_READY: DueData = { ready: false, byCustomer: new Map() }

/**
 * Due items for these customers. One read of their rhythms (200 customers a
 * query), then the products, keeping only ones on the storefront. Never throws.
 */
export async function loadDue(db: Db, listIds: string[], now = new Date()): Promise<DueData> {
  try {
    const ids = [...new Set(listIds)]
    const rows: CadenceRow[] = []
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200)
      const r = await readPages<CadenceRow>((a, b) =>
        db.from('customer_item_cadence').select('customer_list_id, product_id, purchases, median_gap_days, last_date').in('customer_list_id', chunk).order('customer_list_id').order('product_id').range(a, b),
      )
      if (r.error) return NOT_READY
      rows.push(...r.rows)
    }
    const due = rows.map((r) => ({ r, d: dueInfo(r, now) })).filter((x) => x.d.due)
    const productIds = [...new Set(due.map((x) => x.r.product_id))]
    const products = new Map<string, { id: string; sku: string; name: string; image_url: string | null }>()
    for (let i = 0; i < productIds.length; i += 200) {
      const { data } = await db
        .from('products')
        .select('id, sku, name, image_url')
        .in('id', productIds.slice(i, i + 200))
        .eq('is_active', true)
        .eq('manually_hidden', false)
      for (const p of (data ?? []) as { id: string; sku: string; name: string; image_url: string | null }[]) products.set(p.id, p)
    }
    const byCustomer = new Map<string, DueItem[]>()
    for (const { r, d } of due) {
      const p = products.get(r.product_id)
      if (!p) continue
      const list = byCustomer.get(r.customer_list_id) ?? []
      list.push({ productId: p.id, sku: p.sku, name: p.name, imageUrl: p.image_url, purchases: r.purchases, gapDays: r.median_gap_days, lastDate: r.last_date, daysSince: d.daysSince, lateness: d.lateness })
      byCustomer.set(r.customer_list_id, list)
    }
    for (const list of byCustomer.values()) list.sort((a, b) => b.lateness - a.lateness || b.purchases - a.purchases || a.sku.localeCompare(b.sku))
    return { ready: true, byCustomer }
  } catch {
    return NOT_READY
  }
}

/** Rep home: customers with due items, most items first. Pure. */
export function dueCustomers(
  customers: { listId: string; companyName: string | null; fullName: string }[],
  byCustomer: Map<string, DueItem[]>,
  limit = 10,
): { listId: string; name: string; count: number; top: string[] }[] {
  return customers
    .filter((c) => (byCustomer.get(c.listId)?.length ?? 0) > 0)
    .map((c) => {
      const items = byCustomer.get(c.listId)!
      return { listId: c.listId, name: c.companyName || c.fullName, count: items.length, top: items.slice(0, 3).map((i) => i.name) }
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit)
}
