// What a QuickBooks customer has bought lately, from the invoice history pull
// (migration 0105, qb_invoices: the last 12 months of invoice headers). Used
// by /rep/customers ("gone quiet") and the rep's customer page.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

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
  const { data: state, error } = await db.from('qb_invoice_pull_state').select('completed_at').eq('id', 1).maybeSingle()
  const pulledAt: string | null = state?.completed_at ?? null
  if (error || !pulledAt) return { ready: false, byId: new Map(), pulledAt: null }
  const rows: { customer_list_id: string; txn_date: string; subtotal_cents: number | null }[] = []
  const ids = [...new Set(listIds)]
  for (let i = 0; i < ids.length; i += 200) {
    for (let from = 0; ; from += 1000) {
      const { data, error: e } = await db
        .from('qb_invoices')
        .select('customer_list_id, txn_date, subtotal_cents')
        .in('customer_list_id', ids.slice(i, i + 200))
        .order('txn_id')
        .range(from, from + 999)
      if (e) throw new Error(e.message)
      rows.push(...(data ?? []))
      if ((data ?? []).length < 1000) break
    }
  }
  return { ready: true, byId: foldInvoices(rows), pulledAt }
}

export const money = (cents: number) => '$' + Math.round(cents / 100).toLocaleString('en-US')
export const shortDate = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
