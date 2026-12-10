// A rep's own sales numbers (rep home "Your sales"; Rep activity's 30-day
// column), from QuickBooks invoice headers (qb_invoices, 0105: date, customer,
// subtotal; pulled weekly). Customers count by their CURRENT rep: QuickBooks
// keeps no rep per invoice, so a customer who changed reps brings their
// history along. Dates are calendar days in Los Angeles.

import type { getAdminClient } from '@/lib/supabase'
import { readPages } from '@/lib/paged'
import { todayPacific } from '@/lib/collections'

type Db = ReturnType<typeof getAdminClient>

export interface InvoiceRow { customer_list_id: string; txn_date: string; subtotal_cents: number | null }

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10)

export interface Mover { listId: string; name: string; recentCents: number; earlierCents: number; changeCents: number }

export interface RepSales {
  /** yyyy-mm-dd "today" in Los Angeles. */
  today: string
  monthToDateCents: number
  /** Same days of last month (1st through today's day, clamped to its length). */
  lastMonthSameDaysCents: number
  last30Cents: number
  prior30Cents: number
  total12Cents: number
  top: { listId: string; name: string; cents: number }[]
  risers: Mover[]
  drops: Mover[]
}

/** All the numbers from the rep's customers' invoices. Pure. */
export function repSales(
  invoices: InvoiceRow[],
  names: Map<string, string>,
  now = new Date(),
  opts: { top?: number; movers?: number } = {},
): RepSales {
  const today = todayPacific(now)
  const [y, m, d] = today.split('-').map(Number)
  const monthStart = `${today.slice(0, 7)}-01`
  const prevMonth = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`
  const prevMonthDays = new Date(Date.UTC(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1, 0)).getUTCDate()
  const prevMonthEnd = `${prevMonth}-${String(Math.min(d, prevMonthDays)).padStart(2, '0')}`
  const from30 = shift(today, -29)
  const from60 = shift(today, -59)
  const from90 = shift(today, -89)
  const from180 = shift(today, -179)

  let monthToDateCents = 0, lastMonthSameDaysCents = 0, last30Cents = 0, prior30Cents = 0, total12Cents = 0
  const recent = new Map<string, number>()
  const earlier = new Map<string, number>()
  for (const i of invoices) {
    const c = i.subtotal_cents ?? 0
    const t = i.txn_date
    if (t > today) continue
    total12Cents += c
    if (t >= monthStart) monthToDateCents += c
    if (t >= `${prevMonth}-01` && t <= prevMonthEnd) lastMonthSameDaysCents += c
    if (t >= from30) last30Cents += c
    else if (t >= from60) prior30Cents += c
    if (t >= from90) recent.set(i.customer_list_id, (recent.get(i.customer_list_id) ?? 0) + c)
    else if (t >= from180) earlier.set(i.customer_list_id, (earlier.get(i.customer_list_id) ?? 0) + c)
  }
  const name = (id: string) => names.get(id) ?? id
  const top = [...recent.entries()]
    .filter(([, cents]) => cents > 0)
    .sort((a, b) => b[1] - a[1] || name(a[0]).localeCompare(name(b[0])))
    .slice(0, opts.top ?? 5)
    .map(([listId, cents]) => ({ listId, name: name(listId), cents }))
  const movers: Mover[] = [...new Set([...recent.keys(), ...earlier.keys()])].map((listId) => {
    const r = recent.get(listId) ?? 0
    const e = earlier.get(listId) ?? 0
    return { listId, name: name(listId), recentCents: r, earlierCents: e, changeCents: r - e }
  })
  const n = opts.movers ?? 3
  return {
    today,
    monthToDateCents,
    lastMonthSameDaysCents,
    last30Cents,
    prior30Cents,
    total12Cents,
    top,
    risers: movers.filter((x) => x.changeCents > 0).sort((a, b) => b.changeCents - a.changeCents).slice(0, n),
    drops: movers.filter((x) => x.changeCents < 0).sort((a, b) => a.changeCents - b.changeCents).slice(0, n),
  }
}

/** These customers' invoices (12-month window as pulled). null before 0105 or on error. */
export async function loadInvoices(db: Db, listIds: string[]): Promise<InvoiceRow[] | null> {
  const ids = [...new Set(listIds)]
  const rows: InvoiceRow[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const r = await readPages<InvoiceRow>((a, b) =>
      db.from('qb_invoices').select('customer_list_id, txn_date, subtotal_cents').in('customer_list_id', ids.slice(i, i + 200)).order('txn_id').range(a, b),
    )
    if (r.error) return null
    rows.push(...r.rows)
  }
  return rows
}

/** When the invoices were last pulled (for "as of"). null if unknown. */
export async function invoicesAsOf(db: Db): Promise<string | null> {
  const { data, error } = await db.from('qb_invoice_pull_state').select('completed_at').eq('id', 1).maybeSingle()
  return error ? null : ((data as { completed_at?: string | null } | null)?.completed_at ?? null)
}

/** Sum of the last 30 days per customer (Rep activity's column). Pure. */
export function last30ByCustomer(invoices: InvoiceRow[], now = new Date()): Map<string, number> {
  const today = todayPacific(now)
  const from30 = shift(today, -29)
  const out = new Map<string, number>()
  for (const i of invoices) {
    if (i.txn_date < from30 || i.txn_date > today) continue
    out.set(i.customer_list_id, (out.get(i.customer_list_id) ?? 0) + (i.subtotal_cents ?? 0))
  }
  return out
}
