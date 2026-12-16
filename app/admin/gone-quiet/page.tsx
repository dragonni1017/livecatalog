import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadCustomerReps } from '@/lib/customer-reps'
import { loadActivity, money, shortDate } from '@/lib/customer-activity'
import { NO_CODE, parseDays, quietByCode, quietRows } from '@/lib/gone-quiet'
import { ago, calledWithin, loadLatestFollowups, OUTCOME_LABEL, RECENT_DAYS } from '@/lib/followups'
import LogCall from '@/components/LogCall'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Gone quiet' }

export const dynamic = 'force-dynamic'

const PAGE = 100

// Customers gone quiet, for the office (lib/gone-quiet.ts): bought in the last
// 12 months, no QuickBooks invoice for 60+ / 90+ days. By QuickBooks Rep code,
// so it works before codes are matched to reps; each code shows who its
// customers go to now. CSV download for follow-up calls.
export default async function GoneQuietPage({ searchParams }: { searchParams: Promise<{ days?: string; code?: string; q?: string; page?: string; contacted?: string }> }) {
  const sp = await searchParams
  const days = parseDays(sp.days)
  const code = sp.code ?? ''
  const q = sp.q ?? ''
  const db = getAdminClient()
  let failed = false
  let data: Awaited<ReturnType<typeof loadCustomerReps>> | null = null
  let activity: Awaited<ReturnType<typeof loadActivity>> = { ready: false, byId: new Map(), pulledAt: null }
  try {
    data = await loadCustomerReps(db)
    activity = await loadActivity(db, data.customers.map((c) => c.listId))
  } catch (err) {
    console.error('[admin/gone-quiet]', err instanceof Error ? err.message : err)
    failed = true
  }
  const customers = data?.customers ?? []
  const codes = activity.ready ? quietByCode(customers, activity.byId, days) : []
  const allRows = activity.ready ? quietRows(customers, activity.byId, { days, code: code || undefined, q }) : []
  // Follow-up calls (migration 0107): last contact per customer, and leave out
  // anyone called in the last RECENT_DAYS when asked.
  const hideCalled = sp.contacted === 'hide'
  const calls = await loadLatestFollowups(db, allRows.map((r) => r.listId))
  const rows = hideCalled ? allRows.filter((r) => !calledWithin(calls.byId.get(r.listId), RECENT_DAYS)) : allRows
  const page = Math.max(1, Number(sp.page) || 1)
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const shown = rows.slice((page - 1) * PAGE, page * PAGE)
  const totalQuiet = codes.reduce((s, c) => s + c.quiet, 0)
  const totalCents = codes.reduce((s, c) => s + c.quietCents, 0)
  const qs = (over: Record<string, string>) => {
    const p = new URLSearchParams({ days: String(days), code, q, contacted: hideCalled ? 'hide' : '', ...over })
    for (const [k, v] of [...p]) if (!v || (k === 'days' && v === '60') || (k === 'page' && v === '1')) p.delete(k)
    const s = p.toString()
    return s ? `?${s}` : ''
  }
  const chip = (active: boolean) => `rounded-full border px-3 py-1 ${active ? 'border-red-700 bg-red-700 text-white' : 'border-gray-300 bg-white text-gray-800 hover:bg-gray-50'}`

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-7xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Customers gone quiet</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          QuickBooks customers who bought in the last 12 months but have had no invoice for {days}+ days, biggest buyers
          first. From the weekly invoice pull{activity.pulledAt ? ` (last ${new Date(activity.pulledAt).toLocaleDateString('en-US')})` : ''}.
        </p>

        {failed ? (
          <p role="alert" className="mt-6 rounded-md bg-red-50 px-4 py-3 text-sm text-red-800">Couldn&apos;t load the customers. Please reload.</p>
        ) : !activity.ready ? (
          <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">
            No invoice history yet. Pull it on <Link href="/admin/quickbooks/customers" className="underline">QuickBooks → Customers</Link>.
          </p>
        ) : (
          <>
            <nav aria-label="Days without an invoice" className="mt-5 flex flex-wrap items-center gap-2 text-sm">
              <Link href={`/admin/gone-quiet${qs({ days: '60', page: '1' })}`} aria-current={days === 60 ? 'page' : undefined} className={chip(days === 60)}>60+ days</Link>
              <Link href={`/admin/gone-quiet${qs({ days: '90', page: '1' })}`} aria-current={days === 90 ? 'page' : undefined} className={chip(days === 90)}>90+ days</Link>
              {calls.available && (
                <Link href={`/admin/gone-quiet${qs({ contacted: hideCalled ? '' : 'hide', page: '1' })}`} aria-current={hideCalled ? 'true' : undefined} className={chip(hideCalled)}>
                  Not called in {RECENT_DAYS} days
                </Link>
              )}
              <span className="ml-2 text-gray-700">{totalQuiet.toLocaleString()} customers · bought {money(totalCents)} in 12 months</span>
            </nav>

            <section aria-labelledby="codes-h" className="mt-5">
              <h2 id="codes-h" className="text-lg font-semibold text-gray-900">By QuickBooks Rep code</h2>
              <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
                <table className="w-full text-sm">
                  <caption className="sr-only">Quiet customers by QuickBooks Rep code</caption>
                  <thead className="bg-gray-50 text-left text-xs text-gray-600">
                    <tr>
                      <th className="px-3 py-2">Rep code</th>
                      <th className="px-3 py-2">Goes to</th>
                      <th className="px-3 py-2 text-right">Bought in 12 mo</th>
                      <th className="px-3 py-2 text-right">Gone quiet</th>
                      <th className="px-3 py-2 text-right">What they bought</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {codes.filter((c) => c.quiet > 0).map((c) => (
                      <tr key={c.code} className={c.code === code ? 'bg-red-50' : undefined}>
                        <td className="px-3 py-2">
                          <Link href={`/admin/gone-quiet${qs({ code: c.code === code ? '' : c.code, page: '1' })}`} className="font-mono font-semibold text-red-700 underline">{c.code}</Link>
                        </td>
                        <td className="px-3 py-2 text-gray-700">{c.rep ?? (c.code === NO_CODE ? '—' : <span className="text-amber-800">no rep matched</span>)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-700">{c.buyers.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right tabular-nums font-medium text-gray-900">{c.quiet.toLocaleString()}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-gray-900">{money(c.quietCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-gray-600">
                Match codes to reps on <Link href="/admin/customer-reps" className="underline">Customer sales reps</Link>; each rep then sees their own quiet customers on My customers.
              </p>
            </section>

            <section aria-labelledby="list-h" className="mt-8">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <h2 id="list-h" className="text-lg font-semibold text-gray-900">
                  {code ? `Code ${code}: ` : ''}{rows.length.toLocaleString()} customer{rows.length === 1 ? '' : 's'}
                </h2>
                <form method="get" className="flex items-end gap-2 text-sm" aria-label="Search quiet customers">
                  {days === 90 && <input type="hidden" name="days" value="90" />}
                  {code && <input type="hidden" name="code" value={code} />}
                  <div>
                    <label htmlFor="gq-q" className="block text-xs font-medium text-gray-700">Search</label>
                    <input id="gq-q" name="q" defaultValue={q} placeholder="Name, email or phone" className="mt-1 w-56 rounded-md border border-gray-300 bg-white px-2 py-1.5" />
                  </div>
                  <button type="submit" className="rounded-md bg-gray-900 px-3 py-1.5 font-semibold text-white hover:bg-gray-700">Search</button>
                  <a href={`/admin/api/gone-quiet${qs({ page: '' })}`} className="ml-2 pb-1.5 text-red-700 underline">Download (CSV)</a>
                </form>
              </div>
              {shown.length === 0 ? (
                <p className="mt-3 rounded-md bg-white px-4 py-6 text-center text-sm text-gray-600">No customers match.</p>
              ) : (
                <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
                  {/* Three wrapping columns instead of seven, so the list fits
                      the page without scrolling sideways (2026-12-10). */}
                  <table className="w-full table-fixed text-sm">
                    <caption className="sr-only">Quiet customers, biggest 12-month buyers first</caption>
                    <thead className="bg-gray-50 text-left text-xs text-gray-600">
                      <tr>
                        <th className="px-3 py-2">Customer</th>
                        <th className="w-56 px-3 py-2">Last invoice</th>
                        {calls.available && <th className="w-[38%] px-3 py-2">Last call</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {shown.map((r) => (
                        <tr key={r.listId}>
                          <td className="px-3 py-2 align-top">
                            <span className="block break-words text-gray-900">{r.name}</span>
                            <span className="block text-xs text-gray-600">Rep code <span className="font-mono">{r.code}</span></span>
                            <span className="block break-words text-xs text-gray-700">{[r.phone, r.email].filter(Boolean).join(' · ') || <span className="text-amber-800">no contact details</span>}</span>
                          </td>
                          <td className="px-3 py-2 align-top text-gray-700">
                            <span className="block">{shortDate(r.last)} <span className="text-gray-500">({r.days} d)</span></span>
                            <span className="block text-xs text-gray-600">
                              {r.count} invoice{r.count === 1 ? '' : 's'} · <span className="font-medium text-gray-900">{money(r.totalCents)}</span> in 12 mo
                            </span>
                          </td>
                          {calls.available && (
                            <td className="px-3 py-2 align-top text-xs text-gray-700">
                              {(() => {
                                const f = calls.byId.get(r.listId)
                                return f ? (
                                  <p className="mb-1"><span className="font-medium text-gray-900">{OUTCOME_LABEL[f.outcome]}</span> · {ago(f.logged_at)} · {f.logged_by.split('@')[0]}{f.note ? <span className="block text-gray-600">{f.note}</span> : null}</p>
                                ) : null
                              })()}
                              <LogCall endpoint="/admin/api/followups" listId={r.listId} customerLabel={r.name} />
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {pages > 1 && (
                <nav aria-label="Pages" className="mt-3 flex items-center gap-3 text-sm">
                  {page > 1 && <Link href={`/admin/gone-quiet${qs({ page: String(page - 1) })}`} className="text-red-700 underline">← Previous</Link>}
                  <span className="text-gray-600">Page {page} of {pages}</span>
                  {page < pages && <Link href={`/admin/gone-quiet${qs({ page: String(page + 1) })}`} className="text-red-700 underline">Next →</Link>}
                </nav>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
