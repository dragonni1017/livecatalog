// What a QuickBooks customer has bought lately, from the invoice history pull
// (migration 0105, qb_invoices: the last 12 months of invoice headers). Used
// by /rep/customers ("gone quiet") and the rep's customer page.

import { readPages } from '@/lib/paged'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

/** Above this many customers, read every invoice instead of querying by id. */
export const BULK_IDS = 600

export interface CustomerActivity {
  /** yyyy-mm-dd of the newest invoice in the window. */
  last: string
  count: number
  totalCents: number
}

export type QuietFilter = '' | '60' | '90' | 'none'
export const QUIET_FILTERS: { key: QuietFilter; label: string }[] = [
  { key: '', label: 'All' },
  { key: '60', label: 'Gone quiet 60+ days' },
  { key: '90', label: 'Gone quiet 90+ days' },
  { key: 'none', label: 'No invoices in 12 months' },
]
export const parseQuiet = (v: string | undefined): QuietFilter => (v === '60' || v === '90' || v === 'none' ? v : '')

export function daysSince(date: string, now = new Date()): number {
  return Math.floor((now.getTime() - Date.parse(`${date}T00:00:00Z`)) / 864e5)
}

/**
 * Gone quiet = bought in the last 12 months, but nothing for N+ days.
 * "none" = no invoice at all in the 12 months.
 */
export function matchesQuiet(a: CustomerActivity | undefined, f: QuietFilter, now = new Date()): boolean {
  if (f === '') return true
  if (f === 'none') return !a || a.count === 0
  return !!a && a.count > 0 && daysSince(a.last, now) >= Number(f)
}

/** Fold invoice rows into one CustomerActivity per customer. */
export function foldInvoices(rows: { customer_list_id: string; txn_date: string; subtotal_cents: number | null }[]): Map<string, CustomerActivity> {
  const out = new Map<string, CustomerActivity>()
  for (const r of rows) {
    const cur = out.get(r.customer_list_id)
    if (!cur) out.set(r.customer_list_id, { last: r.txn_date, count: 1, totalCents: r.subtotal_cents ?? 0 })
    else {
      cur.count++
      cur.totalCents += r.subtotal_cents ?? 0
      if (r.txn_date > cur.last) cur.last = r.txn_date
    }
  }
  return out
}

/**
 * Activity for these customers. `ready` is false until an invoice pull has
 * finished once (or before migration 0105): then nothing should be called
 * quiet, because there is no history yet.
 */
export async function loadActivity(db: Db, listIds: string[]): Promise<{ ready: boolean; byId: Map<string, CustomerActivity>; pulledAt: string | null }> {
  // Ready whenever invoices from some pull exist, also while the next pull
  // runs (lib/invoice-data-state.ts): it used to blank every week.
  const { invoiceDataState } = await import('@/lib/invoice-data-state')
  const pulledAt = (await invoiceDataState(db)).asOf
  if (!pulledAt) return { ready: false, byId: new Map(), pulledAt: null }
  type Inv = { customer_list_id: string; txn_date: string; subtotal_cents: number | null }
  const ids = [...new Set(listIds)]
  const cols = 'customer_list_id, txn_date, subtotal_cents'
  let rows: Inv[]
  if (ids.length > BULK_IDS) {
    // Most of the customer list (the office pages): every invoice in a few
    // parallel pages is far quicker than dozens of id-list queries, then keep
    // the ones asked for.
    const r = await readPages<Inv>((a, b) => db.from('qb_invoices').select(cols).order('txn_id').range(a, b))
    if (r.error) throw new Error(r.error.message)
    const want = new Set(ids)
    rows = r.rows.filter((x) => want.has(x.customer_list_id))
  } else {
    // A rep's own customers: id-list queries of 200, side by side.
    const parts = await Promise.all(
      Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) =>
        readPages<Inv>((a, b) => db.from('qb_invoices').select(cols).in('customer_list_id', ids.slice(i * 200, i * 200 + 200)).order('txn_id').range(a, b), 1),
      ),
    )
    const failed = parts.find((p) => p.error)
    if (failed?.error) throw new Error(failed.error.message)
    rows = parts.flatMap((p) => p.rows)
  }
  return { ready: true, byId: foldInvoices(rows), pulledAt }
}

export const money = (cents: number) => '$' + Math.round(cents / 100).toLocaleString('en-US')
export const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
