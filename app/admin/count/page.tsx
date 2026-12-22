import Link from 'next/link'
import type { Metadata } from 'next'
import { getAdminClient } from '@/lib/supabase'
import StockCountStart, { type CountSuggestion, type CountTargetOption } from '@/components/admin/StockCountStart'
import { loadCountPlan, type LoadedPlan } from '@/lib/count-plan-load'
import { sessionSuggestion } from '@/lib/count-plan'
import { loadProgress, STALE_DAYS, type CountProgress } from '@/lib/stock-count-progress'

export const metadata: Metadata = { title: 'Stock count' }

export const dynamic = 'force-dynamic'

// Stock counting (docs/STOCK-COUNT-PLAN.md, migration 0121): resume an open
// count or start one for a bin (scan its label or pick it) or, until the bin
// sheet is uploaded, a category's products with no bin. Phone-first.

export default async function StockCountPage() {
  const db = getAdminClient()
  const products: { pick_bin_id: string | null; category_id: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('products').select('pick_bin_id, category_id').eq('is_active', true).order('id').range(from, from + 999)
    if (error) break
    products.push(...((data ?? []) as typeof products))
    if (!data || data.length < 1000) break
  }
  const perBin = new Map<string, number>()
  const perCat = new Map<string, number>()
  for (const p of products) {
    if (p.pick_bin_id) perBin.set(p.pick_bin_id, (perBin.get(p.pick_bin_id) ?? 0) + 1)
    else if (p.category_id) perCat.set(String(p.category_id), (perCat.get(String(p.category_id)) ?? 0) + 1)
  }
  const [{ data: bins }, { data: cats }, { data: counts, error: countsErr }] = await Promise.all([
    perBin.size ? db.from('bins').select('id, code').in('id', [...perBin.keys()]) : Promise.resolve({ data: [] }),
    db.from('categories').select('id, name').order('name'),
    db.from('stock_counts').select('id, label, status, started_by, started_at').in('status', ['open', 'submitted']).order('started_at', { ascending: false }).limit(20),
  ])
  const binOptions: CountTargetOption[] = ((bins ?? []) as { id: string; code: string }[])
    .map((b) => ({ id: b.id, label: b.code, products: perBin.get(b.id) ?? 0 }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
  const catOptions: CountTargetOption[] = ((cats ?? []) as { id: string; name: string }[])
    .filter((c) => perCat.get(String(c.id)))
    .map((c) => ({ id: String(c.id), label: c.name, products: perCat.get(String(c.id)) ?? 0 }))
  const open = (counts ?? []) as { id: string; label: string; status: string; started_by: string; started_at: string }[]
  const [progress, plan]: [CountProgress | null, LoadedPlan | null] = countsErr ? [null, null] : await Promise.all([
    loadProgress(db).catch(() => null),
    // The planner's top sessions (docs/COUNT-PLANNER-PLAN.md); the old
    // bin/category list if it can't load.
    loadCountPlan(db).catch((err) => { console.error('[admin/count] plan', err instanceof Error ? err.message : err); return null }),
  ])
  const next: CountSuggestion[] = plan
    ? plan.sessions.slice(0, 5).map((x) => sessionSuggestion(x, plan.totalValue))
    : (progress?.next ?? []).map((l) => ({ kind: l.kind, id: l.id, label: l.label, uncounted: l.neverCounted + l.stale }))
  const pct = progress && progress.products ? Math.round((progress.counted / progress.products) * 100) : 0

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-2xl px-4 py-6 sm:py-10">
        <Link href="/admin" className="text-sm text-gray-500 transition-colors hover:text-gray-700">← Back to Dashboard</Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-900">Stock count</h1>
        <p className="mt-1 text-sm text-gray-600">
          Count a bin (or a category&apos;s products with no bin yet) with the barcode scanner. Nothing reaches Erply until the
          count is reviewed and applied.
        </p>

        {countsErr ? (
          <p className="mt-6 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">Run migration 0121 first (stock count tables).</p>
        ) : (
          <>
            {progress && (
              <section className="mt-6" aria-labelledby="progress-h">
                <h2 id="progress-h" className="text-sm font-semibold uppercase tracking-wide text-gray-500">Progress</h2>
                <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
                  <div className="rounded-lg border border-gray-200 bg-white p-3"><div className="text-xl font-bold text-gray-900">{progress.counted.toLocaleString()}</div><div className="text-xs text-gray-500">of {progress.products.toLocaleString()} counted ({pct}%)</div></div>
                  <div className="rounded-lg border border-gray-200 bg-white p-3"><div className="text-xl font-bold text-amber-700">{progress.stillFake.toLocaleString()}</div><div className="text-xs text-gray-500">never counted, on placeholder stock (1000, 999 or 0)</div></div>
                  <div className="rounded-lg border border-gray-200 bg-white p-3"><div className="text-xl font-bold text-gray-700">{progress.stale.toLocaleString()}</div><div className="text-xs text-gray-500">counted over {STALE_DAYS} days ago</div></div>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-gray-200" role="img" aria-label={`${pct}% of products counted`}>
                  <div className="h-full bg-green-600" style={{ width: `${pct}%` }} />
                </div>
                {progress.locations.length > 0 && (
                  <details className="mt-3 rounded-xl border border-gray-200 bg-white">
                    <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-gray-900">Every bin and category ({progress.locations.length})</summary>
                    {/* Focusable so keyboard users can scroll it sideways (axe scrollable-region-focusable). */}
                    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Count progress by bin and category">
                      <table className="w-full text-left text-sm">
                        <thead className="border-y border-gray-200 bg-gray-50 text-xs uppercase text-gray-500">
                          <tr><th className="px-3 py-2">Where</th><th className="px-3 py-2 text-right">Products</th><th className="px-3 py-2 text-right">Counted</th><th className="px-3 py-2 text-right">Never</th><th className="px-3 py-2 text-right">Stale</th><th className="px-3 py-2">Last counted</th></tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {progress.locations.map((l) => (
                            <tr key={`${l.kind}:${l.id}`}>
                              <td className="px-3 py-2"><span className={l.kind === 'bin' ? 'font-mono' : ''}>{l.label}</span>{l.kind === 'category' && <span className="ml-1 text-xs text-gray-500">(no bin)</span>}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{l.products}</td>
                              <td className="px-3 py-2 text-right tabular-nums">{l.counted}</td>
                              <td className={`px-3 py-2 text-right tabular-nums ${l.neverCounted ? 'font-semibold text-amber-700' : 'text-gray-500'}`}>{l.neverCounted}</td>
                              <td className="px-3 py-2 text-right tabular-nums text-gray-600">{l.stale}</td>
                              <td className="px-3 py-2 text-gray-600">{l.lastCounted ? new Date(l.lastCounted).toLocaleDateString() : 'never'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
              </section>
            )}
            {open.length > 0 && (
              <section className="mt-6">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-500">In progress</h2>
                <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
                  {open.map((c) => (
                    <li key={c.id}>
                      <Link href={`/admin/count/${c.id}`} className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50">
                        <span>
                          <span className="font-mono font-semibold text-gray-900">{c.label}</span>
                          <span className="block text-xs text-gray-500">{c.started_by} · {new Date(c.started_at).toLocaleString()}</span>
                        </span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${c.status === 'open' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'}`}>
                          {c.status === 'open' ? 'Counting' : 'Ready to review'}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <StockCountStart bins={binOptions} categories={catOptions} next={next} planned={!!plan} />
          </>
        )}
      </div>
    </div>
  )
}
