import type { getAdminClient } from '@/lib/supabase'

// One job_runs row per run of a background job (migration 0089). Never
// throws: a missing table or a failed insert must not fail the job itself.

export type JobRunStatus = 'ok' | 'off' | 'refused' | 'error'

export async function recordJobRun(
  db: ReturnType<typeof getAdminClient>,
  row: { job: string; status: JobRunStatus; startedAt: Date | number | string; message?: string; details?: Record<string, unknown> },
): Promise<void> {
  try {
    const { error } = await db.from('job_runs').insert({
      job: row.job,
      status: row.status,
      started_at: new Date(row.startedAt).toISOString(),
      message: row.message ? row.message.slice(0, 500) : null,
      details: row.details ?? null,
    })
    if (error) console.error(`[job-runs] could not record ${row.job}:`, error.message)
  } catch (err) {
    console.error(`[job-runs] could not record ${row.job}:`, err)
  }
}
