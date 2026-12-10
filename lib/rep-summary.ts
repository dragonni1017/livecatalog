// The rep home page's summary (/rep): the rep's own customers, who has gone
// quiet, calls this week, open saved orders, suggestions waiting on the
// office, and the next quiet customers worth a call. Every part is the rep's
// own data only, and each part that can't load (or predates its migration)
// is just left out.
import { loadCustomerReps } from '@/lib/customer-reps'
import { daysSince, loadActivity, matchesQuiet, type CustomerActivity } from '@/lib/customer-activity'
import { calledWithin, loadLatestFollowups, RECENT_DAYS } from '@/lib/followups'
import { getAdminClient } from '@/lib/supabase'
import { listActiveRepEmails } from '@/lib/reps'
import { loadQbRepNames } from '@/lib/qb-sales-reps'
import { codeSummaries, loadRepCodeAnswers, repCodeQuestions, type RepCodeAnswer, type RepCodeQuestion } from '@/lib/rep-code-questions'
import { dueCustomers, loadDue } from '@/lib/due-to-reorder'
import { invoicesAsOf, loadInvoices, repSales, type RepSales } from '@/lib/rep-sales'

type Db = ReturnType<typeof getAdminClient>

export interface CallNext {
  listId: string
  name: string
  last: string
  days: number
  totalCents: number
  phone: string | null
}

export interface RepSummary {
  customers: number
  /** null until the invoice history has been pulled once. */
  quiet: { q60: number; q90: number; cents60: number } | null
  callsThisWeek: number | null
  savedOrders: number | null
  suggestionsWaiting: number | null
  callNext: CallNext[]
  /** "Your sales" from QuickBooks invoices (lib/rep-sales.ts); null before the first pull. */
  sales: (RepSales & { asOf: string | null }) | null
  /** Customers with regular items due to reorder (lib/due-to-reorder.ts); null before 0115. */
  due: { customers: { listId: string; name: string; count: number; top: string[] }[]; totalCustomers: number } | null
  /** "Is this Rep code you?" (migration 0109); null before it or if it can't load. */
  codes: { questions: RepCodeQuestion[]; waiting: RepCodeAnswer[] } | null
}

/** Pure: who to call next. Quiet 60+ days, not called in RECENT_DAYS, biggest 12-month buyers first. */
export function pickCallNext(
  customers: { listId: string; companyName: string | null; fullName: string; phone: string | null }[],
  activity: Map<string, CustomerActivity>,
  calledRecently: (listId: string) => boolean,
  limit = 5,
  now = new Date(),
): CallNext[] {
  return customers
    .filter((c) => matchesQuiet(activity.get(c.listId), '60', now) && !calledRecently(c.listId))
    .map((c) => {
      const a = activity.get(c.listId)!
      return { listId: c.listId, name: c.companyName || c.fullName, last: a.last, days: daysSince(a.last, now), totalCents: a.totalCents, phone: c.phone }
    })
    .sort((x, y) => y.totalCents - x.totalCents)
    .slice(0, limit)
}

// A HEAD count hides a failure as { error: null, count: null } (CLAUDE.md), so
// a null count is "unknown", never 0.
const countOrNull = async (q: PromiseLike<{ count: number | null; error: unknown }>) => {
  const { count, error } = await q
  return error || count == null ? null : count
}

export async function loadRepSummary(db: Db, me: string, userId: string, now = new Date()): Promise<RepSummary> {
  const data = await loadCustomerReps(db)
  const mine = data.customers.filter((c) => c.rep === me)
  const ids = mine.map((c) => c.listId)
  const weekAgo = new Date(now.getTime() - 7 * 864e5).toISOString()
  const [activity, calls, callsThisWeek, savedOrders, suggestionsWaiting, codes, dueData, invoices, asOf] = await Promise.all([
    ids.length ? loadActivity(db, ids).catch(() => null) : Promise.resolve(null),
    ids.length ? loadLatestFollowups(db, ids) : Promise.resolve({ available: false, byId: new Map() }),
    countOrNull(db.from('customer_followups').select('id', { count: 'exact', head: true }).eq('logged_by', me).gte('logged_at', weekAgo)),
    countOrNull(db.from('saved_orders').select('id', { count: 'exact', head: true }).eq('owner_user_id', userId).is('submitted_at', null)),
    countOrNull(db.from('customer_info_suggestions').select('id', { count: 'exact', head: true }).eq('suggested_by', me).eq('status', 'open')),
    loadCodeQuestions(db, me, data).catch((err) => { console.error('[rep] code questions:', err instanceof Error ? err.message : err); return null }),
    ids.length ? loadDue(db, ids, now) : Promise.resolve(null),
    ids.length ? loadInvoices(db, ids).catch(() => null) : Promise.resolve(null),
    ids.length ? invoicesAsOf(db) : Promise.resolve(null),
  ])
  let quiet: RepSummary['quiet'] = null
  let callNext: CallNext[] = []
  if (activity?.ready) {
    const q60 = mine.filter((c) => matchesQuiet(activity.byId.get(c.listId), '60', now))
    quiet = {
      q60: q60.length,
      q90: mine.filter((c) => matchesQuiet(activity.byId.get(c.listId), '90', now)).length,
      cents60: q60.reduce((s, c) => s + (activity.byId.get(c.listId)?.totalCents ?? 0), 0),
    }
    callNext = pickCallNext(mine, activity.byId, (id) => calledWithin(calls.byId.get(id), RECENT_DAYS, now), 5, now)
  }
  const due: RepSummary['due'] = dueData?.ready
    ? { customers: dueCustomers(mine, dueData.byCustomer, 10), totalCustomers: mine.filter((c) => (dueData.byCustomer.get(c.listId)?.length ?? 0) > 0).length }
    : null
  const names = new Map(mine.map((c) => [c.listId, c.companyName || c.fullName]))
  const sales: RepSummary['sales'] = invoices && invoices.length > 0 ? { ...repSales(invoices, names, now), asOf } : null
  return { customers: mine.length, quiet, callsThisWeek, savedOrders, suggestionsWaiting, callNext, sales, due, codes }
}

// Unmatched QuickBooks Rep codes that could be this rep, and their yes answers
// still waiting on the office (lib/rep-code-questions.ts).
async function loadCodeQuestions(db: Db, me: string, data: Awaited<ReturnType<typeof loadCustomerReps>>): Promise<RepSummary['codes']> {
  if (data.migrationMissing) return null
  const [answers, reps, qb] = await Promise.all([loadRepCodeAnswers(db, { rep: me }), listActiveRepEmails(db), loadQbRepNames(db)])
  if (!answers.available) return null
  const questions = repCodeQuestions({
    me,
    reps,
    codes: codeSummaries(data.customers),
    mapped: data.ctx.initialsMap,
    qbNames: new Map([...qb.byCode].map(([k, v]) => [k, v.name])),
    answered: new Set(answers.answers.map((a) => a.code)),
  })
  const waiting = answers.answers.filter((a) => a.answer === 'yes' && !a.decision && !data.ctx.initialsMap.has(a.code))
  return { questions, waiting }
}
