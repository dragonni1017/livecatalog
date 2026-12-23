import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { NO_RESULTS_PREFIX } from '@/lib/hidden-search-demand'
import { loadHiddenSearchDemand, loadNoResultEvents } from '@/lib/hidden-search-demand-load'
import { loadMissingCodeDemand } from '@/lib/missing-search-codes'
import ProductVisibilityToggle from '@/components/admin/ProductVisibilityToggle'
import { listSearchSynonyms } from '@/lib/search-synonyms'
import SynonymManager from './SynonymManager'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Zero-result searches' }

export const dynamic = 'force-dynamic'

interface EventRow {
  term: string | null
  created_at: string
}

interface QueryStat {
  query: string
  count: number
  last_seen: string
}

function formatDate(isoStr: string): string {
  const d = new Date(isoStr)
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export default async function ZeroResultsPage() {
  const db = getAdminClient()
  // Zero-result searches are stored as type='search' with term prefixed '[no_results] '
  // (to stay within the DB check constraint on the type column). All of them,
  // paged: a single .limit(1000) silently dropped the oldest.
  const rows = ((await loadNoResultEvents(db)) ?? []) as EventRow[]
  const hiddenDemand = await loadHiddenSearchDemand(db, rows)
  // Searched codes no catalog product has: QuickBooks items, L&Y barcodes.
  const missingCodes = await loadMissingCodeDemand(db, rows)
  // Search synonyms (migration 0099); null if the table isn't there yet.
  const synonyms = await listSearchSynonyms()

  const PREFIX = NO_RESULTS_PREFIX

  // Aggregate by query (case-insensitive, trimmed) — strip the prefix first
  const map = new Map<string, QueryStat>()
  for (const row of rows) {
    if (!row.term) continue
    const stripped = row.term.startsWith(PREFIX) ? row.term.slice(PREFIX.length) : row.term
    const key = stripped.toLowerCase().trim()
    if (!key) continue
    const existing = map.get(key)
    if (existing) {
      existing.count++
      if (row.created_at > existing.last_seen) {
        existing.last_seen = row.created_at
      }
    } else {
      map.set(key, { query: stripped.trim(), count: 1, last_seen: row.created_at })
    }
  }

  const stats: QueryStat[] = [...map.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 100)

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-4xl mx-auto px-4 py-10">
        {/* Header */}
        <div className="mb-6">
          <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700 transition-colors">
            ← Back to Dashboard
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-900">Zero-Result Searches</h1>
          <p className="mt-1 text-sm text-gray-500">
            Search terms that returned no products — these may be catalog gaps or typos.
          </p>
        </div>

        {/* Summary chips */}
        <div className="mb-6 flex flex-wrap gap-3 text-sm">
          <span className="rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-700">
            <span className="font-semibold text-gray-900">{stats.length}</span> unique queries
          </span>
          <span className="rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-500">
            All time
          </span>
        </div>

        {/* Hidden products customers searched for by SKU or barcode */}
        {hiddenDemand && hiddenDemand.length > 0 && (
          <section id="hidden" className="mb-8 scroll-mt-6">
            <h2 className="text-lg font-semibold text-gray-900">Hidden products customers searched for</h2>
            <p className="mt-1 mb-3 text-sm text-gray-500">
              {hiddenDemand.length} hidden product{hiddenDemand.length === 1 ? '' : 's'} searched by exact SKU or
              barcode, {hiddenDemand.reduce((n, r) => n + r.times, 0)} searches in all. The customer got
              nothing back each time. Click Hidden to show one (a $0 product stays hidden).
            </p>
            <div className="rounded-xl bg-white border border-gray-200 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <th className="px-4 py-3 text-left">Product</th>
                    <th className="px-4 py-3 text-right">Price</th>
                    <th className="px-4 py-3 text-right">Stock</th>
                    <th className="px-4 py-3 text-right">Searches</th>
                    <th className="px-4 py-3 text-right">Last</th>
                    <th className="px-4 py-3 text-left">Show</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {hiddenDemand.map(({ product: p, times, lastSearched }) => (
                    <tr key={p.id} className="hover:bg-gray-50 transition-colors">
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          {p.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.image_url} alt="" className="h-10 w-10 shrink-0 rounded object-cover bg-gray-100" />
                          ) : (
                            <div className="h-10 w-10 shrink-0 rounded bg-gray-100" />
                          )}
                          <div>
                            <p className="font-mono text-xs text-gray-500">{p.sku}</p>
                            <p className="text-gray-900">{p.name}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right text-gray-700">
                        {p.price_cents ? `$${(p.price_cents / 100).toFixed(2)}` : <span className="text-red-600">$0</span>}
                      </td>
                      <td className="px-4 py-2.5 text-right text-gray-700">{p.stock_qty ?? 0}</td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">{times}</td>
                      <td className="px-4 py-2.5 text-right text-gray-500 whitespace-nowrap">{formatDate(lastSearched)}</td>
                      <td className="px-4 py-2.5">
                        <ProductVisibilityToggle id={p.id} initialHidden />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {/* Codes customers searched for that no catalog product has */}
        {missingCodes && missingCodes.length > 0 && (
          <section id="missing" className="mb-8 scroll-mt-6">
            <h2 className="text-lg font-semibold text-gray-900">Searched for, but not in the catalog</h2>
            <p className="mt-1 mb-3 text-sm text-gray-500">
              {missingCodes.length} code{missingCodes.length === 1 ? '' : 's'} customers typed or scanned that no catalog product has:
              items QuickBooks sells that the catalog doesn&apos;t list (add the product); catalog products QuickBooks knows by a
              different barcode; and L &amp; Y barcodes (737879…) no product carries (find the product and add its barcode in
              Erply).
            </p>
            <div className="rounded-xl bg-white border border-gray-200 overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Codes searched for that no catalog product has</caption>
                <thead>
                  <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
                    <th scope="col" className="px-4 py-3 text-left">Code</th>
                    <th scope="col" className="px-4 py-3 text-left">Known as</th>
                    <th scope="col" className="px-4 py-3 text-right">Searches</th>
                    <th scope="col" className="px-4 py-3 text-right">Last</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {missingCodes.map((m) => (
                    <tr key={m.code} className="hover:bg-gray-50 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-xs text-gray-900">{m.code}</td>
                      <td className="px-4 py-2.5 text-gray-700">
                        {m.kind === 'other_barcode' ? (
                          <>
                            <span className="text-gray-900">In the catalog as <span className="font-mono text-xs">{m.catalogSku}</span>, with a different barcode</span>
                            <span className="ml-2 text-xs text-gray-500">(QuickBooks: {m.qb?.sales_desc || m.qb?.full_name})</span>
                          </>
                        ) : m.qb ? (
                          <>
                            <span className="text-gray-900">QuickBooks: {m.qb.sales_desc || m.qb.full_name}</span>
                            <span className="ml-2 font-mono text-xs text-gray-500">{m.qb.sku || m.qb.full_name}</span>
                            {m.qb.is_active === false && <span className="ml-2 text-xs text-amber-800">inactive in QuickBooks</span>}
                          </>
                        ) : (
                          <span className="text-gray-600">L &amp; Y barcode: no product has it</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-semibold text-gray-900">{m.times}</td>
                      <td className="px-4 py-2.5 text-right text-gray-500 whitespace-nowrap">{formatDate(m.lastSearched)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <h2 className="mb-3 text-lg font-semibold text-gray-900">All zero-result searches</h2>

        {stats.length === 0 && (
          <div className="mb-8 rounded-xl bg-white border border-gray-200 px-6 py-12 text-center">
            <p className="text-sm text-gray-500">
              No zero-result searches recorded yet. They&apos;ll appear here once the search
              autosuggest is active.
            </p>
          </div>
        )}
        <SynonymManager
          terms={stats.map((st) => ({ query: st.query, count: st.count, lastSeen: formatDate(st.last_seen) }))}
          initialSynonyms={synonyms ?? []}
          loadError={synonyms === null}
        />
      </div>
    </div>
  )
}
