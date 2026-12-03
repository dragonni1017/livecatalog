import type { getAdminClient } from '@/lib/supabase'
import { recordJobRun } from '@/lib/job-runs'
import { integrationProblems, runErplyReadiness, type ReadinessReport } from '@/lib/erply-readiness'

// A recorded readiness run (weekly cron, Run now on /admin/erply-readiness):
// job_runs job 'erply_readiness', status ok unless an integration problem
// turned up (lib/erply-readiness.ts isIntegrationProblem) or the run failed.

export const READINESS_JOB = 'erply_readiness'

export async function runAndRecordReadiness(db: ReturnType<typeof getAdminClient>, performedBy: string): Promise<{ report: ReadinessReport | null; error: string | null }> {
  const startedAt = Date.now()
  try {
    const report = await runErplyReadiness(db)
    const broken = integrationProblems(report)
    await recordJobRun(db, {
      job: READINESS_JOB,
      status: broken.length ? 'error' : 'ok',
      startedAt,
      message: broken.length
        ? `${broken.length} integration problem(s): ${broken[0].text}`
        : `${report.problems.length} to-do item(s), no integration problems.`,
      details: { ...report, performedBy },
    })
    return { report, error: null }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Run failed'
    await recordJobRun(db, { job: READINESS_JOB, status: 'error', startedAt, message: `Check failed: ${message}`, details: { performedBy } })
    return { report: null, error: message }
  }
}
