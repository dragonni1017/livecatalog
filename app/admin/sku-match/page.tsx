import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadSkuMatch, type SkuMatchReport } from '@/lib/sku-match'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'SKU match' }

export const dynamic = 'force-dynamic'

const SHOWN = 300
const money = (cents: number) => '$' + Math.round(cents / 100).toLocaleString('en-US')
const day = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const th = 'px-3 py-2 text-left text-xs font-semibold text-gray-600'
const td = 'px-3 py-2 text-sm text-gray-800'
const csv = (part: string) => `/admin/api/sku-match?part=${part}`
const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50'

// SKU match report (lib/sku-match.ts): QuickBooks sales the catalog can't see.
export default async function SkuMatchPage() {
  let r: SkuMatchReport | null = null
  let failed = false
  try {
    r = await loadSkuMatch(getAdminClient())
  } catch (err) {
    console.error('[admin/sku-match]', err instanceof Error ? err.message : err)
    failed = true
  }
  const suggestions = r ? r.missing.filter((m) => m.suggestion) : []
  // "Add these" for the top 20 without a suggested match (New products takes ?skus=).
  const addTop = r ? r.missing.filter((m) => !m.suggestion).slice(0, 20).map((m) => m.sku) : []

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-6xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">SKU match</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          How many QuickBooks invoice lines (12 months) match a catalog SKU. Best Sellers, &ldquo;Customers also ordered&rdquo;,
          Usually buys, Due to reorder and Slow-moving stock only count matched lines. Report only.
        </p>

        {failed ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">Couldn&apos;t build the report. Please reload.</p>
        ) : !r ? (
          <p className="mt-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            No invoice lines yet. On <Link href="/admin/quickbooks/customers" className="font-medium underline">QuickBooks customers</Link>, press Pull invoice history.
          </p>
        ) : (
          <>
            <dl className="mt-5 grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <dt className="text-xs text-gray-600">Invoiced dollars matched</dt>
                <dd className="text-2xl font-bold text-gray-900">{r.totals.matchedShare === null ? '—' : `${Math.round(r.totals.matchedShare * 100)}%`}</dd>
                <dd className="text-xs text-gray-600">{money(r.totals.matchedCents)} of {money(r.totals.amountCents)}</dd>
              </div>
              <div className="rounded-lg border border-gray-200 bg-white p-4"><dt className="text-xs text-gray-600">QuickBooks SKUs not in the catalog</dt><dd className="text-2xl font-bold text-gray-900">{r.totals.missingSkus.toLocaleString()}</dd></div>
              <div className="rounded-lg border border-gray-200 bg-white p-4"><dt className="text-xs text-gray-600">Possible SKU mix-ups</dt><dd className="text-2xl font-bold text-gray-900">{suggestions.length.toLocaleString()}</dd></div>
              <div className="rounded-lg border border-gray-200 bg-white p-4"><dt className="text-xs text-gray-600">Selling, but hidden on the site</dt><dd className="text-2xl font-bold text-gray-900">{r.totals.hiddenProducts.toLocaleString()}</dd></div>
            </dl>

            <section aria-labelledby="sm-missing-h" className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="sm-missing-h" className="text-lg font-semibold text-gray-900">Selling in QuickBooks, not on the site</h2>
                <div className="flex flex-wrap gap-2">
                  {addTop.length > 0 && <Link href={`/admin/new-products?skus=${encodeURIComponent(addTop.join(','))}`} className={btn}>Add the top {addTop.length} on New products</Link>}
                  <a href={csv('missing')} className={btn}>Download CSV</a>
                </div>
              </div>
              <p className="mt-1 text-sm text-gray-600">Most stores first. Ones with a possible match below are left out of &ldquo;Add the top&rdquo;.</p>
              <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
                <table className="min-w-full">
                  <caption className="sr-only">QuickBooks SKUs with sales but no catalog product</caption>
                  <thead className="bg-gray-50"><tr>
                    <th scope="col" className={th}>QuickBooks item</th>
                    <th scope="col" className={`${th} text-right`}>Stores</th>
                    <th scope="col" className={`${th} text-right`}>Invoices</th>
                    <th scope="col" className={`${th} text-right`}>Invoiced</th>
                    <th scope="col" className={th}>Last sold</th>
                    <th scope="col" className={th}><span className="sr-only">Add</span></th>
                  </tr></thead>
                  <tbody className="divide-y divide-gray-100">
                    {r.missing.slice(0, SHOWN).map((m) => (
                      <tr key={m.sku}>
                        <td className={td}>
                          <span className="font-mono text-xs text-gray-900">{m.sku}</span>
                          {m.fullName && m.fullName.toUpperCase() !== m.sku && <span className="ml-2 text-xs text-gray-500">{m.fullName}</span>}
                          {m.description && <span className="block text-xs text-gray-600">{m.description}</span>}
                          {m.suggestion && <span className="block text-xs text-amber-800">Possible match: {m.suggestion.sku}</span>}
                        </td>
                        <td className={`${td} text-right`}>{m.stores}</td>
                        <td className={`${td} text-right`}>{m.invoices}</td>
                        <td className={`${td} whitespace-nowrap text-right`}>{money(m.amountCents)}</td>
                        <td className={`${td} whitespace-nowrap`}>{day(m.lastSold)}</td>
                        <td className={`${td} whitespace-nowrap`}>
                          <Link href={`/admin/new-products?skus=${encodeURIComponent(m.sku)}`} className="text-red-700 underline" aria-label={`Add ${m.sku} on New products`}>Add</Link>
                        </td>
                      </tr>
                    ))}
                    {r.missing.length === 0 && <tr><td colSpan={6} className="px-3 py-6 text-center text-sm text-gray-600">Every invoiced SKU is in the catalog.</td></tr>}
                  </tbody>
                </table>
              </div>
              {r.missing.length > SHOWN && <p className="mt-1 text-xs text-gray-600">First {SHOWN} of {r.missing.length.toLocaleString()} shown; the CSV has all.</p>}
            </section>

            <section aria-labelledby="sm-sug-h" className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="sm-sug-h" className="text-lg font-semibold text-gray-900">Possible SKU mix-ups</h2>
                {suggestions.length > 0 && <a href={csv('suggestions')} className={btn}>Download CSV</a>}
              </div>
              <p className="mt-1 text-sm text-gray-600">
                QuickBooks SKUs that match one catalog product once case, spaces, dashes and a unit ending (-PK, -CS, …) are ignored. Check
                each before fixing either side.
              </p>
              {suggestions.length === 0 ? (
                <p className="mt-2 text-sm text-gray-600">None found.</p>
              ) : (
                <ul className="mt-2 divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white text-sm">
                  {suggestions.slice(0, SHOWN).map((m) => (
                    <li key={m.sku} className="flex flex-wrap items-baseline justify-between gap-x-4 px-3 py-2">
                      <span>
                        QuickBooks <span className="font-mono">{m.sku}</span> → catalog{' '}
                        <Link href={`/admin/products?q=${encodeURIComponent(m.suggestion!.sku)}`} className="font-mono text-red-700 underline">{m.suggestion!.sku}</Link>{' '}
                        <span className="text-gray-600">{m.suggestion!.name}</span>
                      </span>
                      <span className="text-xs text-gray-600">{m.stores} stores · {money(m.amountCents)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="sm-hidden-h" className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="sm-hidden-h" className="text-lg font-semibold text-gray-900">Selling, but hidden on the site</h2>
                {r.hidden.length > 0 && <a href={csv('hidden')} className={btn}>Download CSV</a>}
              </div>
              <p className="mt-1 text-sm text-gray-600">Catalog products QuickBooks is still invoicing, but that are hidden or inactive on the website.</p>
              {r.hidden.length === 0 ? (
                <p className="mt-2 text-sm text-gray-600">None.</p>
              ) : (
                <div className="mt-2 overflow-x-auto rounded-lg border border-gray-200 bg-white">
                  <table className="min-w-full">
                    <caption className="sr-only">Hidden or inactive products with QuickBooks sales</caption>
                    <thead className="bg-gray-50"><tr>
                      <th scope="col" className={th}>Product</th>
                      <th scope="col" className={th}>On the site</th>
                      <th scope="col" className={`${th} text-right`}>Stores</th>
                      <th scope="col" className={`${th} text-right`}>Invoiced</th>
                      <th scope="col" className={th}>Last sold</th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {r.hidden.slice(0, SHOWN).map((h) => (
                        <tr key={h.productId}>
                          <td className={td}>
                            <Link href={`/admin/products?q=${encodeURIComponent(h.sku || h.name)}`} className="text-gray-900 underline decoration-gray-400 underline-offset-2 hover:text-red-700">{h.name}</Link>
                            <span className="ml-2 font-mono text-xs text-gray-500">{h.sku}</span>
                          </td>
                          <td className={`${td} whitespace-nowrap`}>{h.visibility === 'hidden' ? 'Hidden' : 'Inactive'}</td>
                          <td className={`${td} text-right`}>{h.stores}</td>
                          <td className={`${td} whitespace-nowrap text-right`}>{money(h.amountCents)}</td>
                          <td className={`${td} whitespace-nowrap`}>{day(h.lastSold)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  )
}
