// Rep activity for the office (/admin/rep-activity): per rep, their
// customers, who has gone quiet and whether anyone called them, the rep's own
// calls, and their open saved orders. Read-only; built from the same data the
// reps' own pages use (lib/customer-reps.ts, lib/customer-activity.ts,
// lib/followups.ts, lib/saved-orders-db.ts).

import type { getAdminClient } from '@/lib/supabase'
import { loadCustomerReps } from '@/lib/customer-reps'
import { loadActivity, matchesQuiet, type CustomerActivity } from '@/lib/customer-activity'
import { calledWithin, loadLatestFollowups, RECENT_DAYS, type Followup } from '@/lib/followups'
import { listSaved } from '@/lib/saved-orders-db'
import { loadRepAccounts } from '@/lib/rep-accounts'
import { readPages } from '@/lib/paged'
import { loadDue } from '@/lib/due-to-reorder'
import { last30ByCustomer, type InvoiceRow } from '@/lib/rep-sales'
import { todayPacific } from '@/lib/collections'

type Db = ReturnType<typeof getAdminClient>

export const CALL_WINDOW_DAYS = 30
export const WEEK_DAYS = 7
export type QuietDays = 60 | 90

export interface RepRow {
  rep: string
  /** Has a rep login (app_metadata.role = 'rep'); false = customers point at an address with no login. */
  hasLogin: boolean
  customers: number
  /** Customers with a QuickBooks invoice in the last 12 months. */
  bought: number
  quiet: number
  /** Of the quiet ones: anyone logged a call to them in the last RECENT_DAYS. */
  quietCalled: number
  /** Customers with regular items due to reorder (lib/due-to-reorder.ts). */
  dueCustomers: number
  /** Invoiced (QuickBooks subtotals) to their customers in the last 30 days. */
  sales30Cents: number
  callsWeek: number
  calls30: number
  willOrder30: number
  lastCall: string | null
  openSaved: number
  oldestSaved: string | null
}

export interface RepActivityInput {
  customers: { listId: string; rep: string | null }[]
  activity: Map<string, CustomerActivity>
  /** Calls in the last CALL_WINDOW_DAYS, any customer. */
  calls: Pick<Followup, 'qb_customer_list_id' | 'outcome' | 'logged_by' | 'logged_at'>[]
  /** Latest call per customer (any age), for "quiet, called recently". */
  latestCall: Map<string, Pick<Followup, 'logged_at'>>
  /** Open (not submitted) saved orders saved by reps. */
  saved: { owner_email: string; updated_at: string }[]
  repLogins: string[]
  /** Due items per customer (count); missing = none. */
  dueCount?: Map<string, number>
  /** Invoiced in the last 30 days per customer (lib/rep-sales.ts). */
  sales30?: Map<string, number>
  quietDays: QuietDays
  now?: Date
}

const blank = (rep: string, hasLogin: boolean): RepRow => ({
  rep, hasLogin, customers: 0, bought: 0, quiet: 0, quietCalled: 0, dueCustomers: 0, sales30Cents: 0, callsWeek: 0, calls30: 0, willOrder30: 0, lastCall: null, openSaved: 0, oldestSaved: null,
})

/**
 * One row per rep (every rep login, plus any address customers point at),
 * most customers first, and the count of customers with no rep. Pure.
 */
export function repActivity(input: RepActivityInput): { rows: RepRow[]; unassigned: number; unassignedQuiet: number } {
  const now = input.now ?? new Date()
  const logins = new Set(input.repLogins.map((e) => e.toLowerCase()))
  const rows = new Map<string, RepRow>()
  const row = (email: string) => {
    const k = email.toLowerCase()
    let r = rows.get(k)
    if (!r) rows.set(k, (r = blank(k, logins.has(k))))
    return r
  }
  for (const e of logins) row(e)

  let unassigned = 0
  let unassignedQuiet = 0
  const quietFilter = String(input.quietDays) as '60' | '90'
  for (const c of input.customers) {
    const a = input.activity.get(c.listId)
    const quiet = matchesQuiet(a, quietFilter, now)
    if (!c.rep) {
      unassigned++
      if (quiet) unassignedQuiet++
      continue
    }
    const r = row(c.rep)
    r.customers++
    if (a && a.count > 0) r.bought++
    if ((input.dueCount?.get(c.listId) ?? 0) > 0) r.dueCustomers++
    r.sales30Cents += input.sales30?.get(c.listId) ?? 0
    if (quiet) {
      r.quiet++
      const last = input.latestCall.get(c.listId)
      if (last && calledWithin(last as Followup, RECENT_DAYS, now)) r.quietCalled++
    }
  }

  const weekAgo = now.getTime() - WEEK_DAYS * 864e5
  const windowAgo = now.getTime() - CALL_WINDOW_DAYS * 864e5
  for (const call of input.calls) {
    if (!call.logged_by) continue
    const t = Date.parse(call.logged_at)
    if (!(t >= windowAgo)) continue
    const r = row(call.logged_by)
    r.calls30++
    if (t >= weekAgo) r.callsWeek++
    if (call.outcome === 'will_order') r.willOrder30++
    if (!r.lastCall || call.logged_at > r.lastCall) r.lastCall = call.logged_at
  }

  for (const s of input.saved) {
    const r = row(s.owner_email)
    r.openSaved++
    if (!r.oldestSaved || s.updated_at < r.oldestSaved) r.oldestSaved = s.updated_at
  }

  const sorted = [...rows.values()].sort((a, b) => b.customers - a.customers || b.calls30 - a.calls30 || a.rep.localeCompare(b.rep))
  return { rows: sorted, unassigned, unassignedQuiet }
}

export interface RepActivityData {
  rows: RepRow[]
  unassigned: number
  unassignedQuiet: number
  /** Invoice history pulled (0105); without it there's no "bought" / "quiet". */
  invoicesReady: boolean
  /** Calls table there (0107). */
  callsReady: boolean
  /** Saved orders table there (0102). */
  savedReady: boolean
  /** Reorder rhythms there (0115). */
  dueReady: boolean
}

/** Everything the page needs. Throws only if the customer list can't be read. */
export async function loadRepActivity(db: Db, quietDays: QuietDays, now = new Date()): Promise<RepActivityData> {
  const { customers } = await loadCustomerReps(db)
  const [activity, repAccounts] = await Promise.all([
    loadActivity(db, customers.map((c) => c.listId)).catch(() => ({ ready: false, byId: new Map<string, CustomerActivity>(), pulledAt: null })),
    loadRepAccounts(db).catch(() => []),
  ])
  const since = new Date(now.getTime() - CALL_WINDOW_DAYS * 864e5).toISOString()
  const quietIds = customers.filter((c) => c.rep && matchesQuiet(activity.byId.get(c.listId), String(quietDays) as '60' | '90', now)).map((c) => c.listId)
  const repIds = customers.filter((c) => c.rep).map((c) => c.listId)
  // Last 30 days of invoices, all customers: a small read (~1 month).
  const since30 = new Date(Date.parse(`${todayPacific(now)}T00:00:00Z`) - 29 * 864e5).toISOString().slice(0, 10)
  const [calls, latest, saved, due, recentInvoices] = await Promise.all([
    readPages<Followup>((a, b) => db.from('customer_followups').select('id, qb_customer_list_id, outcome, note, logged_by, logged_at').gte('logged_at', since).order('logged_at', { ascending: false }).order('id').range(a, b)),
    loadLatestFollowups(db, quietIds),
    listSaved(db, null, { role: 'rep', limit: 1000 }).then((rows) => ({ ok: true as const, rows })).catch(() => ({ ok: false as const, rows: [] })),
    loadDue(db, repIds, now),
    readPages<InvoiceRow>((a, b) => db.from('qb_invoices').select('customer_list_id, txn_date, subtotal_cents').gte('txn_date', since30).order('txn_id').range(a, b)),
  ])
  const { rows, unassigned, unassignedQuiet } = repActivity({
    customers: customers.map((c) => ({ listId: c.listId, rep: c.rep })),
    activity: activity.byId,
    calls: calls.error ? [] : calls.rows,
    latestCall: latest.byId,
    saved: saved.rows,
    repLogins: repAccounts.map((r) => r.email),
    dueCount: new Map([...due.byCustomer].map(([id, items]) => [id, items.length])),
    sales30: recentInvoices.error ? undefined : last30ByCustomer(recentInvoices.rows, now),
    quietDays,
    now,
  })
  return { rows, unassigned, unassignedQuiet, invoicesReady: activity.ready, callsReady: !calls.error, savedReady: saved.ok, dueReady: due.ready }
}
