import Link from 'next/link'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { filterCustomers, loadCustomerReps, REP_SOURCE_LABEL, type CustomerWithRep } from '@/lib/customer-reps'
import { daysSince, loadActivity, matchesQuiet, money, parseQuiet, QUIET_FILTERS, shortDate, type CustomerActivity } from '@/lib/customer-activity'
import { ago, loadLatestFollowups, OUTCOME_LABEL, type Followup } from '@/lib/followups'
import { missingInfo } from '@/lib/customer-reps'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'My customers' }

export const dynamic = 'force-dynamic'

// A rep's own QuickBooks customers (lib/customer-reps.ts effective rep:
// website assignment > QuickBooks Rep field > website profile). middleware.ts
// gates /rep/* to the rep role; only customers whose rep is this rep are listed.
// With the invoice history (migration 0105, lib/customer-activity.ts) each
// shows its last QuickBooks invoice, and "Gone quiet" lists who bought in the
// last 12 months but not for 60/90+ days, biggest 12-month buyers first.
export default async function RepCustomersPage({ searchParams }: { searchParams: Promise<{ q?: string; quiet?: string; missing?: string }> }) {
  const user = await getSessionUser()
  const me = (user?.email ?? '').trim().toLowerCase()
  const sp = await searchParams
  const q = sp.q ?? ''
  const quiet = parseQuiet(sp.quiet)
  let mine: CustomerWithRep[] = []
  let activity: Awaited<ReturnType<typeof loadActivity>> = { ready: false, byId: new Map(), pulledAt: null }
  let calls = new Map<string, Followup>()
  let failed = false
  if (me) {
    try {
      const db = getAdminClient()
      const data = await loadCustomerReps(db)
      mine = filterCustomers(data.customers, { rep: me, q })
      activity = await loadActivity(db, mine.map((c) => c.listId)).catch(() => activity)
      // Last follow-up call per customer (migration 0107); none before it's applied.
      calls = (await loadLatestFollowups(db, mine.map((c) => c.listId))).byId
    } catch (err) {
      console.error('[rep/customers]', err instanceof Error ? err.message : err)
      failed = true
    }
  }
  const act = (c: CustomerWithRep): CustomerActivity | undefined => activity.byId.get(c.listId)
  // "Missing email or phone": where the Suggest missing info box is needed.
  const onlyMissing = sp.missing === '1'
  const missingCount = mine.filter((c) => missingInfo(c).length > 0).length
  const shown = (activity.ready && quiet ? mine.filter((c) => matchesQuiet(act(c), quiet)) : mine).filter((c) => !onlyMissing || missingInfo(c).length > 0)
  if (activity.ready && (quiet === '60' || quiet === '90')) shown.sort((a, b) => (act(b)?.totalCents ?? 0) - (act(a)?.totalCents ?? 0))
  const href = (over: { q?: string; quiet?: string; missing?: boolean }) => {
    const p = new URLSearchParams()
    const qq = over.q ?? q
    const qt = over.quiet ?? quiet
    if (qq) p.set('q', qq)
    if (qt) p.set('quiet', qt)
    if (over.missing ?? onlyMissing) p.set('missing', '1')
    const s = p.toString()
    return s ? `/rep/customers?${s}` : '/rep/customers'
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-4xl px-4 py-10">
        <Link href="/rep" className="text-sm text-red-600 hover:text-red-700">← Rep account</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">My customers</h1>
        <p className="mt-1 text-sm text-gray-600">QuickBooks customers whose sales rep is you. Open one for contact details and order history.</p>

        <form method="get" className="mt-5 flex items-end gap-2 text-sm" aria-label="Search my customers">
          {quiet && <input type="hidden" name="quiet" value={quiet} />}
          {onlyMissing && <input type="hidden" name="missing" value="1" />}
          <div>
            <label htmlFor="rc-q" className="mb-1 block text-xs font-medium text-gray-700">Search</label>
            <input id="rc-q" name="q" defaultValue={q} placeholder="Name, email or phone" className="w-64 rounded-md border border-gray-300 bg-white px-3 py-1.5" />
          </div>
          <button type="submit" className="rounded-md bg-gray-900 px-4 py-1.5 font-semibold text-white hover:bg-gray-700">Search</button>
        </form>

        {activity.ready ? (
          <nav aria-label="Filter by last invoice" className="mt-4 flex flex-wrap gap-2 text-sm">
            {QUIET_FILTERS.map((f) => (
              <Link
                key={f.key}
                href={href({ quiet: f.key })}
                aria-current={f.key === quiet ? 'page' : undefined}
                className={`rounded-full border px-3 py-1 ${f.key === quiet ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`}
              >
                {f.label}
              </Link>
            ))}
          </nav>
        ) : (
          <p className="mt-4 text-xs text-gray-600">Last-invoice dates and &quot;gone quiet&quot; appear once the office pulls invoice history from QuickBooks.</p>
        )}
        {missingCount > 0 && (
          <p className="mt-2 text-sm">
            <Link
              href={href({ missing: !onlyMissing })}
              aria-current={onlyMissing ? 'true' : undefined}
              className={`inline-block rounded-full border px-3 py-1 ${onlyMissing ? 'border-amber-700 bg-amber-700 text-white' : 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'}`}
            >
              Missing email or phone ({missingCount.toLocaleString()})
            </Link>
            {onlyMissing && <span className="ml-2 text-xs text-gray-600">Open one and use Suggest missing info to send what you know to the office.</span>}
          </p>
        )}

        {failed ? (
          <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">Couldn&apos;t load your customers. Please reload.</p>
        ) : shown.length === 0 ? (
          <p className="mt-4 rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-600">
            {(quiet || onlyMissing) && mine.length ? 'None of your customers match this filter.' : q ? 'No customers of yours match.' : 'No customers are assigned to you yet. Ask an admin to set you as the rep for your customers.'}
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm text-gray-600">
              {shown.length.toLocaleString()} customer{shown.length === 1 ? '' : 's'}
              {(quiet === '60' || quiet === '90') && ': bought in the last 12 months, biggest buyers first'}
            </p>
            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
              {shown.map((c) => {
                const a = act(c)
                return (
                  <li key={c.listId}>
                    <Link href={`/rep/customers/${encodeURIComponent(c.listId)}`} className="flex flex-wrap items-baseline justify-between gap-x-4 px-4 py-3 hover:bg-gray-50">
                      <span className="min-w-0">
                        <span className="font-medium text-gray-900">{c.companyName || c.fullName}</span>
                        {missingInfo(c).map((m) => (
                          <span key={m} className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-900">No {m}</span>
                        ))}
                        <span className="block text-xs text-gray-600">
                          {[c.email, c.phone].filter(Boolean).join(' · ') || 'No contact details'}
                          {c.source && ` · ${REP_SOURCE_LABEL[c.source]}`}
                        </span>
                      </span>
                      {activity.ready && (
                        <span className="text-xs text-gray-700">
                          {a ? (
                            <>
                              Last invoice {shortDate(a.last)} ({daysSince(a.last).toLocaleString()} days)
                              <span className="block text-right text-gray-600">{a.count} in 12 mo · {money(a.totalCents)}</span>
                            </>
                          ) : (
                            'No invoices in 12 months'
                          )}
                        </span>
                      )}
                      {calls.get(c.listId) && (
                        <span className="basis-full text-xs text-gray-600">
                          Last call {ago(calls.get(c.listId)!.logged_at)}: {OUTCOME_LABEL[calls.get(c.listId)!.outcome]}
                        </span>
                      )}
                    </Link>
                  </li>
                )
              })}
            </ul>
          </>
        )}
      </div>
    </div>
  )
}
