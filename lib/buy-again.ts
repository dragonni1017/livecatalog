// "Buy again" on /my-orders: a signed-in buyer's regular items, from their
// QuickBooks invoice lines (migration 0111, last 12 months) plus their own
// website orders, ranked like Usually buys (lib/usually-buys.ts): most orders
// first, then most recent. Only storefront products (active, not hidden).
//
// Privacy: a buyer is tied to a QuickBooks customer ONLY through
// qb_customer_links (set when their orders synced, or by an admin) or a
// directory email that belongs to exactly one QuickBooks customer. Many
// emails are shared by several customers (reps, AP inboxes), and guessing
// there would show one buyer another's history, so they get website orders
// only. No quantities or amounts are returned.

import { ilikeExact } from '@/lib/order-access'
import { aggregateUsual, matchStorefront, type InvoiceLineRow, type UsualProduct } from '@/lib/usually-buys'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const BUY_AGAIN_MAX = 24
const LINES_MAX = 5000
const ORDERS_MAX = 200

export interface BuyAgainItem {
  sku: string
  /** Orders (invoices + website orders) that had it. */
  times: number
  /** yyyy-mm-dd of the latest one. */
  lastDate: string
  product: UsualProduct
}

/**
 * The QuickBooks customer this email belongs to, or null when it can't be
 * told for sure. A link wins; otherwise the directory email must name exactly
 * one customer. Never throws.
 */
export async function qbCustomerForEmail(db: Db, email: string): Promise<string | null> {
  const e = email.trim()
  if (!e) return null
  try {
    const link = await db.from('qb_customer_links').select('qb_customer_list_id').ilike('email', ilikeExact(e)).limit(2)
    const linked = [...new Set(((link.data ?? []) as { qb_customer_list_id: string | null }[]).map((r) => r.qb_customer_list_id).filter(Boolean))]
    if (!link.error && linked.length === 1) return linked[0] as string
    const dir = await db.from('qb_customer_directory').select('qb_customer_list_id').ilike('email', ilikeExact(e)).limit(10)
    if (dir.error) return null
    const ids = [...new Set(((dir.data ?? []) as { qb_customer_list_id: string }[]).map((r) => r.qb_customer_list_id))]
    return ids.length === 1 ? ids[0] : null
  } catch {
    return null
  }
}

interface WebOrder {
  id: string
  status: string
  created_at: string
}

/** A signed-in buyer's regular items, most often first. Empty on any failure; never throws. */
export async function loadBuyAgain(
  db: Db,
  email: string,
  /** QuickBooks history only for a confirmed email: an unconfirmed sign-up hasn't proved it owns the address. */
  opts: { emailConfirmed: boolean },
): Promise<BuyAgainItem[]> {
  const e = email.trim()
  if (!e) return []
  try {
    const listId = opts.emailConfirmed ? await qbCustomerForEmail(db, e) : null
    const lines: InvoiceLineRow[] = []
    if (listId) {
      const { data, error } = await db
        .from('qb_invoice_lines')
        .select('txn_id, txn_date, sku, qty')
        .eq('customer_list_id', listId)
        .order('txn_date', { ascending: false })
        .limit(LINES_MAX)
      // No table yet (before 0111) or no pull: website orders still count.
      if (!error) lines.push(...((data ?? []) as InvoiceLineRow[]))
    }
    const hasInvoices = lines.length > 0

    const { data: orders, error: ordersError } = await db
      .from('order_requests')
      .select('id, status, created_at')
      .ilike('customer_email', ilikeExact(e))
      .order('created_at', { ascending: false })
      .limit(ORDERS_MAX)
    // Closed quotes never became a sale. A confirmed one was keyed into
    // QuickBooks, so with invoice history it's already counted there.
    const kept = ordersError
      ? []
      : ((orders ?? []) as WebOrder[]).filter((o) => o.status !== 'lost' && !(hasInvoices && o.status === 'converted'))
    if (kept.length) {
      const date = new Map(kept.map((o) => [o.id, o.created_at.slice(0, 10)]))
      const { data: items } = await db.from('order_items').select('order_id, sku').in('order_id', kept.map((o) => o.id))
      for (const it of (items ?? []) as { order_id: string; sku: string | null }[]) {
        lines.push({ txn_id: `web:${it.order_id}`, txn_date: date.get(it.order_id) ?? '', sku: it.sku, qty: null })
      }
    }
    if (!lines.length) return []

    const { items } = aggregateUsual(lines)
    const matched = await matchStorefront(db, items)
    return matched.slice(0, BUY_AGAIN_MAX).map((i) => ({ sku: i.sku, times: i.invoices, lastDate: i.lastDate, product: i.product }))
  } catch {
    return []
  }
}
