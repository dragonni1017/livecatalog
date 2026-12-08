// QuickBooks' sales rep list (migration 0108): who each Rep code is. Pulled by
// the Web Connector (app/api/qbwc/route.ts, sales_rep_query) the first time
// and then weekly, or on request from /admin/customer-reps. Shown next to
// each code there, and used for the suggested rep login
// (lib/rep-code-suggestions.ts).
import { buildSalesRepQueryRq, type QbSalesRep } from '@/lib/qbxml'
import { shouldAutoRequestItemPull } from '@/lib/qb-changes'
import { initialsKey } from '@/lib/customer-reps'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any }

export const SALES_REP_PULL_EVERY_HOURS = 24 * 7

export interface SalesRepPullState {
  status: 'idle' | 'requested' | 'in_progress' | 'done' | 'error'
  requested_at: string | null
  completed_at: string | null
  error_message?: string | null
}

const isMissing = (e: { code?: string } | null | undefined) => !!e && (e.code === 'PGRST205' || e.code === '42P01')

/** null before migration 0108 or on any read error: the pull just doesn't run. */
export async function getSalesRepPullState(db: Db): Promise<SalesRepPullState | null> {
  const { data, error } = await db.from('qb_sales_rep_pull_state').select('status, requested_at, completed_at, error_message').eq('id', 1).maybeSingle()
  if (error) return null
  return data as SalesRepPullState | null
}

export async function updateSalesRepPullState(db: Db, patch: Record<string, unknown>) {
  await db.from('qb_sales_rep_pull_state').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', 1)
}

export const buildSalesRepPullRequest = () => buildSalesRepQueryRq()

/** Ask for a fresh pull. Refused while one is waiting or running. */
export async function requestSalesRepPull(db: Db, opts: { by: string; now?: Date }): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const at = (opts.now ?? new Date()).toISOString()
  const { data, error } = await db
    .from('qb_sales_rep_pull_state')
    .update({ status: 'requested', error_message: null, requested_at: at, completed_at: null, updated_at: at })
    .eq('id', 1)
    .not('status', 'in', '("requested","in_progress")')
    .select('id')
  if (isMissing(error)) return { ok: false, status: 503, error: 'Run migration 0108_qb_sales_reps.sql in the Supabase SQL editor first.' }
  if (error) throw new Error(error.message)
  if (!data?.length) return { ok: false, status: 409, error: 'A rep-name pull is already waiting or running.' }
  return { ok: true }
}

/** First time, then weekly. Never throws. */
export async function autoRequestSalesRepPull(db: Db, now = new Date()): Promise<boolean> {
  try {
    const s = await getSalesRepPullState(db)
    if (!shouldAutoRequestItemPull(s, now, SALES_REP_PULL_EVERY_HOURS)) return false
    return (await requestSalesRepPull(db, { by: 'qbwc weekly rep-name pull', now })).ok
  } catch {
    return false
  }
}

/**
 * Replace the stored list with what QuickBooks sent: every row carries every
 * key (bulk-upsert rule), keyed by the upper-cased code; codes QuickBooks no
 * longer has are removed. Returns an error message, or null.
 */
export async function storeSalesReps(db: Db, reps: QbSalesRep[], pulledAt = new Date().toISOString()): Promise<string | null> {
  const byCode = new Map<string, Record<string, unknown>>()
  for (const r of reps) {
    const k = initialsKey(r.initial)
    if (k) byCode.set(k, { initial: k, name: r.name ?? null, is_active: r.isActive ?? null, qb_list_id: r.listId ?? null, pulled_at: pulledAt })
  }
  if (byCode.size) {
    const { error } = await db.from('qb_sales_reps').upsert([...byCode.values()])
    if (error) return `Stored 0 of ${byCode.size} reps: ${error.message}`
  }
  const { error: delErr } = await db.from('qb_sales_reps').delete().lt('pulled_at', pulledAt)
  if (delErr) console.error('[qbwc] dropping old sales reps failed:', delErr.message)
  return null
}

export interface QbRepName {
  name: string | null
  isActive: boolean | null
}

/** Code -> name / active, for /admin/customer-reps. Empty before migration 0108 or on error. */
export async function loadQbRepNames(db: Db): Promise<{ byCode: Map<string, QbRepName>; pulledAt: string | null }> {
  const [{ data, error }, state] = await Promise.all([
    db.from('qb_sales_reps').select('initial, name, is_active').order('initial'),
    getSalesRepPullState(db),
  ])
  if (error) return { byCode: new Map(), pulledAt: null }
  const byCode = new Map<string, QbRepName>()
  for (const r of (data ?? []) as { initial: string; name: string | null; is_active: boolean | null }[]) byCode.set(initialsKey(r.initial), { name: r.name, isActive: r.is_active })
  return { byCode, pulledAt: state?.completed_at ?? null }
}
