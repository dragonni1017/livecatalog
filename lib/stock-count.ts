// Stock counting rules (docs/STOCK-COUNT-PLAN.md). Pure: the count screen,
// the review screen and the apply route all use these, so they can't disagree.
//
// A count is a correction, not an overwrite: Erply only takes deltas, and
// stock keeps moving while people count. change = counted - snapshot, where
// the snapshot is Erply's warehouse-1 stock read when the line was opened;
// sales at the register in between are kept.

/** The stock Erply was left on by the August connectivity test. */
export const FAKE_TEST_STOCK = 1000

export interface CountLine {
  id: string
  product_id: string
  sku: string
  erply_product_id: number | null
  snapshot_qty: number | null
  counted_qty: number | null
  applied_at: string | null
}

/** counted - snapshot, or null while either is missing. */
export function countChange(snapshot: number | null | undefined, counted: number | null | undefined): number | null {
  if (snapshot == null || counted == null) return null
  return counted - snapshot
}

export type SwingFlag = 'fake_stock' | 'big_swing' | null

/**
 * Why a line deserves a second look on the review screen (it's applied
 * anyway, with a warning: owner, 2026-12-17). The fake 1000 first: nearly
 * every first count of a product is one. Then a big swing: more than half
 * the snapshot AND at least 20 units.
 */
export function swingFlag(snapshot: number | null | undefined, counted: number | null | undefined): SwingFlag {
  const change = countChange(snapshot, counted)
  if (change === null || change === 0) return null
  // 1000 (August test) and 999 (an older one) are placeholders, not stock.
  if (snapshot === FAKE_TEST_STOCK || snapshot === 999) return 'fake_stock'
  if (Math.abs(change) >= 20 && Math.abs(change) > Math.abs(snapshot as number) / 2) return 'big_swing'
  return null
}

/** A bin, a category's products with no bin, or a planned session's product list (lib/count-plan.ts). */
export type CountTarget = { binId: string } | { categoryId: string } | { productIds: string[]; label: string }

/**
 * Products a count starts with: those assigned to the bin, or (before the bin
 * sheet is uploaded) those in the category with no pick bin yet. Active and
 * inactive alike are left to the caller; this only picks by location.
 */
export function productsForCount<P extends { id: string; pick_bin_id: string | null; category_id: string | null }>(products: P[], target: CountTarget): P[] {
  if ('binId' in target) return products.filter((p) => p.pick_bin_id === target.binId)
  if ('productIds' in target) {
    const ids = new Set(target.productIds)
    return products.filter((p) => ids.has(p.id))
  }
  return products.filter((p) => !p.pick_bin_id && String(p.category_id ?? '') === String(target.categoryId))
}

export interface ApplyPlan {
  /** Stock to add in Erply (saveInventoryRegistration). */
  add: { lineId: string; productId: number; qty: number }[]
  /** Stock to remove in Erply (saveInventoryWriteOff). */
  remove: { lineId: string; productId: number; qty: number }[]
  /** Counted, no change: nothing to send, marked done. */
  unchanged: string[]
  /** Not applied, and why. */
  skipped: { lineId: string; sku: string; reason: string }[]
}

/** What Apply sends to Erply for these lines. Each line at most once. */
export function planApply(lines: CountLine[]): ApplyPlan {
  const plan: ApplyPlan = { add: [], remove: [], unchanged: [], skipped: [] }
  for (const l of lines) {
    if (l.applied_at) { plan.skipped.push({ lineId: l.id, sku: l.sku, reason: 'already applied' }); continue }
    if (l.counted_qty == null) { plan.skipped.push({ lineId: l.id, sku: l.sku, reason: 'not counted' }); continue }
    if (l.snapshot_qty == null) { plan.skipped.push({ lineId: l.id, sku: l.sku, reason: 'no Erply stock read when opened' }); continue }
    if (!l.erply_product_id) { plan.skipped.push({ lineId: l.id, sku: l.sku, reason: 'not in Erply' }); continue }
    const change = l.counted_qty - l.snapshot_qty
    if (change === 0) plan.unchanged.push(l.id)
    else if (change > 0) plan.add.push({ lineId: l.id, productId: l.erply_product_id, qty: change })
    else plan.remove.push({ lineId: l.id, productId: l.erply_product_id, qty: -change })
  }
  return plan
}

/**
 * After Apply, Erply should read (its stock just before Apply) + change. A
 * different number means something else moved it in between, or the write
 * didn't land: the line is reported, not retried (a retry could double it).
 */
export function readBackOk(beforeApply: number, change: number, after: number): boolean {
  return after === beforeApply + change
}
