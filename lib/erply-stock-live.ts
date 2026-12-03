import type { getAdminClient } from '@/lib/supabase'
import { getErplyStock } from '@/lib/erply'
import { syncStockFromErply, type StockSyncResult } from '@/lib/product-sync'
import { finishJobRun, isJobPending, requestJobRun } from '@/lib/job-lock'
import { recordJobRun } from '@/lib/job-runs'

// Erply warehouse 1 stock -> catalog, between nightly syncs. Started by the
// Erply webhook (app/api/webhooks/erply, a register sale or stock change) and
// by the Web Connector's 15-minute call when a request is pending.
//
// It is the nightly sync's own stock step (syncStockFromErply: applies
// changes since its last run, so lyusa.app's own order decrements survive),
// under the STOCK_SYNC_LOCK lock that /api/sync also takes, so two runs never
// overlap and apply the same change twice. Requests closer together than
// MIN_GAP_SECONDS are marked pending instead: a full stock read is ~15 Erply
// calls and Erply allows ~1,000 an hour for the whole account.

type Db = ReturnType<typeof getAdminClient>

export const STOCK_SYNC_LOCK = 'erply_stock_sync'
export const LOCK_SECONDS = 240
export const MIN_GAP_SECONDS = 180
export const LIVE_STOCK_JOB = 'erply_stock_live'

/** Runs the stock sync now if it may; 'queued' leaves it pending for a later caller. */
export async function requestLiveStockSync(db: Db, trigger: string, details: Record<string, unknown> = {}): Promise<'ran' | 'queued' | 'failed'> {
  if ((await requestJobRun(db, STOCK_SYNC_LOCK, { lockSeconds: LOCK_SECONDS, minGapSeconds: MIN_GAP_SECONDS })) === 'queued') return 'queued'
  const startedAt = Date.now()
  try {
    const result: StockSyncResult = await syncStockFromErply(await getErplyStock(1), db)
    try {
      const { checkLowStockAndNotify } = await import('@/lib/low-stock-alert')
      await checkLowStockAndNotify(db)
    } catch (err) {
      console.error('[erply-stock-live] low-stock check failed:', err)
    }
    await recordJobRun(db, {
      job: LIVE_STOCK_JOB,
      status: result.errors.length ? 'error' : 'ok',
      startedAt,
      message: `${trigger}: ${result.changed} products changed${result.errors.length ? `, ${result.errors.length} errors: ${result.errors[0].sku} ${result.errors[0].message}` : ''}`,
      details: { trigger, ...details, processed: result.processed, changed: result.changed, errors: result.errors.slice(0, 20) },
    })
    return 'ran'
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await recordJobRun(db, { job: LIVE_STOCK_JOB, status: 'error', startedAt, message: `${trigger}: ${message}`, details: { trigger, ...details } })
    return 'failed'
  } finally {
    await finishJobRun(db, STOCK_SYNC_LOCK)
  }
}

/** Web Connector hook: run a pending request (a webhook that arrived too soon after the last run). */
export async function runPendingLiveStockSync(db: Db): Promise<'ran' | 'queued' | 'failed' | 'none'> {
  if (!(await isJobPending(db, STOCK_SYNC_LOCK))) return 'none'
  return requestLiveStockSync(db, 'pending (Web Connector)')
}

/**
 * The nightly /api/sync's stock step under the same lock. Waits up to
 * waitMs for a webhook-started run to finish (one takes ~20-40s); min gap 0,
 * the nightly run always goes. Returns null if the lock never came free.
 */
export async function withStockSyncLock<T>(db: Db, fn: () => Promise<T>, waitMs = 60_000): Promise<T | null> {
  const until = Date.now() + waitMs
  for (;;) {
    let got: 'run' | 'queued'
    try {
      got = await requestJobRun(db, STOCK_SYNC_LOCK, { lockSeconds: LOCK_SECONDS, minGapSeconds: 0 })
    } catch (err) {
      // No lock table yet (migration 0090 not applied): run unlocked, as before.
      console.error('[erply-stock-live] lock unavailable, nightly stock step runs unlocked:', err)
      return fn()
    }
    if (got === 'run') break
    if (Date.now() >= until) return null
    await new Promise((r) => setTimeout(r, 5_000))
  }
  try {
    return await fn()
  } finally {
    await finishJobRun(db, STOCK_SYNC_LOCK)
  }
}

/** Top-level keys of the payload (and of its first row, if any), for the record. Never values. */
export function payloadShape(body: unknown): { keys: string[]; rowKeys?: string[] } {
  if (!body || typeof body !== 'object') return { keys: [] }
  const keys = Object.keys(body as Record<string, unknown>).slice(0, 40)
  const first = Object.values(body as Record<string, unknown>).find((v) => Array.isArray(v) && v.length && typeof v[0] === 'object') as Record<string, unknown>[] | undefined
  return first ? { keys, rowKeys: Object.keys(first[0]).slice(0, 40) } : { keys }
}
