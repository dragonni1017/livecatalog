// Nightly clean-up of the tables that otherwise grow forever, so the database
// stays well under the Supabase free plan's 500 MB (user decision 2026-12-08:
// recent data is worth more than all of it). Runs from /api/cron/backup right
// after a successful backup, so a fresh copy exists first; a failed backup
// means no clean-up that night. DATA_RETENTION=off turns it off.
//
// Kept forever regardless of age: the hide / keep-hidden decisions that
// /admin/show-review reads back (lib/show-review.ts). Deleting those would
// bring products someone already decided to keep hidden back for review.
import { HIDE_ACTION, SHOW_REVIEW_KEEP, SHOW_REVIEW_REOPEN, VISIBILITY_ACTION } from '@/lib/show-review'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

/** audit_log action the cron writes after each clean-up (read back by lib/job-health.ts). */
export const DATA_RETENTION_ACTION = 'data_retention'

export interface RetentionRule {
  table: string
  /** Timestamp column the age is measured on. */
  column: string
  days: number
  what: string
  /** audit_log actions that are never deleted. */
  keepActions?: string[]
}

export const RETENTION: RetentionRule[] = [
  { table: 'qb_sessions', column: 'opened_at', days: 30, what: 'QuickBooks Web Connector visits' },
  { table: 'analytics_events', column: 'created_at', days: 183, what: 'page views and searches' },
  { table: 'webhook_deliveries', column: 'created_at', days: 30, what: 'webhook deliveries (migration 0113)' },
  { table: 'audit_log', column: 'created_at', days: 365, what: 'change history', keepActions: [SHOW_REVIEW_KEEP, SHOW_REVIEW_REOPEN, HIDE_ACTION, VISIBILITY_ACTION] },
]

export interface RetentionResult {
  table: string
  deleted: number | null
  error?: string
}

export const cutoffIso = (days: number, now = new Date()) => new Date(now.getTime() - days * 864e5).toISOString()

/** Deletes rows older than each rule's window. One table failing doesn't stop the others. */
export async function runRetention(db: Db, now = new Date(), rules = RETENTION): Promise<RetentionResult[]> {
  const out: RetentionResult[] = []
  for (const r of rules) {
    try {
      let q = db.from(r.table).delete({ count: 'exact' }).lt(r.column, cutoffIso(r.days, now))
      if (r.keepActions?.length) q = q.not('action', 'in', `(${r.keepActions.map((a) => `"${a}"`).join(',')})`)
      const { count, error } = await q
      out.push(error ? { table: r.table, deleted: null, error: error.message } : { table: r.table, deleted: count ?? 0 })
    } catch (err) {
      out.push({ table: r.table, deleted: null, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}

/** One line for the audit log / cron response, e.g. "qb_sessions 6,412; analytics_events 0; audit_log 0". */
export const retentionSummary = (rs: RetentionResult[]) =>
  rs.map((r) => `${r.table} ${r.deleted === null ? `failed (${r.error})` : r.deleted.toLocaleString('en-US')}`).join('; ')
