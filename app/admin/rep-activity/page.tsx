import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { parseDays } from '@/lib/gone-quiet'
import { RECENT_DAYS, ago } from '@/lib/followups'
import { CALL_WINDOW_DAYS, loadRepActivity, type RepActivityData } from '@/lib/rep-activity'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Rep activity' }

export const dynamic = 'force-dynamic'

// Rep activity for the office (lib/rep-activity.ts): per rep, their customers,
// who has gone quiet and whether anyone called them, the rep's calls, and
// their open saved orders. Read-only. A rep's customers come from Rep code
// matching (/admin/customer-reps), so before that every row shows 0 customers.
export default async function RepActivityPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const days = parseDays((await searchParams).days)
  let data: RepActivityData | null = null
  try {
    data = await loadRepActivity(getAdminClient(), days)
  } catch (err) {
    console.error('[admin/rep-activity]', err instanceof Error ? err.message : err)
  }
  const now = new Date()
  const chip = (active: boolean) => `rounded-full border px-3 py-1 ${active ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800 whitespace-nowrap'
  const totalCustomers = data ? data.rows.reduce((s, r) => s + r.customers, 0) : 0

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Rep activity</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Per rep: customers, who has gone quiet (no invoice for {days}+ days) and whether they were called in the last
          {' '}{RECENT_DAYS} days, the rep&apos;s calls, and unsent saved orders.
        </p>
        <nav aria-label="Gone quiet for" className="mt-4 flex flex-wrap gap-2 text-sm">
          <Link href="/admin/rep-activity" className={chip(days === 60)} aria-current={days === 60 ? 'page' : undefined}>Quiet 60+ days</Link>
          <Link href="/admin/rep-activity?days=90" className={chip(days === 90)} aria-current={days === 90 ? 'page' : undefined}>Quiet 90+ days</Link>
        </nav>

        {!data ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the QuickBooks customer list. Please reload.</p>
        ) : (
          <>
            {totalCustomers === 0 && (
              <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                No customer has a rep yet. Match QuickBooks Rep codes to rep logins on{' '}
                <Link href="/admin/customer-reps" className="font-medium underline">Customer sales reps</Link>; until then only calls and saved orders show here.
              </p>
            )}
            {(!data.invoicesReady || !data.callsReady || !data.savedReady) && (
              <ul className="mt-4 list-disc pl-5 text-xs text-gray-600">
                {!data.invoicesReady && <li>No QuickBooks invoice history yet (Pull invoice history on QuickBooks setup), so nobody shows as bought or quiet.</li>}
                {!data.callsReady && <li>Calls aren&apos;t set up yet (migration 0107).</li>}
                {!data.savedReady && <li>Saved orders aren&apos;t set up yet (migration 0102).</li>}
              </ul>
            )}
            <div className="mt-4 overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="min-w-full">
                <caption className="sr-only">Activity per rep</caption>
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className={th}>Rep</th>
                    <th scope="col" className={`${th} text-right`}>Customers</th>
                    <th scope="col" className={`${th} text-right`}>Bought this year</th>
                    <th scope="col" className={`${th} text-right`}>Sales, 30 days</th>
                    <th scope="col" className={`${th} text-right`}>Gone quiet</th>
                    <th scope="col" className={`${th} text-right`}>Quiet, not called</th>
                    <th scope="col" className={`${th} text-right`}>Due to reorder</th>
                    <th scope="col" className={`${th} text-right`}>Calls this week</th>
                    <th scope="col" className={`${th} text-right`}>Calls ({CALL_WINDOW_DAYS} days)</th>
                    <th scope="col" className={th}>Last call</th>
                    <th scope="col" className={`${th} text-right`}>Open saved orders</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {data.rows.map((r) => {
                    const notCalled = r.quiet - r.quietCalled
                    return (
                      <tr key={r.rep}>
                        <th scope="row" className="px-3 py-2 text-left text-sm font-medium text-gray-900">
                          <span className="break-all">{r.rep}</span>
                          {!r.hasLogin && <span className="ml-2 text-xs font-normal text-amber-800">no rep login</span>}
                        </th>
                        <td className={`${td} text-right`}>{r.customers.toLocaleString()}</td>
                        <td className={`${td} text-right`}>{data.invoicesReady ? r.bought.toLocaleString() : '—'}</td>
                        <td className={`${td} text-right`}>{data.invoicesReady ? '$' + Math.round(r.sales30Cents / 100).toLocaleString('en-US') : '—'}</td>
                        <td className={`${td} text-right`}>{data.invoicesReady ? r.quiet.toLocaleString() : '—'}</td>
                        <td className={`${td} text-right ${notCalled > 0 ? 'font-semibold text-red-700' : ''}`}>{data.invoicesReady ? notCalled.toLocaleString() : '—'}</td>
                        <td className={`${td} text-right`}>{data.dueReady ? r.dueCustomers.toLocaleString() : '—'}</td>
                        <td className={`${td} text-right`}>{r.callsWeek}</td>
                        <td className={`${td} text-right`}>
                          {r.calls30}
                          {r.willOrder30 > 0 && <span className="ml-1 text-xs text-green-700">({r.willOrder30} will order)</span>}
                        </td>
                        <td className={td}>{r.lastCall ? ago(r.lastCall, now) : '—'}</td>
                        <td className={`${td} text-right`}>
                          {r.openSaved}
                          {r.oldestSaved && <span className="ml-1 text-xs text-gray-600">(oldest {ago(r.oldestSaved, now)})</span>}
                        </td>
                      </tr>
                    )
                  })}
                  {data.rows.length === 0 && (
                    <tr><td colSpan={11} className="px-3 py-6 text-center text-sm text-gray-600">No rep logins yet.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-sm text-gray-700">
              {data.unassigned.toLocaleString()} QuickBooks customer{data.unassigned === 1 ? ' has' : 's have'} no rep
              {data.invoicesReady && data.unassignedQuiet > 0 ? ` (${data.unassignedQuiet.toLocaleString()} of them gone quiet)` : ''}.{' '}
              <Link href="/admin/customer-reps" className="text-red-700 underline">Customer sales reps</Link> ·{' '}
              <Link href={`/admin/gone-quiet${days === 90 ? '?days=90' : ''}`} className="text-red-700 underline">Customers gone quiet</Link> ·{' '}
              <Link href="/admin/call-results" className="text-red-700 underline">Calls that worked</Link> ·{' '}
              <Link href="/admin/saved-orders" className="text-red-700 underline">Saved orders</Link>
            </p>
          </>
        )}
      </div>
    </div>
  )
}
