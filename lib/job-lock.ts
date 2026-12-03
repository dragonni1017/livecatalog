import type { getAdminClient } from '@/lib/supabase'

// One-at-a-time job locks (migration 0090). request_job_run answers 'run'
// (the caller now holds the lock) or 'queued' (busy, or too soon after the
// last start; pending is set so a later caller runs it). Always call
// finishJobRun after a 'run', success or not.

type Db = ReturnType<typeof getAdminClient>

export async function requestJobRun(db: Db, name: string, opts: { lockSeconds: number; minGapSeconds: number }): Promise<'run' | 'queued'> {
  const { data, error } = await db.rpc('request_job_run', { p_name: name, p_lock_seconds: opts.lockSeconds, p_min_gap_seconds: opts.minGapSeconds })
  if (error) throw new Error(`request_job_run failed (migration 0090?): ${error.message}`)
  return data === 'run' ? 'run' : 'queued'
}

export async function finishJobRun(db: Db, name: string): Promise<void> {
  const { error } = await db.rpc('finish_job_run', { p_name: name })
  if (error) console.error(`[job-lock] finish_job_run ${name} failed:`, error.message)
}

export async function isJobPending(db: Db, name: string): Promise<boolean> {
  const { data } = await db.from('job_locks').select('pending').eq('name', name).maybeSingle()
  return !!(data as { pending?: boolean } | null)?.pending
}
