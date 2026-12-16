import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { loadDbUsage, mb } from '@/lib/db-usage'
import { RETENTION } from '@/lib/data-retention'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Database size' }

export const dynamic = 'force-dynamic'

const KEEP: Record<string, string> = { 30: '30 days', 183: '6 months', 365: '1 year' }

// How full the database is against the Supabase plan (migration 0106,
// lib/db-usage.ts), its largest tables, and what keeps it from growing.
export default async function DatabasePage() {
  const usage = await loadDbUsage(getAdminClient())
  const bar = usage ? Math.min(100, usage.percent) : 0
  const tone = usage?.level === 'full' ? 'bg-red-600' : usage?.level === 'warn' ? 'bg-amber-500' : 'bg-green-600'

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto max-w-3xl px-4 py-8">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Database size</h1>

        {!usage ? (
          <p className="mt-6 rounded-md bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Can&apos;t read the size yet. Run migration 0106_db_usage.sql in the Supabase SQL editor.
          </p>
        ) : (
          <>
            <section aria-labelledby="size-h" className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
              <h2 id="size-h" className="sr-only">Size</h2>
              <p className="text-3xl font-bold text-gray-900">
                {mb(usage.databaseBytes)} <span className="text-base font-normal text-gray-600">of {mb(usage.limitBytes)} ({usage.percent}%)</span>
              </p>
              <div
                className="mt-3 h-3 w-full overflow-hidden rounded-full bg-gray-100"
                role="progressbar"
                aria-label="Database size"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={bar}
              >
                <div className={`h-full ${tone}`} style={{ width: `${bar}%` }} />
              </div>
              <p className="mt-3 text-sm text-gray-700">
                {usage.level === 'ok'
                  ? 'Plenty of room. The dashboard warns from 80%.'
                  : usage.level === 'warn'
                    ? 'Over 80% of the plan. Shorten the keep periods below, or move to a bigger plan.'
                    : 'Nearly full: Supabase may make the database read-only at the limit.'}{' '}
                The limit is the Supabase free plan&apos;s 500 MB (set DB_SIZE_LIMIT_MB if the plan changes).
              </p>
            </section>

            <section aria-labelledby="tables-h" className="mt-6">
              <h2 id="tables-h" className="text-lg font-semibold text-gray-900">Largest tables</h2>
              <div className="mt-2 overflow-x-auto rounded-xl border border-gray-200 bg-white">
                <table className="w-full text-sm">
                  <caption className="sr-only">The largest tables, with their indexes</caption>
                  <thead className="bg-gray-50 text-left text-xs text-gray-600">
                    <tr><th className="px-4 py-2">Table</th><th className="px-4 py-2 text-right">Size</th><th className="px-4 py-2 text-right">Share</th></tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {usage.tables.map((t) => (
                      <tr key={t.name}>
                        <td className="px-4 py-2 font-mono text-gray-900">{t.name}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-gray-900">{mb(t.bytes)}</td>
                        <td className="px-4 py-2 text-right tabular-nums text-gray-700">{Math.round((t.bytes / usage.databaseBytes) * 100)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        <section aria-labelledby="keep-h" className="mt-6 rounded-xl border border-gray-200 bg-white p-5 text-sm">
          <h2 id="keep-h" className="text-lg font-semibold text-gray-900">What keeps it small</h2>
          <p className="mt-1 text-gray-600">Deleted every night, right after a successful backup (lib/data-retention.ts):</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-gray-800">
            {RETENTION.map((r) => (
              <li key={r.table}>
                <span className="font-mono">{r.table}</span> ({r.what}): kept {KEEP[r.days] ?? `${r.days} days`}
                {r.keepActions?.length ? ', except hide / keep-hidden decisions, kept forever' : ''}
              </li>
            ))}
            <li><span className="font-mono">qb_invoices</span> (QuickBooks invoice history): the last 12 months, refreshed weekly</li>
            <li><span className="font-mono">qb_invoice_lines</span> (their line items, for reps&apos; &ldquo;Usually buys&rdquo;): the same 12 months, refreshed with them</li>
          </ul>
        </section>
      </div>
    </div>
  )
}
