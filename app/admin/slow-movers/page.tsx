import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { filterQuery, loadSlowMovers, parseFilters, NEW_PRODUCT_DAYS, PLACEHOLDER_STOCK, SLOW_MAX_INVOICES, type SlowData } from '@/lib/slow-movers'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Slow movers' }

export const dynamic = 'force-dynamic'

const SHOWN = 500
const money = (cents: number) => '$' + Math.round(cents / 100).toLocaleString('en-US')
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

// Slow-moving stock (lib/slow-movers.ts): stock on hand that QuickBooks shows
// little or no sale of in 12 months. Report only.
export default async function SlowMoversPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const f = parseFilters(await searchParams)
  let data: SlowData | null = null
  try {
    data = await loadSlowMovers(getAdminClient(), f)
  } catch (err) {
    console.error('[admin/slow-movers]', err instanceof Error ? err.message : err)
  }
  const r = data?.report
  const sel = 'rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900'
  const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
  const td = 'px-3 py-2 text-sm text-gray-800'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Slow-moving stock</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          In-stock products with at most {SLOW_MAX_INVOICES} QuickBooks invoices in 12 months, biggest stock value (stock × list
          price) first; products added in the last {NEW_PRODUCT_DAYS} days are left out. Hide or discount on the product as usual.
        </p>

        {!data ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t load products. Please reload.</p>
        ) : !data.built ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            No sales data yet. On <Link href="/admin/quickbooks/customers" className="font-medium underline">QuickBooks customers</Link>, press
            Pull invoice history, then Rebuild sales summaries now. Until then every product would look unsold.
          </p>
        ) : (
          <>
            <p className="mt-4 text-sm text-gray-800">
              <span className="font-semibold">{r!.totals.none.toLocaleString()}</span> with no sales,{' '}
              <span className="font-semibold">{r!.totals.slow.toLocaleString()}</span> with 1–{SLOW_MAX_INVOICES} invoices, holding{' '}
              <span className="font-semibold">{money(r!.totals.valueCents)}</span> at list price
              {r!.totals.placeholderHidden > 0 && (
                <span className="text-gray-600"> · {r!.totals.placeholderHidden.toLocaleString()} more at the placeholder stock of {PLACEHOLDER_STOCK.toLocaleString()} left out</span>
              )}
              {data.builtAt && <span className="text-gray-600"> · sales as of {new Date(data.builtAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
            </p>

            <form method="get" className="mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-gray-200 bg-white p-3">
              <div>
                <label htmlFor="sm-sales" className="block text-xs font-medium text-gray-600">Sales</label>
                <select id="sm-sales" name="sales" defaultValue={f.sales} className={sel}>
                  <option value="both">None or slow</option>
                  <option value="none">No sales</option>
                  <option value="slow">1–{SLOW_MAX_INVOICES} invoices</option>
                </select>
              </div>
              <div>
                <label htmlFor="sm-show" className="block text-xs font-medium text-gray-600">On the storefront</label>
                <select id="sm-show" name="show" defaultValue={f.visibility} className={sel}>
                  <option value="all">All</option>
                  <option value="visible">Visible</option>
                  <option value="hidden">Hidden or inactive</option>
                </select>
              </div>
              <div>
                <label htmlFor="sm-dept" className="block text-xs font-medium text-gray-600">Department</label>
                <select id="sm-dept" name="dept" defaultValue={f.department} className={sel}>
                  <option value="">All</option>
                  {r!.departments.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <label className="inline-flex items-center gap-1.5 pb-1.5 text-sm text-gray-800">
                <input type="checkbox" name="placeholder" value="1" defaultChecked={f.placeholder} className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500" />
                Include placeholder stock ({PLACEHOLDER_STOCK.toLocaleString()})
              </label>
              <button type="submit" className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800">Apply</button>
              <a href={`/admin/api/slow-movers${filterQuery(f)}`} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50">
                Download CSV
              </a>
            </form>

            <p className="mt-3 text-sm text-gray-700">
              {r!.rows.length.toLocaleString()} product{r!.rows.length === 1 ? '' : 's'}
              {r!.rows.length > SHOWN ? ` (first ${SHOWN} shown; the CSV has all)` : ''}
            </p>
            <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="min-w-full">
                <caption className="sr-only">Slow-moving stock</caption>
                <thead className="bg-gray-50">
                  <tr>
                    <th scope="col" className={th}>Product</th>
                    <th scope="col" className={th}>Department</th>
                    <th scope="col" className={`${th} text-right`}>Stock</th>
                    <th scope="col" className={`${th} text-right`}>Value</th>
                    <th scope="col" className={`${th} text-right`}>Invoices (12 mo)</th>
                    <th scope="col" className={th}>Last sold</th>
                    <th scope="col" className={th}>Storefront</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {r!.rows.slice(0, SHOWN).map((p) => (
                    <tr key={p.id}>
                      <td className={td}>
                        <Link href={`/admin/products?q=${encodeURIComponent(p.sku || p.name)}`} className="text-gray-900 hover:text-red-700 hover:underline">{p.name}</Link>
                        <span className="ml-2 font-mono text-xs text-gray-500">{p.sku}</span>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>{p.department}</td>
                      <td className={`${td} text-right`}>
                        {p.stock.toLocaleString()}
                        {p.placeholder && <span className="ml-1 text-xs text-amber-800">placeholder</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap text-right`}>{p.priceCents > 0 ? money(p.valueCents) : '—'}</td>
                      <td className={`${td} text-right`}>{p.invoices}</td>
                      <td className={`${td} whitespace-nowrap`}>{p.lastSold ? day(p.lastSold) : 'Not in 12 months'}</td>
                      <td className={`${td} whitespace-nowrap ${p.visibility === 'visible' ? 'text-green-700' : 'text-gray-600'}`}>
                        {p.visibility === 'visible' ? 'Visible' : p.visibility === 'hidden' ? 'Hidden' : 'Inactive'}
                      </td>
                    </tr>
                  ))}
                  {r!.rows.length === 0 && (
                    <tr><td colSpan={7} className="px-3 py-6 text-center text-sm text-gray-600">Nothing matches these filters.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
