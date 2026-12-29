import type { getAdminClient } from '@/lib/supabase'
import { countWaitingAccounts } from '@/lib/account-approvals-load'
import { loadDbUsage, type DbUsage } from '@/lib/db-usage'
import { summarizeWaiting, type WaitingSummary } from '@/lib/order-age'
import { loadHiddenSearchDemand } from '@/lib/hidden-search-demand-load'
import { lastSeen, queueAge, type QueueAge } from '@/lib/queue-age'
import { jobHealth, loadJobHealthInputs, type JobHealth } from '@/lib/job-health'
import { loadSetupInputs, setupSteps, type SetupStep } from '@/lib/setup-steps'
import { countRecentUnresolved } from '@/lib/error-log-db'
import { waitingIds } from '@/lib/manager-approval'
import { buildWaiting, loadWaitingInputs, type WaitingItem } from '@/lib/waiting-on-people'

type Db = ReturnType<typeof getAdminClient>

// Everything the admin dashboard (app/admin/page.tsx) counts. The parts are
// independent, so they run at the same time (they used to run one after
// another: ~4 s), and each has its own fallback: one failing part hides its
// own card instead of blanking every count after it.

export interface DashboardData {
  dbUsage: DbUsage | null
  pricesForErply: number
  namesToReview: number
  namesAge: QueueAge | null
  descriptionsToReview: number
  descriptionsAge: QueueAge | null
  caseCountsToReview: number
  caseCountsAge: QueueAge | null
  hiddenSearched: { products: number; searches: number; last: string | null }
  pricesToReview: number
  pricesAge: QueueAge | null
  qbChangesToReview: number
  qbChangesAge: QueueAge | null
  waiting: WaitingSummary | null
  qbPending: number
  creditPending: number
  certPending: number
  returnsWaiting: number
  returnsNeedCredit: number
  accountsWaiting: number
  repCodeClaims: number
  managerWaiting: number
  jobs: JobHealth[]
  serverErrors: number
  steps: SetupStep[]
  emailFailed: number
  emailFallback: number
  stagedShipments: number
  countsToApply: number
  fakeStock: number | null
  /** "Waiting on others": steps for the warehouse, purchasing and quotes (lib/waiting-on-people.ts). */
  waitingOnPeople: WaitingItem[]
}

/** A review queue: pending count and how long it has sat. Error (e.g. table not there yet) = hidden card. */
async function queue(db: Db, table: string, at: 'created_at' | 'detected_at', nowIso: string): Promise<{ n: number; age: QueueAge | null }> {
  const { data, error } = await db.from(table).select(`id, ${at}`).eq('status', 'pending')
  if (error) return { n: 0, age: null }
  const rows = (data ?? []) as unknown as Record<string, string>[]
  return { n: rows.length, age: queueAge(rows.map((r) => r[at]), nowIso) }
}

/** The dashboard's parts, by name: run together by loadDashboard, timed one by one by scripts. */
export function dashboardParts(db: Db, now: Date = new Date()) {
  const nowIso = now.toISOString()
  return {
    // Database size vs the Supabase plan (migration 0106); null before it's applied.
    dbUsage: () => loadDbUsage(db),
    // Held prices (0068) still waiting to be typed into Erply; each clears itself once Erply matches.
    pricesForErply: async () => {
      const { data, error } = await db.from('products').select('id').not('held_price_cents', 'is', null)
      return error ? 0 : data?.length ?? 0
    },
    // Review queues (0070, 0071, 0072, 0082, 0085).
    names: () => queue(db, 'name_review_items', 'created_at', nowIso),
    descriptions: () => queue(db, 'description_review_items', 'created_at', nowIso),
    caseCounts: () => queue(db, 'case_count_review_items', 'created_at', nowIso),
    prices: () => queue(db, 'price_review_items', 'created_at', nowIso),
    qbChanges: () => queue(db, 'qb_change_review_items', 'detected_at', nowIso),
    // Hidden products customers searched for by exact SKU/barcode (null on error hides the card).
    hiddenSearched: async () => {
      const demand = await loadHiddenSearchDemand(db)
      return demand
        ? { products: demand.length, searches: demand.reduce((n, r) => n + r.times, 0), last: lastSeen(demand.map((r) => r.lastSearched), nowIso) }
        : { products: 0, searches: 0, last: null }
    },
    // Quote requests still waiting for a first response (order follow-up part 3).
    waiting: async () => {
      const { data, error } = await db.from('order_requests').select('status, dismissed_at, created_at, subtotal_cents').eq('status', 'new').is('dismissed_at', null)
      return error ? null : summarizeWaiting(data ?? [], nowIso)
    },
    // Approved (Converted) over an hour ago and still not keyed into
    // QuickBooks: the Web Connector keys them every 15 minutes, so these are
    // stuck. Unreviewed requests are not counted here: they're "Needs
    // follow-up" (they were counted in both until 2026-12-23, 38 at the time).
    // Not a HEAD count: a HEAD response has no body to read an error from, so
    // a failure would read as 0 (CLAUDE.md).
    qbPending: async () => {
      const hourAgo = new Date(now.getTime() - 3_600_000).toISOString()
      const { count, error } = await db.from('order_requests').select('id', { count: 'exact' })
        .eq('status', 'converted').eq('entered_in_qb', false).is('dismissed_at', null)
        .or(`status_changed_at.lt.${hourAgo},status_changed_at.is.null`).limit(1)
      return error ? 0 : count ?? 0
    },
    creditPending: async () => (await db.from('credit_applications').select('id').eq('status', 'pending')).data?.length ?? 0,
    certPending: async () => (await db.from('resale_certificates').select('id').eq('status', 'pending').is('replaced_at', null)).data?.length ?? 0,
    // Return requests (migration 0091). Missing table = 0, no error.
    returns: async () => {
      const { data } = await db.from('return_requests').select('status, credit_issued_at').in('status', ['requested', 'approved']).is('credit_issued_at', null)
      const rows = data ?? []
      return { waiting: rows.filter((r) => r.status === 'requested').length, needCredit: rows.filter((r) => r.status === 'approved').length }
    },
    // Sign-ups with no customer profile: they see no prices while "prices
    // only for approved customers" is on (lib/account-approvals.ts).
    accountsWaiting: () => countWaitingAccounts(db),
    // Reps saying a QuickBooks Rep code is theirs, waiting on the office (0109). Missing table = 0.
    repCodeClaims: async () => {
      const { data } = await db.from('rep_code_answers').select('code').eq('answer', 'yes').is('decision', null).limit(500)
      return new Set((data ?? []).map((r: { code: string }) => r.code)).size
    },
    // Rep custom prices waiting for approval (0112). Before 0112: 0.
    managerWaiting: async () => (await waitingIds(db)).length,
    // Background jobs: when each last ran and whether it worked (lib/job-health.ts).
    jobs: async () => jobHealth(await loadJobHealthInputs(db)),
    // Server errors (0096, lib/error-log.ts). Missing table = 0.
    serverErrors: () => countRecentUnresolved(db),
    // One-off steps only a person can do; each clears itself (lib/setup-steps.ts).
    steps: async () => setupSteps(await loadSetupInputs(db)),
    // Email sends that failed or needed the From fallback in the last 7 days (0087, lib/email.ts).
    email: async () => {
      const { data } = await db.from('email_log').select('status').in('status', ['failed', 'sent_fallback']).gte('sent_at', new Date(now.getTime() - 7 * 86_400_000).toISOString())
      const failed = (data ?? []).filter((r) => r.status === 'failed').length
      return { failed, fallback: (data ?? []).length - failed }
    },
    stagedShipments: async () => (await db.from('shipments').select('id').eq('status', 'staged')).data?.length ?? 0,
    // Stock counts submitted, waiting to be applied (0121).
    countsToApply: async () => (await db.from('stock_counts').select('id').eq('status', 'submitted')).data?.length ?? 0,
    // Placeholder stock: 1000, 999, 0 or blank (lib/reorder.ts PLACEHOLDER_STOCK). A product counted at
    // a real 0 is included here; /admin/count has the exact never-counted number. Not a HEAD count.
    waitingOnPeople: async () => buildWaiting(await loadWaitingInputs(db, now), now),
    fakeStock: async () => {
      const { count, error } = await db.from('products').select('id', { count: 'exact' }).eq('is_active', true).or('stock_qty.in.(1000,999,0),stock_qty.is.null').limit(1)
      return error ? null : count
    },
  }
}

/** Runs a part; on failure logs it and returns the fallback (its card hides or reads 0). */
async function safe<T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn()
  } catch (err) {
    console.error(`[admin dashboard] ${name} failed:`, err instanceof Error ? err.message : err)
    return fallback
  }
}

export async function loadDashboard(db: Db, now: Date = new Date()): Promise<DashboardData> {
  const p = dashboardParts(db, now)
  const none = { n: 0, age: null }
  const [
    dbUsage, pricesForErply, names, descriptions, caseCounts, prices, qbChanges, hiddenSearched, waiting, qbPending,
    creditPending, certPending, returns, accountsWaiting, repCodeClaims, managerWaiting, jobs, serverErrors, steps, email,
    stagedShipments, countsToApply, fakeStock, waitingOnPeople,
  ] = await Promise.all([
    safe('dbUsage', p.dbUsage, null),
    safe('pricesForErply', p.pricesForErply, 0),
    safe('names', p.names, none),
    safe('descriptions', p.descriptions, none),
    safe('caseCounts', p.caseCounts, none),
    safe('prices', p.prices, none),
    safe('qbChanges', p.qbChanges, none),
    safe('hiddenSearched', p.hiddenSearched, { products: 0, searches: 0, last: null }),
    safe('waiting', p.waiting, null),
    safe('qbPending', p.qbPending, 0),
    safe('creditPending', p.creditPending, 0),
    safe('certPending', p.certPending, 0),
    safe('returns', p.returns, { waiting: 0, needCredit: 0 }),
    safe('accountsWaiting', p.accountsWaiting, 0),
    safe('repCodeClaims', p.repCodeClaims, 0),
    safe('managerWaiting', p.managerWaiting, 0),
    safe('jobs', p.jobs, [] as JobHealth[]),
    safe('serverErrors', p.serverErrors, 0),
    safe('steps', p.steps, [] as SetupStep[]),
    safe('email', p.email, { failed: 0, fallback: 0 }),
    safe('stagedShipments', p.stagedShipments, 0),
    safe('countsToApply', p.countsToApply, 0),
    safe('fakeStock', p.fakeStock, null),
    safe('waitingOnPeople', p.waitingOnPeople, [] as WaitingItem[]),
  ])
  return {
    dbUsage, pricesForErply,
    namesToReview: names.n, namesAge: names.age,
    descriptionsToReview: descriptions.n, descriptionsAge: descriptions.age,
    caseCountsToReview: caseCounts.n, caseCountsAge: caseCounts.age,
    hiddenSearched,
    pricesToReview: prices.n, pricesAge: prices.age,
    qbChangesToReview: qbChanges.n, qbChangesAge: qbChanges.age,
    waiting, qbPending, creditPending, certPending,
    returnsWaiting: returns.waiting, returnsNeedCredit: returns.needCredit,
    accountsWaiting, repCodeClaims, managerWaiting, jobs, serverErrors, steps,
    emailFailed: email.failed, emailFallback: email.fallback,
    stagedShipments, countsToApply, fakeStock, waitingOnPeople,
  }
}

/** What the dashboard shows if even the database client can't be made. */
export const EMPTY_DASHBOARD: DashboardData = {
  dbUsage: null, pricesForErply: 0, namesToReview: 0, namesAge: null, descriptionsToReview: 0, descriptionsAge: null,
  caseCountsToReview: 0, caseCountsAge: null, hiddenSearched: { products: 0, searches: 0, last: null }, pricesToReview: 0,
  pricesAge: null, qbChangesToReview: 0, qbChangesAge: null, waiting: null, qbPending: 0, creditPending: 0, certPending: 0,
  returnsWaiting: 0, returnsNeedCredit: 0, accountsWaiting: 0, repCodeClaims: 0, managerWaiting: 0, jobs: [], serverErrors: 0,
  steps: [], emailFailed: 0, emailFallback: 0, stagedShipments: 0, countsToApply: 0, fakeStock: null, waitingOnPeople: [],
}
