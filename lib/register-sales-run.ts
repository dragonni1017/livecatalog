import type { getAdminClient } from '@/lib/supabase'
import { recordJobRun } from '@/lib/job-runs'

// Weekly register-sales watch (with the Monday Erply readiness cron): records
// how many register sales Erply has in the last 30 days, as job_runs
// 'register_sales'. The dashboard shows a warning once there are any: that's
// when in-store sales should go into the reorder rate (docs/REORDER-REPORT-PLAN.md
// phase 3). Never throws: a failure is recorded, not raised.

export const REGISTER_SALES_JOB = 'register_sales'
export const REGISTER_SALES_DAYS = 30

export async function runAndRecordRegisterSales(db: ReturnType<typeof getAdminClient>): Promise<void> {
  const startedAt = Date.now()
  try {
    const { getRegisterSales } = await import('@/lib/erply')
    const s = await getRegisterSales(REGISTER_SALES_DAYS)
    if (!s) {
      await recordJobRun(db, { job: REGISTER_SALES_JOB, status: 'off', startedAt, message: 'Erply is not configured.' })
      return
    }
    await recordJobRun(db, {
      job: REGISTER_SALES_JOB,
      status: 'ok',
      startedAt,
      message: s.documents
        ? `${s.documents} register sale(s), ${Math.round(s.pieces)} pieces in ${REGISTER_SALES_DAYS} days (latest ${s.lastDate}).`
        : `No register sales in ${REGISTER_SALES_DAYS} days.`,
      details: { documents: s.documents, pieces: s.pieces, lastDate: s.lastDate, days: REGISTER_SALES_DAYS },
    })
  } catch (err) {
    await recordJobRun(db, { job: REGISTER_SALES_JOB, status: 'error', startedAt, message: `Check failed: ${err instanceof Error ? err.message : String(err)}` })
  }
}
