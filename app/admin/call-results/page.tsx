import Link from 'next/link'
import { invoiceDataState } from '@/lib/invoice-data-state'
import { getAdminClient } from '@/lib/supabase'
import { loadCallData, resultsFor, tally, tallyBy, WINDOW_DAYS, type Tally } from '@/lib/call-results'
import { OUTCOME_LABEL } from '@/lib/followups'
import { money, shortDate } from '@/lib/customer-activity'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Calls that worked' }

export const dynamic = 'force-dynamic'

const PERIODS = [30, 90, 365] as const

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 864e5).toISOString()
}

const pct = (t: Tally) => (t.rate === null ? '—' : `${Math.round(t.rate * 100)}%`)
const Row = ({ label, t }: { label: string; t: Tally }) => (
  <tr>
    <td className="px-3 py-2 text-gray-900">{label}</td>
    <td className="px-3 py-2 text-right tabular-nums">{t.calls}</td>
    <td className="px-3 py-2 text-right tabular-nums">{t.customers}</td>
    <td className="px-3 py-2 text-right tabular-nums font-medium">{t.won} <span className="text-gray-600">({pct(t)})</span></td>
    <td className="px-3 py-2 text-right tabular-nums">{money(t.wonCents)}</td>
    <td className="px-3 py-2 text-right tabular-nums text-gray-600">{t.waiting}</td>
  </tr>
)
const Head = ({ first }: { first: string }) => (
  <thead className="bg-gray-50 text-left text-xs text-gray-600">
    <tr>
      <th className="px-3 py-2">{first}</th>
      <th className="px-3 py-2 text-right">Calls</th>
      <th className="px-3 py-2 text-right">Customers</th>
      <th className="px-3 py-2 text-right">Ordered within {WINDOW_DAYS} days</th>
      <th className="px-3 py-2 text-right">Their invoices</th>
      <th className="px-3 py-2 text-right">Still waiting</th>
    </tr>
  </thead>
)

// Did the follow-up calls work? (lib/call-results.ts) Per caller and per
// outcome: calls, and how many called customers had a QuickBooks invoice
// within 30 days of the call.
export default async function CallResultsPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const sp = await searchParams
  const days = (PERIODS as readonly number[]).includes(Number(sp.days)) ? Number(sp.days) : 90
  const since = daysAgoIso(days)
  const db = getAdminClient()
  const data = await loadCallData(db, since)
  // The last finished pull, or while one runs the previous one (lib/invoice-data-state.ts).
  const pull = { completed_at: (await invoiceDataState(db)).asOf }
  const rs = data ? resultsFor(data.calls, data.invoices) : []
  const all = tally(rs)
  const byPerson = tallyBy(rs, (r) => r.call.logged_by)
  const byOutcome = tallyBy(rs, (r) => r.call.outcome)
  const wins = rs.filter((r) => r.won).sort((a, b) => (b.won!.cents - a.won!.cents)).slice(0, 50)

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-5xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Calls that worked</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Whether each follow-up call was followed by a QuickBooks invoice within {WINDOW_DAYS} days. A younger call with no
          invoice yet is still waiting, not a miss; invoices arrive with the weekly pull
          {pull?.completed_at ? ` (last ${new Date(pull.completed_at).toLocaleDateString('en-US')})` : ''}.
        </p>
        <nav aria-label="Calls from the last" className="mt-4 flex gap-2 text-sm">
          {PERIODS.map((d) => (
            <Link key={d} href={d === 90 ? '/admin/call-results' : `/admin/call-results?days=${d}`} aria-current={d === days ? 'page' : undefined}
              className={`rounded-full border px-3 py-1 ${d === days ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`}>
              Last {d === 365 ? 'year' : `${d} days`}
            </Link>
          ))}
        </nav>

        {!data ? (
          <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">Run migration 0107_customer_followups.sql first.</p>
        ) : all.calls === 0 ? (
          <p className="mt-6 rounded-md bg-white px-4 py-6 text-center text-sm text-gray-600">
            No calls logged in this period. Calls are logged with Log a call on <Link href="/admin/gone-quiet" className="underline">Customers gone quiet</Link> and on reps&apos; customer pages.
          </p>
        ) : (
          <>
            <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold">{all.calls}</span><span className="text-sm text-gray-600">calls to {all.customers} customers</span></li>
              <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold">{all.won}</span><span className="text-sm text-gray-600">ordered within {WINDOW_DAYS} days ({pct(all)})</span></li>
              <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold">{money(all.wonCents)}</span><span className="text-sm text-gray-600">in those invoices</span></li>
              <li className="rounded-xl border border-gray-200 bg-white p-4"><span className="block text-2xl font-bold">{all.waiting}</span><span className="text-sm text-gray-600">still waiting</span></li>
            </ul>

            <h2 className="mt-8 text-lg font-semibold text-gray-900">By who called</h2>
            <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
              <table className="w-full text-sm"><caption className="sr-only">Results by who called</caption><Head first="Called by" />
                <tbody className="divide-y divide-gray-100">{byPerson.map(([who, t]) => <Row key={who} label={who} t={t} />)}</tbody>
              </table>
            </div>

            <h2 className="mt-8 text-lg font-semibold text-gray-900">By how the call went</h2>
            <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
              <table className="w-full text-sm"><caption className="sr-only">Results by call outcome</caption><Head first="Outcome" />
                <tbody className="divide-y divide-gray-100">{byOutcome.map(([o, t]) => <Row key={o} label={OUTCOME_LABEL[o]} t={t} />)}</tbody>
              </table>
            </div>

            {wins.length > 0 && (
              <>
                <h2 className="mt-8 text-lg font-semibold text-gray-900">Customers who ordered after a call</h2>
                <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
                  <table className="w-full text-sm">
                    <caption className="sr-only">Customers who ordered within {WINDOW_DAYS} days of a call</caption>
                    <thead className="bg-gray-50 text-left text-xs text-gray-600">
                      <tr><th className="px-3 py-2">Customer</th><th className="px-3 py-2">Called</th><th className="px-3 py-2">By</th><th className="px-3 py-2">Outcome</th><th className="px-3 py-2">Ordered</th><th className="px-3 py-2 text-right">Invoices</th></tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {wins.map((r) => (
                        <tr key={r.call.id}>
                          <td className="px-3 py-2 text-gray-900">{data.names.get(r.call.qb_customer_list_id) ?? r.call.qb_customer_list_id}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-gray-700">{shortDate(r.call.logged_at.slice(0, 10))}</td>
                          <td className="px-3 py-2 text-gray-700">{r.call.logged_by.split('@')[0]}</td>
                          <td className="px-3 py-2 text-gray-700">{OUTCOME_LABEL[r.call.outcome]}</td>
                          <td className="whitespace-nowrap px-3 py-2 text-gray-700">{shortDate(r.won!.firstDate)}</td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium text-gray-900">{money(r.won!.cents)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
