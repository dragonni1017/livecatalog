import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { runAndRecordBackup } from '@/lib/backup-run'

// GET /api/cron/backup  (Vercel Cron, daily 11:00 UTC; vercel.json)
//
// Nightly backup of the business data to the private `backups` bucket
// (lib/backup.ts, migration 0098), then, only if it succeeded, the clean-up
// of tables that grow forever (lib/data-retention.ts). Also rebuilds the sales
// summaries when newer QuickBooks invoice lines exist. Every /api/* route is public
// (middleware.ts), so the CRON_SECRET bearer check is the only guard, and it
// fails closed (lib/request-auth.ts).

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  const r = await runAndRecordBackup(db, 'cron /api/cron/backup')
  // Sales summaries from QuickBooks invoice lines (lib/sales-stats.ts,
  // migration 0115): only when newer lines exist, whatever the backup did.
  let salesStats: string | null = null
  try {
    const { rebuildSalesStats, salesStatsStale } = await import('@/lib/sales-stats')
    if (await salesStatsStale(db)) {
      const s = await rebuildSalesStats(db)
      salesStats = s.message
      if (!s.ok) console.error('[cron/backup] sales summaries failed:', s.message)
    }
  } catch (err) {
    console.error('[cron/backup] sales summaries failed:', err instanceof Error ? err.message : err)
  }
  // Auto-skipped new QuickBooks items that have sold since go back to pending
  // (lib/qb-autoskip.ts). Never throws.
  const { reopenSoldAutoSkips } = await import('@/lib/qb-autoskip')
  const reopened = await reopenSoldAutoSkips(db)
  if (reopened) console.log(`[cron/backup] reopened ${reopened} auto-skipped QuickBooks new item(s) that sold`)
  if (r.status === 'ok') {
    // Only after a good backup: drop what's past its keep window (lib/data-retention.ts).
    let retention: string | null = null
    if (process.env.DATA_RETENTION !== 'off') {
      try {
        const { runRetention, retentionSummary, DATA_RETENTION_ACTION } = await import('@/lib/data-retention')
        const results = await runRetention(db)
        retention = retentionSummary(results)
        const { logAudit } = await import('@/lib/audit')
        await logAudit({ action: DATA_RETENTION_ACTION, entity_type: 'database', entity_label: 'nightly clean-up', new_value: retention, performed_by: 'cron /api/cron/backup' })
        if (results.some((x) => x.error)) console.error('[cron/backup] clean-up partly failed:', retention)
      } catch (err) {
        console.error('[cron/backup] clean-up failed (backup is fine):', err instanceof Error ? err.message : err)
      }
    }
    return NextResponse.json({ ok: true, date: r.manifest.date, rows: r.manifest.totalRows, bytes: r.manifest.totalBytes, retention, salesStats })
  }
  if (r.status === 'busy') return NextResponse.json({ ok: true, skipped: r.message, salesStats })
  return NextResponse.json({ ok: false, error: r.message, salesStats }, { status: 500 })
}
