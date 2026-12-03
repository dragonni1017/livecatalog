// Recent WordPress show/hide runs (migration 0083, /api/cron/woo-visibility).
// Server component; the page passes the rows in.

import WooVisibilityApplyAnyway from '@/components/admin/WooVisibilityApplyAnyway'

export interface WooVisibilityRun {
  id: number
  mode: 'dry' | 'apply'
  status: 'ok' | 'refused' | 'partial' | 'error'
  started_at: string
  woo_products: number
  to_draft: number
  to_publish: number
  drafted: number
  published: number
  failed: number
  message: string | null
  details: { changes?: { sku: string; to: string; reason: string }[] } | null
}

const BADGE: Record<WooVisibilityRun['status'], string> = {
  ok: 'bg-green-100 text-green-700',
  partial: 'bg-amber-100 text-amber-800',
  refused: 'bg-amber-100 text-amber-800',
  error: 'bg-red-100 text-red-700',
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export default function WooVisibilityRuns({ runs, loadFailed }: { runs: WooVisibilityRun[]; loadFailed: boolean }) {
  return (
    <section className="mt-10">
      <h2 className="text-lg font-semibold text-gray-900">WordPress show/hide</h2>
      <p className="mt-1 text-sm text-gray-500">
        Every hour, ly-usa.com&apos;s published/draft status is set to follow this catalog: hidden or $0 here means draft
        there. Erply&apos;s WordPress integration publishes every active Erply product, so this puts hidden ones back.
        A run that would change more than its limit is refused; if the numbers are expected, use Apply anyway.
      </p>
      {loadFailed ? (
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Couldn&apos;t load the history. If this is new, run <code className="font-mono">supabase/migrations/0083_woo_visibility_runs.sql</code>.
        </p>
      ) : runs.length === 0 ? (
        <p className="mt-3 text-sm text-gray-400">No runs yet.</p>
      ) : (
        <div className="mt-3 overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-gray-200 bg-gray-50 text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr><th className="px-3 py-2">When</th><th className="px-3 py-2">Result</th><th className="px-3 py-2">What it did</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {runs.map((r, i) => (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2 whitespace-nowrap text-gray-700">{when(r.started_at)}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${BADGE[r.status]}`}>{r.status}</span>
                    {r.mode === 'dry' && <span className="ml-1 rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-600">dry run</span>}
                  </td>
                  <td className="px-3 py-2 text-gray-700">
                    {r.mode === 'apply' && r.status !== 'refused'
                      ? `Drafted ${r.drafted}, published ${r.published}${r.failed ? `, ${r.failed} failed` : ''}`
                      : `Would draft ${r.to_draft}, publish ${r.to_publish}`}
                    {r.message && <div className="text-xs text-gray-500">{r.message}</div>}
                    {(r.details?.changes?.length ?? 0) > 0 && (
                      <div className="mt-1 text-xs text-gray-500">
                        {r.details!.changes!.slice(0, 5).map((c) => `${c.sku} → ${c.to}`).join(', ')}
                        {(r.details!.changes!.length > 5) && ` and ${r.details!.changes!.length - 5} more`}
                      </div>
                    )}
                    {i === 0 && r.status === 'refused' && <WooVisibilityApplyAnyway publish={r.to_publish} draft={r.to_draft} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
