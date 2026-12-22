import * as XLSX from 'xlsx'
import type { getAdminClient } from '@/lib/supabase'
import { compareReorder, COVER_DAYS, LEAD_DAYS, reorderFor, SAFETY_DAYS, type ReorderResult } from '@/lib/reorder'
import { seasonOf, type SeasonInfo } from '@/lib/seasons'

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
  /** Why a number may mislead (reorderNotes). */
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

export async function loadReorder(db: Db, now = new Date()): Promise<{ rows: ReorderRow[]; salesThrough: string | null }> {
  const d90 = new Date(now.getTime() - 90 * 864e5).toISOString().slice(0, 10)
  const d365 = new Date(now.getTime() - 365 * 864e5).toISOString().slice(0, 10)
  const [products, lines, countedRows, { data: cats }] = await Promise.all([
    readAll<{ id: string; sku: string; name: string; category_id: string | null; stock_qty: number | null; case_pieces: number | null; arrived_at: string | null }>((a, b) =>
      db.from('products').select('id, sku, name, category_id, stock_qty, case_pieces, arrived_at').eq('is_active', true).order('id').range(a, b)),
    readAll<{ sku: string | null; qty: number | string | null; txn_date: string }>((a, b) =>
      db.from('qb_invoice_lines').select('sku, qty, txn_date').gte('txn_date', d365).order('txn_id').order('line_no').range(a, b)),
    readAll<{ product_id: string }>((a, b) => db.from('stock_count_lines').select('product_id').not('applied_at', 'is', null).not('counted_qty', 'is', null).order('id').range(a, b)).catch(() => []),
    db.from('categories').select('id, name'),
  ])
  const s90 = new Map<string, number>(), s365 = new Map<string, number>(), big90 = new Map<string, number>()
  let salesThrough: string | null = null
  for (const l of lines) {
    const k = (l.sku ?? '').trim().toUpperCase()
    const q = Number(l.qty) || 0
    if (!k || q <= 0) continue
    s365.set(k, (s365.get(k) ?? 0) + q)
    if (l.txn_date >= d90) {
      s90.set(k, (s90.get(k) ?? 0) + q)
      big90.set(k, Math.max(big90.get(k) ?? 0, q))
    }
    if (!salesThrough || l.txn_date > salesThrough) salesThrough = l.txn_date
  }
  const counted = new Set(countedRows.map((r) => r.product_id))
  const catName = new Map(((cats ?? []) as { id: string; name: string }[]).map((c) => [String(c.id), c.name]))
  const rows: ReorderRow[] = []
  for (const p of products) {
    const k = p.sku.trim().toUpperCase()
    const sold90 = s90.get(k) ?? 0, sold365 = s365.get(k) ?? 0
    const r = reorderFor({ stock: p.stock_qty, counted: counted.has(p.id), sold90, sold365, casePieces: p.case_pieces })
    if (r.status === 'no_sales') continue
    const season = seasonOf(p.name, now)
    rows.push({
      ...r, id: p.id, sku: p.sku, name: p.name, category: catName.get(String(p.category_id)) ?? '',
      stock: p.stock_qty, casePieces: p.case_pieces, sold90, sold365, counted: counted.has(p.id),
      arrivedAt: p.arrived_at, season: season?.label ?? null, notes: reorderNotes(season, sold90, big90.get(k) ?? 0),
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
      'Pieces per case': r.casePieces ?? '',
      Season: r.season ?? '',
      'Last received': r.arrivedAt ? r.arrivedAt.slice(0, 10) : '',
      Notes: r.notes.join('; '),
    }))
    const ws = XLSX.utils.json_to_sheet(data.length ? data : [{ SKU: 'Nothing here.' }])
    if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] }
    ws['!cols'] = (withSuggestion ? [14, 44, 22, 11, 12, 9, 9, 12, 14, 8, 14, 12, 13, 50] : [14, 44, 22, 9, 9, 12, 14, 8, 14, 12, 13, 50]).map((wch) => ({ wch }))
    XLSX.utils.book_append_sheet(wb, ws, name)
  }
  sheet('Reorder now', rows.filter((r) => r.status === 'reorder'), true)
  sheet('Watch', rows.filter((r) => r.status === 'watch'), false)
  sheet('Count first', rows.filter((r) => r.status === 'count_first'), false)
  const how = XLSX.utils.aoa_to_sheet([
    ['How it works'],
    [`Sales: QuickBooks invoices, in pieces. Per day = last 90 days (last 12 months for slow sellers that sold under a case in 90 days).`],
    [`Reorder now: stock lasts ${LEAD_DAYS + SAFETY_DAYS} days or less (${LEAD_DAYS} days to get stock on the shelf + ${SAFETY_DAYS} days safety).`],
    [`Order: enough for ${LEAD_DAYS + COVER_DAYS} days of sales (${LEAD_DAYS} until it arrives + ${COVER_DAYS} days of cover) minus stock, rounded up to whole cases.`],
    ['Watch: stock lasts up to a month longer than that.'],
    ['Notes: one order that was most of the 90 days\' sales (a one-off bulk buy inflates the rate), a holiday closer than the lead time, or a holiday inside the 90 days. The math is not changed; decide per product.'],
    ['Count first: stock is not known yet (never counted; 1000, 999 or 0 in Erply). Count it at /admin/count to get a suggestion.'],
    ['Not included: products with no sales in 12 months (see Slow-moving stock), and in-store register sales (not in QuickBooks invoices yet).'],
  ])
  how['!cols'] = [{ wch: 130 }]
  XLSX.utils.book_append_sheet(wb, how, 'How it works')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
