// Reorder report math (docs/REORDER-REPORT-PLAN.md phase 1). Pure: the page
// and the download both use these, so they can't disagree.
//
// Owner's settings (2026-12-22): 60 days from ordering to stock on the shelf,
// one order covers 90 days of sales, 14 days of safety.
//   - "reorder": stock lasts LEAD + SAFETY days or less (74)
//   - "watch":   within a month after that (up to 104)
//   - "count_first": sells, but never counted and on a placeholder value
//     (1000 from the August test, 999 from an older one, 0 or blank) or below
//     0 (Erply sold more than it was told it had): no suggestion. On 2026-12-22
//     95% of active products sat on one of these (1000: 1,806, 0: 866, 999: 819).
//   - "no_sales": nothing sold in 12 months (the slow-movers report's job)
// Suggested order = enough for LEAD + COVER days of sales, minus stock and
// minus what's already on order (sent purchase orders, phase 3 of
// docs/PURCHASE-ORDERS-PLAN.md), rounded UP to whole cases. Days left count
// stock on order too, so an ordered product stops showing as "reorder".

export const LEAD_DAYS = 60
export const COVER_DAYS = 90
export const SAFETY_DAYS = 14
export const WATCH_EXTRA_DAYS = 30
/** Stock values that mean "not known yet" until a product is counted. */
export const PLACEHOLDER_STOCK: ReadonlySet<number> = new Set([1000, 999, 0])

export type ReorderStatus = 'reorder' | 'watch' | 'ok' | 'count_first' | 'no_sales'

export interface ReorderInput {
  /** Pieces on hand (Erply, copied nightly); negative counts as 0. */
  stock: number | null
  /** An applied stock count exists for it (stock_count_lines). */
  counted: boolean
  /** Pieces sold in the last 90 days / 12 months (QuickBooks invoice lines). */
  sold90: number
  sold365: number
  /** Pieces per case; null when unknown (suggestion is then in pieces). */
  casePieces: number | null
  /** Pieces still to come on sent purchase orders (lib/purchase-orders.ts). */
  onOrder?: number
  /** Days on sale for a new product (newProductDays); null/absent = a year or more. */
  daysOnSale?: number | null
}

export interface ReorderResult {
  status: ReorderStatus
  /** Pieces per day. */
  ratePerDay: number
  /** Days stock plus stock on order last at that rate; null when it doesn't sell. */
  daysLeft: number | null
  /** Suggested order, only for "reorder": whole cases (when the case size is known) and pieces. */
  suggestCases: number | null
  suggestPieces: number | null
}

/** A new product's rate is over at least this many days, so a launch week doesn't decide. */
export const MIN_DAYS_ON_SALE = 30

/**
 * Pieces per day: the last 90 days, unless it sold less than a case in them
 * (a slow seller), then the last 12 months, so one lucky week doesn't decide.
 * A new product (`daysOnSale` under a year) divides by the days it has been on
 * sale instead (at least MIN_DAYS_ON_SALE): 200 sold in its first 30 days is
 * ~6.7 a day, not 200 / 365.
 */
export function salesRate(sold90: number, sold365: number, casePieces: number | null, daysOnSale: number | null = null): number {
  const slow = sold90 < Math.max(1, casePieces ?? 1)
  const onSale = daysOnSale != null && daysOnSale < 365 ? Math.max(MIN_DAYS_ON_SALE, daysOnSale) : 365
  return slow ? Math.max(0, sold365) / onSale : Math.max(0, sold90) / Math.min(90, onSale)
}

/**
 * Days a product has been on sale, when it's new: its first recorded arrival
 * (a received container) came before any sale in the 12 months. Null when it
 * sold before that arrival (an older product restocked; products.arrived_at
 * is the LATEST arrival, so it can't tell), never arrived, or arrived over a
 * year ago. Dates as YYYY-MM-DD or ISO.
 */
export function newProductDays(firstArrival: string | null, firstSold: string | null, now: Date): number | null {
  if (!firstArrival || !firstSold) return null
  if (firstSold.slice(0, 10) < firstArrival.slice(0, 10)) return null
  const days = Math.floor((now.getTime() - Date.parse(firstArrival)) / 864e5)
  return days >= 0 && days < 365 ? days : null
}

export function reorderFor(input: ReorderInput): ReorderResult {
  const rate = salesRate(input.sold90, input.sold365, input.casePieces, input.daysOnSale ?? null)
  const stock = Math.max(0, input.stock ?? 0)
  const none = { suggestCases: null, suggestPieces: null }
  // No sales first: an unsold product isn't this report's, counted or not.
  if (rate <= 0) return { status: 'no_sales', ratePerDay: 0, daysLeft: null, ...none }
  if (!input.counted && (PLACEHOLDER_STOCK.has(input.stock ?? 0) || (input.stock ?? 0) < 0)) return { status: 'count_first', ratePerDay: rate, daysLeft: null, ...none }
  const daysLeft = (stock + Math.max(0, input.onOrder ?? 0)) / rate
  if (daysLeft > LEAD_DAYS + SAFETY_DAYS + WATCH_EXTRA_DAYS) return { status: 'ok', ratePerDay: rate, daysLeft, ...none }
  if (daysLeft > LEAD_DAYS + SAFETY_DAYS) return { status: 'watch', ratePerDay: rate, daysLeft, ...none }
  return { status: 'reorder', ratePerDay: rate, daysLeft, ...orderFor(rate, stock + Math.max(0, input.onOrder ?? 0), input.casePieces) }
}

/**
 * How much to order now: LEAD + COVER days of sales minus stock (pass stock
 * plus stock on order), rounded up
 * to whole cases (in pieces without a case size). Also used to prefill a
 * draft order for a "watch" product.
 */
export function orderFor(ratePerDay: number, stock: number | null, casePieces: number | null): { suggestCases: number | null; suggestPieces: number } {
  const need = Math.max(0, ratePerDay * (LEAD_DAYS + COVER_DAYS) - Math.max(0, stock ?? 0))
  const cs = casePieces && casePieces > 0 ? casePieces : null
  const suggestCases = cs ? Math.ceil(need / cs) : null
  return { suggestCases, suggestPieces: cs ? suggestCases! * cs : Math.ceil(need) }
}

/** Order for the report: reorder (soonest first), then watch, then count first, then fine. */
export function compareReorder(a: ReorderResult, b: ReorderResult): number {
  const rank: Record<ReorderStatus, number> = { reorder: 0, watch: 1, count_first: 2, ok: 3, no_sales: 4 }
  return rank[a.status] - rank[b.status] || (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || b.ratePerDay - a.ratePerDay
}
