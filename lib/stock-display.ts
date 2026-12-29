// What stock quantity a customer is shown (2026-12-29). 1000 (the August
// Erply connection test) and 999 (an older one) are placeholders, not counts:
// on 2026-12-29 they were 75% of the visible catalog, shown as "1000 units
// available". A placeholder shows "In stock" with no number; a real quantity
// shows as before, so each product fixes itself once it's counted or received.
// (lib/reorder.ts PLACEHOLDER_STOCK also treats 0 as unknown; here 0 is simply
// out of stock, as it always was.)

export const PLACEHOLDER_QTY: ReadonlySet<number> = new Set([1000, 999])

/** The quantity to show, or null for none (out of stock, or a placeholder). */
export function shownQty(qty: number | null | undefined): number | null {
  if (qty == null || qty <= 0 || PLACEHOLDER_QTY.has(qty)) return null
  return qty
}

export const isPlaceholderQty = (qty: number | null | undefined) => qty != null && PLACEHOLDER_QTY.has(qty)
