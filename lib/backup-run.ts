import type { getAdminClient } from '@/lib/supabase'
import { BackupBucketMissing, runBackup, type Manifest } from '@/lib/backup'
import { finishJobRun, requestJobRun } from '@/lib/job-lock'
import { recordJobRun } from '@/lib/job-runs'

// One backup run with a lock (lib/job-lock.ts: the nightly cron and "Run
// backup now" can't overlap) and a job_runs row (job 'backup') for the
// dashboard's Background jobs panel. Never throws.

type Db = ReturnType<typeof getAdminClient>
export const BACKUP_JOB = 'backup'

export type BackupRunResult =
  | { status: 'ok'; manifest: Manifest }
  | { status: 'busy'; message: string }
  | { status: 'error'; message: string }

export async function runAndRecordBackup(db: Db, source: string): Promise<BackupRunResult> {
  const startedAt = Date.now()
  try {
    // 15-minute lock (a run takes a minute or two); 5 minutes between starts.
    if ((await requestJobRun(db, BACKUP_JOB, { lockSeconds: 900, minGapSeconds: 300 })) !== 'run') {
      return { status: 'busy', message: 'A backup is already running or just ran. Try again in a few minutes.' }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await recordJobRun(db, { job: BACKUP_JOB, status: 'error', startedAt, message, details: { source } })
    return { status: 'error', message }
  }
  try {
    const manifest = await runBackup(db)
    const message = `${manifest.tables.length} tables, ${manifest.totalRows.toLocaleString('en-US')} rows, ${(manifest.totalBytes / 1_048_576).toFixed(1)} MB${manifest.skipped.length ? `; ${manifest.skipped.length} skipped` : ''}${manifest.pruned.length ? `; pruned ${manifest.pruned.length} old` : ''}`
    await recordJobRun(db, { job: BACKUP_JOB, status: 'ok', startedAt, message, details: { source, date: manifest.date, tables: manifest.tables.length, totalRows: manifest.totalRows, totalBytes: manifest.totalBytes, skipped: manifest.skipped.map((s) => s.table) } })
    return { status: 'ok', manifest }
  } catch (err) {
    const message = err instanceof BackupBucketMissing ? err.message : `Backup failed: ${err instanceof Error ? err.message : String(err)}`
    console.error('[backup]', message)
    await recordJobRun(db, { job: BACKUP_JOB, status: 'error', startedAt, message, details: { source } })
    return { status: 'error', message }
  } finally {
    await finishJobRun(db, BACKUP_JOB)
  }
}
