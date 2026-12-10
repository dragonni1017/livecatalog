// "Usually buys" on /rep/customers/[listId] (migration 0111): a customer's
// regular items from their QuickBooks invoice lines (last 12 months, pulled
// weekly by lib/qb-invoice-pull.ts), matched to storefront products by SKU,
// so a rep can start an order with them.
//
// Quantities are as invoiced, in QuickBooks' own units, which aren't always
// the site's piece / pack / case; they're shown as a hint and the order
// starts at one of the product's default unit for the rep to adjust.

import { ilikeExact } from '@/lib/order-access'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const USUAL_MAX = 30
const LINES_MAX = 5000

/** QuickBooks FullName "Backpack:F286716" → "F286716" (same rule as qb_item_directory.sku). */
export function skuFromFullName(fullName: string | null | undefined): string | null {
  const last = (fullName ?? '').split(':').pop()?.trim()
  return last ? last : null
}

export interface InvoiceLineRow {
  txn_id: string
  txn_date: string
  sku: string | null
  qty: number | string | null
}

export interface UsualItem {
  /** Upper-cased SKU. */
  sku: string
  /** How many of the customer's invoices had it. */
  invoices: number
  /** yyyy-mm-dd of the latest invoice with it. */
  lastDate: string
  /** Quantity on that latest invoice (QuickBooks units), summed over its lines. */
  lastQty: number | null
}

/** Groups lines by SKU: most invoices first, then most recent. Pure. */
export function aggregateUsual(lines: InvoiceLineRow[]): { items: UsualItem[]; invoiceCount: number } {
  const bySku = new Map<string, { txns: Set<string>; lastDate: string; lastTxn: string; lastQty: number | null }>()
  const allTxns = new Set<string>()
  for (const l of lines) {
    allTxns.add(l.txn_id)
    const sku = l.sku?.trim().toUpperCase()
    if (!sku) continue
    const q = l.qty === null || l.qty === '' ? null : Number(l.qty)
    const qty = q !== null && Number.isFinite(q) ? q : null
    const g = bySku.get(sku)
    if (!g) {
      bySku.set(sku, { txns: new Set([l.txn_id]), lastDate: l.txn_date, lastTxn: l.txn_id, lastQty: qty })
      continue
    }
    g.txns.add(l.txn_id)
    if (l.txn_date > g.lastDate || (l.txn_date === g.lastDate && l.txn_id > g.lastTxn)) {
      g.lastDate = l.txn_date
      g.lastTxn = l.txn_id
      g.lastQty = qty
    } else if (l.txn_id === g.lastTxn && qty !== null) {
      // The same item twice on its latest invoice: add the lines up.
      g.lastQty = (g.lastQty ?? 0) + qty
    }
  }
  const items = [...bySku.entries()]
    .map(([sku, g]) => ({ sku, invoices: g.txns.size, lastDate: g.lastDate, lastQty: g.lastQty }))
    .sort((a, b) => b.invoices - a.invoices || b.lastDate.localeCompare(a.lastDate) || a.sku.localeCompare(b.sku))
  return { items, invoiceCount: allTxns.size }
}

export interface UsualProduct {
  id: string
  sku: string
  name: string
  image_url: string | null
  price_cents: number
  case_price_cents: number | null
  stock_qty: number
}

export interface UsuallyBuys {
  /** false before migration 0111 or the first pull with lines: the section hides. */
  ready: boolean
  invoiceCount: number
  items: (UsualItem & { product: UsualProduct })[]
  /** Regular items that aren't on the storefront (hidden, inactive, or not in the catalog). */
  notInCatalog: number
}

const EMPTY: UsuallyBuys = { ready: false, invoiceCount: 0, items: [], notInCatalog: 0 }

/** A customer's usual items, matched to storefront products. Never throws. */
export async function loadUsuallyBuys(db: Db, customerListId: string): Promise<UsuallyBuys> {
  try {
    const { data, error } = await db
      .from('qb_invoice_lines')
      .select('txn_id, txn_date, sku, qty')
      .eq('customer_list_id', customerListId)
      .order('txn_date', { ascending: false })
      .limit(LINES_MAX)
    if (error) return EMPTY
    const lines = (data ?? []) as InvoiceLineRow[]
    if (lines.length === 0) {
      // Pulled, but nothing for this customer? Only "ready" if any lines exist at all.
      const any = await db.from('qb_invoice_lines').select('txn_id').limit(1)
      return { ...EMPTY, ready: !any.error && (any.data ?? []).length > 0 }
    }
    const { items, invoiceCount } = aggregateUsual(lines)
    const matched = await matchStorefront(db, items)
    return { ready: true, invoiceCount, items: matched.slice(0, USUAL_MAX), notInCatalog: items.length - matched.length }
  } catch {
    return EMPTY
  }
}

/**
 * Pairs aggregated items with their storefront product (active, not hidden),
 * keeping their order; items with no such product are dropped. Also used by
 * "Buy again" (lib/buy-again.ts).
 */
export async function matchStorefront<T extends { sku: string }>(db: Db, items: T[]): Promise<(T & { product: UsualProduct })[]> {
  // products.sku keeps its own case ("F286606-Wt") and has no upper-cased
  // column, so match case-insensitively (escaped, exact ILIKE) and confirm
  // below. SKUs with characters the filter syntax can't carry are skipped.
  const skus = items.map((i) => i.sku).filter((s) => !/[,()"]/.test(s))
  const products: UsualProduct[] = []
  for (let i = 0; i < skus.length; i += 50) {
    const chunk = skus.slice(i, i + 50)
    const { data: rows } = await db
      .from('products')
      .select('id, sku, name, image_url, price_cents, case_price_cents, stock_qty')
      .or(chunk.map((s) => `sku.ilike.${ilikeExact(s)}`).join(','))
      .eq('is_active', true)
      .eq('manually_hidden', false)
    products.push(...((rows ?? []) as UsualProduct[]))
  }
  const bySku = new Map(products.map((p) => [p.sku.trim().toUpperCase(), p]))
  return items.flatMap((i) => {
    const product = bySku.get(i.sku)
    return product ? [{ ...i, product }] : []
  })
}
