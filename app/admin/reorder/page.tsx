import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { COVER_DAYS, LEAD_DAYS, orderFor, SAFETY_DAYS, WATCH_EXTRA_DAYS } from '@/lib/reorder'
import { loadReorder, type ReorderRow } from '@/lib/reorder-load'
import type { Metadata } from 'next'
import CreateDraftOrderButton from '@/components/admin/CreateDraftOrderButton'

export const metadata: Metadata = { title: 'Reorder' }

export const dynamic = 'force-dynamic'

const SHOWN = 300
const day = (d: string) => new Date(d.length === 10 ? `${d}T00:00:00Z` : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const n = (x: number) => x.toLocaleString('en-US')
const rate = (x: number) => (x >= 10 ? Math.round(x) : Math.round(x * 10) / 10).toLocaleString('en-US')

// Reorder report (docs/REORDER-REPORT-PLAN.md, lib/reorder.ts): what to
// reorder, how much, how soon. Suggests only; a person places the order.
export default async function ReorderPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams
  const cat = typeof sp.cat === 'string' ? sp.cat : ''
  let data: Awaited<ReturnType<typeof loadReorder>> | null = null
  try {
    data = await loadReorder(getAdminClient())
  } catch (err) {
    console.error('[admin/reorder]', err instanceof Error ? err.message : err)
  }
  const categories = data ? [...new Set(data.rows.map((r) => r.category).filter(Boolean))].sort() : []
  const rows = data ? (cat ? data.rows.filter((r) => r.category === cat) : data.rows) : []
  const groups = {
    reorder: rows.filter((r) => r.status === 'reorder'),
    watch: rows.filter((r) => r.status === 'watch'),
    count_first: rows.filter((r) => r.status === 'count_first'),
  }
  const okCount = rows.filter((r) => r.status === 'ok').length
  const sel = 'rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Reorder</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          From QuickBooks invoice sales and Erply stock. <strong>Reorder now</strong> when stock lasts {LEAD_DAYS + SAFETY_DAYS} days or less
          ({LEAD_DAYS} days to get it on the shelf + {SAFETY_DAYS} days safety); the order covers {LEAD_DAYS + COVER_DAYS} days of sales minus
          stock, rounded up to whole cases. <strong>Watch</strong>: lasts up to {WATCH_EXTRA_DAYS} days longer. Days left and the order count stock already <Link href="/admin/purchase-orders" className="underline">on order</Link> (sent orders, not drafts). <strong>Count first</strong>:
          stock not known yet (never counted, 1000, 999 or 0 in Erply); <Link href="/admin/count" className="underline">count it</Link> to get a
          suggestion. In-store register sales aren&apos;t included yet.
        </p>

        {!data ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load the report. Please reload.</p>
        ) : !data.salesThrough ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            No QuickBooks sales in the last 12 months yet. On <Link href="/admin/quickbooks/customers" className="font-medium underline">QuickBooks customers</Link>, press Pull invoice history.
          </p>
        ) : (
          <>
            <form method="get" className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
              <div>
                <label htmlFor="ro-cat" className="block text-xs font-medium text-gray-600">Category</label>
                <select id="ro-cat" name="cat" defaultValue={cat} className={sel}>
                  <option value="">All</option>
                  {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <button type="submit" className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800">Apply</button>
              <a href={`/admin/api/reorder/export${cat ? `?cat=${encodeURIComponent(cat)}` : ''}`} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50">
                Download (.xlsx)
              </a>
            </form>
            <p className="mt-3 text-sm text-gray-800">
              <span className="font-semibold">{n(groups.reorder.length)}</span> to reorder now, <span className="font-semibold">{n(groups.watch.length)}</span> to
              watch, <span className="font-semibold">{n(groups.count_first.length)}</span> to count first, {n(okCount)} fine
              <span className="text-gray-600"> · sales through {day(data.salesThrough)}</span>
            </p>

            <form id="po-pick">
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <CreateDraftOrderButton formId="po-pick" />
                <span className="text-sm text-gray-600">
                  Tick products under Reorder now or Watch; the draft starts with the suggested cases. See <Link href="/admin/purchase-orders" className="underline">Purchase orders</Link>.
                </span>
              </div>
              <Section title="Reorder now" rows={groups.reorder} suggest pick empty="Nothing needs reordering." />
              <Section title="Watch" rows={groups.watch} pick empty="Nothing to watch." />
              <Section title="Count first" rows={groups.count_first} empty="Every product that sells has a known stock." />
            </form>
          </>
        )}
      </div>
    </div>
  )
}

function Section({ title, rows, suggest = false, pick = false, empty }: { title: string; rows: ReorderRow[]; suggest?: boolean; pick?: boolean; empty: string }) {
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800'
  const count = title === 'Count first'
  return (
    <section className="mt-6">
      <h2 className="text-lg font-semibold text-gray-900">{title} <span className="text-sm font-normal text-gray-600">({n(rows.length)})</span></h2>
      {rows.length > SHOWN && <p className="text-sm text-gray-600">First {SHOWN} shown; the download has all.</p>}
      <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
        <table className="min-w-full">
          <caption className="sr-only">{title}</caption>
          <thead className="bg-gray-50">
            <tr>
              {pick && <th scope="col" className={th}><span className="sr-only">Add to a draft order</span></th>}
              <th scope="col" className={th}>Product</th>
              <th scope="col" className={th}>Category</th>
              {suggest && <th scope="col" className={`${th} text-right`}>Order</th>}
              <th scope="col" className={`${th} text-right`}>Stock</th>
              <th scope="col" className={`${th} text-right`}>On order</th>
              {!count && <th scope="col" className={`${th} text-right`}>Days left</th>}
              <th scope="col" className={`${th} text-right`}>Sold, 90 days</th>
              <th scope="col" className={`${th} text-right`}>Per day</th>
              <th scope="col" className={th}>Last received</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {rows.slice(0, SHOWN).map((r) => (
              <tr key={r.id}>
                {pick && (
                  <td className={`${td} w-8`}>
                    <input type="checkbox" name="pick" value={`${r.id}:${pickQty(r)}`} aria-label={`Add ${r.sku} to a draft order`}
                      className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500" />
                  </td>
                )}
                <td className={td}>
                  <Link href={`/admin/products?q=${encodeURIComponent(r.sku || r.name)}`} className="text-gray-900 hover:text-red-700 hover:underline">{r.name}</Link>
                  <span className="ml-2 font-mono text-xs text-gray-500">{r.sku}</span>
                  {r.season && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">{r.season}</span>}
                  {r.notes.map((note) => <span key={note} className="mt-0.5 block text-xs text-amber-800">⚠ {note}</span>)}
                </td>
                <td className={`${td} whitespace-nowrap`}>{r.category}</td>
                {suggest && (
                  <td className={`${td} whitespace-nowrap text-right font-semibold`}>
                    {r.suggestCases != null ? `${n(r.suggestCases)} cs` : ''}
                    <span className="block text-xs font-normal text-gray-600">{n(r.suggestPieces ?? 0)} pcs</span>
                  </td>
                )}
                <td className={`${td} text-right`}>{r.stock == null ? '—' : n(r.stock)}</td>
                <td className={`${td} whitespace-nowrap text-right`}>{r.onOrder > 0 ? <>{onOrderText(r)}{r.onOrderDue && <span className="block text-xs text-gray-600">due {day(r.onOrderDue)}</span>}</> : '—'}</td>
                {!count && <td className={`${td} text-right`}>{r.daysLeft == null ? '—' : n(Math.round(r.daysLeft))}</td>}
                <td className={`${td} text-right`}>{n(r.sold90)}</td>
                <td className={`${td} text-right`}>{rate(r.ratePerDay)}</td>
                <td className={`${td} whitespace-nowrap`}>{r.arrivedAt ? day(r.arrivedAt) : '—'}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={10} className="px-3 py-6 text-center text-sm text-gray-600">{empty}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** Cases to start a draft with (pieces without a case size): the suggestion,
 *  worked out for "watch" rows too. */
function pickQty(r: ReorderRow): number {
  if (r.status === 'reorder') return r.suggestCases ?? r.suggestPieces ?? 0
  const o = orderFor(r.ratePerDay, Math.max(0, r.stock ?? 0) + r.onOrder, r.casePieces)
  return o.suggestCases ?? o.suggestPieces
}

function onOrderText(r: ReorderRow): string {
  return r.casePieces ? `${n(Math.round((r.onOrder / r.casePieces) * 10) / 10)} cs` : `${n(r.onOrder)} pcs`
}
