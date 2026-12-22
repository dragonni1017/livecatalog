import * as XLSX from 'xlsx'
import type { getAdminClient } from '@/lib/supabase'
import { compareReorder, COVER_DAYS, LEAD_DAYS, newProductDays, reorderFor, SAFETY_DAYS, type ReorderResult } from '@/lib/reorder'
import { seasonOf, type SeasonInfo } from '@/lib/seasons'
import { onOrderBySku, OPEN_STATUSES, type OnOrder, type OpenLine } from '@/lib/purchase-orders'
import { CACHE_TAGS, sharedCache } from '@/lib/shared-cache'
import { chunks, readAll as readAllRows } from '@/lib/read-all'

type Db = ReturnType<typeof getAdminClient>

// Data for the reorder report (docs/REORDER-REPORT-PLAN.md phase 2):
// /admin/reorder and its .xlsx download. Read-only. Sales are QuickBooks
// invoice lines in pieces (12 months); stock is Erply's (copied nightly);
// "counted" = an applied stock count (0121). Products with no sales in 12
// months are left out (the slow-movers report covers those).

export interface ReorderRow extends ReorderResult {
  id: string
  sku: string
  name: string
  category: string
  stock: number | null
  casePieces: number | null
  sold90: number
  sold365: number
  counted: boolean
  arrivedAt: string | null
  /** Holiday it sells for, when its name says so (lib/seasons.ts). */
  season: string | null
  /** Days on sale when the product is new (lib/reorder.ts newProductDays), else null. */
  daysOnSale: number | null
  /** Pieces still to come on sent purchase orders, and the earliest due date. */
  onOrder: number
  onOrderDue: string | null
  /** Why a number may mislead (reorderNotes, onOrderNote). */
  notes: string[]
}

/**
 * Warnings shown next to a product, not baked into the math (a person
 * decides): one order making up most of the 90 days' sales, a holiday the
 * order can't arrive before, a holiday inside the 90-day sales window.
 */
export function reorderNotes(season: SeasonInfo | null, sold90: number, biggestLine90: number): string[] {
  const out: string[] = []
  if (sold90 > 0 && biggestLine90 > sold90 / 2) out.push(`one order was ${Math.round((biggestLine90 / sold90) * 100)}% of 90-day sales`)
  if (season) {
    if (season.daysLeft < LEAD_DAYS) out.push(`${season.label} in ${season.daysLeft} days: an order now arrives after it`)
    if (365 - season.daysLeft <= 90) out.push(`90-day sales include ${season.label}`)
  }
  return out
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

const DAY_MS = 864e5

/**
 * Stock on order doesn't help until it arrives: warn when the shelf runs out
 * before the earliest order is due. Only with a known stock (not count first).
 */
export function onOrderNote(stock: number | null, ratePerDay: number, onOrder: number, due: string | null, now: Date): string | null {
  if (onOrder <= 0 || !due || ratePerDay <= 0 || stock == null) return null
  const shelfDays = Math.max(0, stock) / ratePerDay
  const dueDays = (Date.parse(`${due}T00:00:00Z`) - now.getTime()) / DAY_MS
  if (!Number.isFinite(dueDays) || shelfDays >= dueDays) return null
  return `runs out about ${Math.max(1, Math.round(dueDays - shelfDays))} days before the order is due`
}

/** Pieces on sent / partly received purchase orders per SKU; empty if the tables aren't there. */
async function loadOnOrder(db: Db): Promise<Map<string, OnOrder>> {
  const { data: orders, error } = await db.from('purchase_orders').select('id, sent_at, expected_at, status').in('status', [...OPEN_STATUSES])
  if (error || !orders?.length) return new Map()
  const byId = new Map(orders.map((o) => [o.id as string, o]))
  const lines: OpenLine[] = []
  for (const ids of chunks([...byId.keys()])) {
    const data = await readAll<{ id: string; po_id: string; sku: string; pieces: number; received_pieces: number; closed_short_at: string | null }>((a, b) =>
      db.from('purchase_order_lines').select('id, po_id, sku, pieces, received_pieces, closed_short_at').in('po_id', ids).order('id').range(a, b))
    for (const l of data) {
      const o = byId.get(l.po_id)!
      lines.push({ lineId: l.id, sku: l.sku, status: o.status, sentAt: o.sent_at, expectedAt: o.expected_at, pieces: l.pieces, receivedPieces: l.received_pieces, closedShort: !!l.closed_short_at })
    }
  }
  return onOrderBySku(lines)
}

/** Pieces sold per SKU (upper-cased): [sku, last 90 days, 12 months, biggest single line in 90 days, first sale date in the 12 months]. */
export interface SalesSums {
  rows: [string, number, number, number, string][]
  salesThrough: string | null
}

/** Pure: QuickBooks invoice lines (12 months) to sums per SKU. */
export function sumSales(lines: { sku: string | null; qty: number | string | null; txn_date: string }[], d90: string): SalesSums {
  const m = new Map<string, [string, number, number, number, string]>()
  let salesThrough: string | null = null
  for (const l of lines) {
    const k = (l.sku ?? '').trim().toUpperCase()
    const q = Number(l.qty) || 0
    if (!k || q <= 0) continue
    const r = m.get(k) ?? [k, 0, 0, 0, l.txn_date]
    r[2] += q
    if (l.txn_date < r[4]) r[4] = l.txn_date
    if (l.txn_date >= d90) {
      r[1] += q
      r[3] = Math.max(r[3], q)
    }
    m.set(k, r)
    if (!salesThrough || l.txn_date > salesThrough) salesThrough = l.txn_date
  }
  return { rows: [...m.values()], salesThrough }
}

// The slow part (~40,000 invoice lines, ~5 s): shared for an hour per day
// window, dropped when a QuickBooks invoice pull finishes
// (dropInvoiceLinesNotSeen). Stock, counts and purchase orders stay fresh.
async function readSales(d90: string, d365: string): Promise<SalesSums> {
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  const lines = await readAll<{ sku: string | null; qty: number | string | null; txn_date: string }>((a, b) =>
    db.from('qb_invoice_lines').select('sku, qty, txn_date').gte('txn_date', d365).order('txn_id').order('line_no').range(a, b))
  return sumSales(lines, d90)
}
const readSalesShared = sharedCache(readSales, ['reorder-sales-v2'], { tags: [CACHE_TAGS.reorderSales], revalidate: 3600 })

/** First recorded arrival per SKU (upper-cased): the earliest applied container with it. */
async function loadFirstArrivals(db: Db): Promise<Map<string, string>> {
  const ships = await readAllRows<{ id: string; applied_at: string | null }>((a, b) => db.from('shipments').select('id, applied_at').eq('status', 'applied').order('id').range(a, b))
  const when = new Map(ships.filter((s) => s.applied_at).map((s) => [s.id, s.applied_at as string]))
  const out = new Map<string, string>()
  for (const ids of chunks([...when.keys()])) {
    const lines = await readAllRows<{ id: string; shipment_id: string; sku: string }>((a, b) =>
      db.from('shipment_lines').select('id, shipment_id, sku').in('shipment_id', ids).gt('qty_received', 0).order('id').range(a, b))
    for (const l of lines) {
      const at = when.get(l.shipment_id)!
      const k = l.sku.trim().toUpperCase()
      if (!out.has(k) || at < out.get(k)!) out.set(k, at)
    }
  }
  return out
}

export async function loadReorder(db: Db, now = new Date()): Promise<{ rows: ReorderRow[]; salesThrough: string | null }> {
  const d90 = new Date(now.getTime() - 90 * 864e5).toISOString().slice(0, 10)
  const d365 = new Date(now.getTime() - 365 * 864e5).toISOString().slice(0, 10)
  const [products, sales, countedRows, { data: cats }, onOrder, firstArrival] = await Promise.all([
    readAll<{ id: string; sku: string; name: string; category_id: string | null; stock_qty: number | null; case_pieces: number | null; arrived_at: string | null }>((a, b) =>
      db.from('products').select('id, sku, name, category_id, stock_qty, case_pieces, arrived_at').eq('is_active', true).order('id').range(a, b)),
    // A failed shared read is never stored; fall back to reading directly.
    readSalesShared(d90, d365).catch(() => readSales(d90, d365)),
    // No fallback: an empty list would quietly show every counted product as "count first".
    readAll<{ product_id: string }>((a, b) => db.from('stock_count_lines').select('product_id').not('applied_at', 'is', null).not('counted_qty', 'is', null).order('id').range(a, b)),
    db.from('categories').select('id, name'),
    loadOnOrder(db),
    // Only sharpens new products' rates: without it every product uses the full year, as before.
    loadFirstArrivals(db).catch((err) => { console.error('[reorder] first arrivals', err instanceof Error ? err.message : err); return new Map<string, string>() }),
  ])
  const s90 = new Map(sales.rows.map((r) => [r[0], r[1]]))
  const s365 = new Map(sales.rows.map((r) => [r[0], r[2]]))
  const big90 = new Map(sales.rows.map((r) => [r[0], r[3]]))
  const firstSold = new Map(sales.rows.map((r) => [r[0], r[4]]))
  const salesThrough = sales.salesThrough
  const counted = new Set(countedRows.map((r) => r.product_id))
  const catName = new Map(((cats ?? []) as { id: string; name: string }[]).map((c) => [String(c.id), c.name]))
  const rows: ReorderRow[] = []
  for (const p of products) {
    const k = p.sku.trim().toUpperCase()
    const sold90 = s90.get(k) ?? 0, sold365 = s365.get(k) ?? 0
    const oo = onOrder.get(k)
    const daysOnSale = newProductDays(firstArrival.get(k) ?? null, firstSold.get(k) ?? null, now)
    const r = reorderFor({ stock: p.stock_qty, counted: counted.has(p.id), sold90, sold365, casePieces: p.case_pieces, onOrder: oo?.pieces ?? 0, daysOnSale })
    if (r.status === 'no_sales') continue
    const season = seasonOf(p.name, now)
    rows.push({
      ...r, id: p.id, sku: p.sku, name: p.name, category: catName.get(String(p.category_id)) ?? '',
      stock: p.stock_qty, casePieces: p.case_pieces, sold90, sold365, counted: counted.has(p.id),
      arrivedAt: p.arrived_at, season: season?.label ?? null, onOrder: oo?.pieces ?? 0, onOrderDue: oo?.expectedAt ?? null, daysOnSale,
      notes: [
        ...reorderNotes(season, sold90, big90.get(k) ?? 0),
        ...(daysOnSale != null ? [`new: rate over its ${daysOnSale} days on sale`] : []),
        ...[r.status === 'count_first' ? null : onOrderNote(p.stock_qty, r.ratePerDay, oo?.pieces ?? 0, oo?.expectedAt ?? null, now)].filter((x): x is string => !!x),
      ],
    })
  }
  rows.sort(compareReorder)
  return { rows, salesThrough }
}

const one = (n: number) => Math.round(n * 10) / 10

/** The purchasing download: "Reorder now", "Watch", "Count first", "How it works". Pure. */
export function reorderXlsx(rows: ReorderRow[]): Buffer {
  const wb = XLSX.utils.book_new()
  const sheet = (name: string, list: ReorderRow[], withSuggestion: boolean) => {
    const data: Record<string, string | number>[] = list.map((r) => ({
      SKU: r.sku,
      Name: r.name,
      Category: r.category,
      ...(withSuggestion ? { 'Order cases': r.suggestCases ?? '', 'Order pieces': r.suggestPieces ?? '' } : {}),
      Stock: r.stock ?? '',
      'Days left': r.daysLeft == null ? '' : Math.round(r.daysLeft),
      'Sold, 90 days': r.sold90,
      'Sold, 12 months': r.sold365,
      'Per day': one(r.ratePerDay),
      'On order': r.onOrder || '',
      'On order due': r.onOrderDue ?? '',
      'Pieces per case': r.casePieces ?? '',
      Season: r.season ?? '',
      'Last received': r.arrivedAt ? r.arrivedAt.slice(0, 10) : '',
      Notes: r.notes.join('; '),
    }))
    const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ SKU: 'Nothing here.' }])
    if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] }
    ws['!cols'] = (withSuggestion ? [14, 44, 22, 11, 12, 9, 9, 12, 14, 8, 10, 12, 14, 12, 13, 50] : [14, 44, 22, 9, 9, 12, 14, 8, 10, 12, 14, 12, 13, 50]).map((wch) => ({ wch }))
    XLSX.utils.book_append_sheet(wb, ws, name)
  }
  sheet('Reorder now', rows.filter((r) => r.status === 'reorder'), true)
  sheet('Watch', rows.filter((r) => r.status === 'watch'), false)
  sheet('Count first', rows.filter((r) => r.status === 'count_first'), false)
  const how = XLSX.utils.aoa_to_sheet([
    ['How it works'],
    [`Sales: QuickBooks invoices, in pieces. Per day = last 90 days (last 12 months for slow sellers that sold under a case in 90 days). A new product (first container before its first sale) uses only its days on sale, at least 30.`],
    [`Reorder now: stock lasts ${LEAD_DAYS + SAFETY_DAYS} days or less (${LEAD_DAYS} days to get stock on the shelf + ${SAFETY_DAYS} days safety).`],
    [`Order: enough for ${LEAD_DAYS + COVER_DAYS} days of sales (${LEAD_DAYS} until it arrives + ${COVER_DAYS} days of cover) minus stock, rounded up to whole cases.`],
    ['Watch: stock lasts up to a month longer than that.'],
    ['On order: pieces still to come on sent purchase orders (/admin/purchase-orders). Days left count them, and the order suggestion subtracts them. Drafts do not count.'],
    ['Notes: one order that was most of the 90 days\' sales (a one-off bulk buy inflates the rate), a holiday closer than the lead time, or a holiday inside the 90 days. The math is not changed; decide per product.'],
    ['Count first: stock is not known yet (never counted; 1000, 999 or 0 in Erply). Count it at /admin/count to get a suggestion.'],
    ['Not included: products with no sales in 12 months (see Slow-moving stock), and in-store register sales (not in QuickBooks invoices yet).'],
  ])
  how['!cols'] = [{ wch: 130 }]
  XLSX.utils.book_append_sheet(wb, how, 'How it works')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
