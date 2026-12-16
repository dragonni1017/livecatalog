import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { listBackups, type Manifest } from '@/lib/backup'
import RunBackupButton from './RunBackupButton'
import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Backups' }

export const dynamic = 'force-dynamic'

const mb = (b: number) => `${(b / 1_048_576).toFixed(1)} MB`

// Nightly backups (lib/backup.ts, migration 0098). Lists what's in the private
// `backups` bucket; each file opens through a 5-minute signed link.
export default async function BackupsPage() {
  let bucketMissing = false
  let backups: { date: string; manifest: Manifest | null }[] = []
  let loadError: string | null = null
  try {
    ;({ bucketMissing, backups } = await listBackups(getAdminClient()))
  } catch (err) {
    loadError = err instanceof Error ? err.message : String(err)
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6">
        <Link href="/admin" className="text-sm text-red-600 hover:text-red-700">← Admin</Link>
        <h1 className="mt-1 text-2xl font-bold text-gray-900">Backups</h1>
        <p className="mt-1 text-sm text-gray-600">
          Nightly at 11:00 UTC (3–4 am Pacific), one file per table: orders, customers, returns, products, prices, settings
          and review queues. Kept 30 days, plus the 1st of each month for a year.
        </p>
      </div>

      {bucketMissing ? (
        <p className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Backups aren&apos;t set up yet: run <code className="font-mono">supabase/migrations/0098_backups.sql</code> in the
          Supabase SQL editor, then click Run backup now.
        </p>
      ) : (
        <div className="mb-6"><RunBackupButton /></div>
      )}
      {loadError && <p className="mb-6 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">Couldn&apos;t list backups: {loadError}</p>}

      {!bucketMissing && !loadError && backups.length === 0 && (
        <p className="rounded-lg border border-gray-200 bg-white px-4 py-6 text-center text-sm text-gray-600">No backups yet.</p>
      )}

      {backups.length > 0 && (
        <ul className="space-y-3">
          {backups.map(({ date, manifest: m }) => (
            <li key={date} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-2">
                  <span className="font-semibold text-gray-900">{date}</span>
                  <span className="text-sm text-gray-600">
                    {m ? `${m.tables.length} tables · ${m.totalRows.toLocaleString('en-US')} rows · ${mb(m.totalBytes)}${m.skipped.length ? ` · ${m.skipped.length} skipped` : ''}` : 'Incomplete: no manifest (the run did not finish)'}
                  </span>
                </summary>
                {m && (
                  <table className="mt-3 w-full text-sm">
                    <caption className="sr-only">Files in the {date} backup</caption>
                    <thead>
                      <tr className="text-left text-xs text-gray-600">
                        <th className="py-1 font-medium">Table</th>
                        <th className="py-1 text-right font-medium">Rows</th>
                        <th className="py-1 text-right font-medium">Size</th>
                        <th className="py-1 text-right font-medium"><span className="sr-only">Download</span></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {m.tables.map((t) => (
                        <tr key={t.table}>
                          <td className="py-1 font-mono text-xs text-gray-900">{t.table}</td>
                          <td className="py-1 text-right tabular-nums">{t.rows.toLocaleString('en-US')}</td>
                          <td className="py-1 text-right tabular-nums text-gray-600">{(t.bytes / 1024).toFixed(0)} KB</td>
                          <td className="py-1 text-right">
                            {t.file && (
                              <a href={`/admin/api/backups?file=${encodeURIComponent(t.file)}`} className="text-xs text-red-600 hover:text-red-700">
                                Download<span className="sr-only"> {t.table} from {date}</span>
                              </a>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {m && m.skipped.length > 0 && (
                  <p className="mt-2 text-xs text-gray-600">Skipped (not in the database): {m.skipped.map((s) => s.table).join(', ')}</p>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="restore-heading" className="mt-8 rounded-xl border border-gray-200 bg-gray-50 p-5 text-sm text-gray-700">
        <h2 id="restore-heading" className="mb-2 text-base font-semibold text-gray-900">Restoring a table</h2>
        <p>Deliberately not one click. To undo a bad change to one table:</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>Pick the last backup from before the change.</li>
          <li>
            From the project folder, dry run:{' '}
            <code className="font-mono text-xs">node scripts/restore-from-backup.mjs --date=YYYY-MM-DD --table=products</code>. It
            lists which rows would be put back or changed, and writes that list to a CSV. Nothing is written.
          </li>
          <li>Check the list (add <code className="font-mono text-xs">--only=id1,id2</code> to restore just some rows).</li>
          <li>Run it again with <code className="font-mono text-xs">--apply</code>. It never deletes rows, and logs every change.</li>
        </ol>
      </section>
    </div>
  )
}
