// Did the follow-up calls work? (/admin/call-results) For each logged call
// (migration 0107), the customer's next QuickBooks invoice (migration 0105)
// dated from the call's day to WINDOW_DAYS after. A call younger than the
// window with no invoice yet is "waiting", not a miss. Invoices arrive with
// the weekly pull, so the newest calls show as waiting until then.
import type { Followup, Outcome } from '@/lib/followups'
import { readPages } from '@/lib/paged'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const WINDOW_DAYS = 30

export interface Invoice { txn_date: string; subtotal_cents: number | null }

export interface CallResult {
  call: Followup
  /** First invoice in the window, with the total of all invoices in it. */
  won: { firstDate: string; cents: number } | null
  waiting: boolean
}

export interface Tally {
  calls: number
  customers: number
  won: number
  wonCents: number
  waiting: number
  /** won / (calls - waiting), or null when nothing is decided yet. */
  rate: number | null
}

const day = (iso: string) => iso.slice(0, 10)
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10)

export function resultsFor(calls: Followup[], invoices: Map<string, Invoice[]>, now = new Date(), windowDays = WINDOW_DAYS): CallResult[] {
  const today = now.toISOString().slice(0, 10)
  return calls.map((call) => {
    const from = day(call.logged_at)
    const to = plusDays(from, windowDays)
    const inWindow = (invoices.get(call.qb_customer_list_id) ?? []).filter((i) => i.txn_date >= from && i.txn_date <= to).sort((a, b) => a.txn_date.localeCompare(b.txn_date))
    const won = inWindow.length ? { firstDate: inWindow[0].txn_date, cents: inWindow.reduce((s, i) => s + (i.subtotal_cents ?? 0), 0) } : null
    return { call, won, waiting: !won && to > today }
  })
}

export function tally(rs: CallResult[]): Tally {
  const won = rs.filter((r) => r.won).length
  const waiting = rs.filter((r) => r.waiting).length
  const decided = rs.length - waiting
  return {
    calls: rs.length,
    customers: new Set(rs.map((r) => r.call.qb_customer_list_id)).size,
    won,
    wonCents: rs.reduce((s, r) => s + (r.won?.cents ?? 0), 0),
    waiting,
    rate: decided > 0 ? won / decided : null,
  }
}

export function tallyBy<K extends string>(rs: CallResult[], key: (r: CallResult) => K): [K, Tally][] {
  const groups = new Map<K, CallResult[]>()
  for (const r of rs) { const k = key(r); groups.set(k, [...(groups.get(k) ?? []), r]) }
  return [...groups].map(([k, g]) => [k, tally(g)] as [K, Tally]).sort((a, b) => b[1].calls - a[1].calls)
}

/** Calls since `sinceIso`, newest first, and the invoices of the customers called. Null before migration 0107. */
export async function loadCallData(db: Db, sinceIso: string): Promise<{ calls: Followup[]; invoices: Map<string, Invoice[]>; names: Map<string, string> } | null> {
  const c = await readPages<Followup>((a, b) => db.from('customer_followups').select('id, qb_customer_list_id, outcome, note, logged_by, logged_at').gte('logged_at', sinceIso).order('logged_at', { ascending: false }).order('id').range(a, b))
  if (c.error) return null
  const ids = [...new Set(c.rows.map((r) => r.qb_customer_list_id))]
  const invoices = new Map<string, Invoice[]>()
  const names = new Map<string, string>()
  await Promise.all(
    Array.from({ length: Math.ceil(ids.length / 200) }, async (_, i) => {
      const chunk = ids.slice(i * 200, i * 200 + 200)
      const [inv, dir] = await Promise.all([
        readPages<Invoice & { customer_list_id: string }>((a, b) => db.from('qb_invoices').select('customer_list_id, txn_date, subtotal_cents').in('customer_list_id', chunk).order('txn_id').range(a, b), 1),
        db.from('qb_customer_directory').select('qb_customer_list_id, full_name, company_name').in('qb_customer_list_id', chunk),
      ])
      for (const r of inv.rows) invoices.set(r.customer_list_id, [...(invoices.get(r.customer_list_id) ?? []), r])
      for (const d of (dir.data ?? []) as { qb_customer_list_id: string; full_name: string; company_name: string | null }[]) names.set(d.qb_customer_list_id, d.company_name || d.full_name)
    }),
  )
  return { calls: c.rows, invoices, names }
}

export type { Outcome }
