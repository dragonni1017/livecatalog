import type { getAdminClient } from '@/lib/supabase'
import { isWooConfigured, listWooProductStatuses, setWooProductStatuses } from '@/lib/woo'
import { capsFromEnv, planVisibility, type CatalogVisibility, type VisibilityCaps } from '@/lib/woo-visibility'

// One WordPress show/hide run (lib/woo-visibility.ts plans it), shared by its
// three triggers:
//   - GET /api/cron/woo-visibility: the GitHub hourly schedule and the daily
//     Vercel cron. GitHub drops most scheduled runs: 1 of ~43 hourly runs fired
//     in the first two days (2026-12-01..03);
//   - the QuickBooks Web Connector (app/api/qbwc), which calls in every 15
//     minutes around the clock, via maybeRunWooVisibility: the reliable hourly;
//   - POST /admin/api/woo-visibility: "Apply anyway" on a refused run.
//
// Safety: DRY unless WOO_VISIBILITY_MODE=apply; a run over the caps writes
// nothing; one audit_log row per changed product and a woo_visibility_runs row
// per run (migration 0083), shown on /admin/sync.

type Db = ReturnType<typeof getAdminClient>

export interface WooVisibilityRunOptions {
  /** Plan only, even when WOO_VISIBILITY_MODE=apply. */
  forceDry?: boolean
  /** Raise the caps for this run only ("Apply anyway"); never lowers them. */
  allow?: { publish?: number; draft?: number }
  performedBy: string
}

export interface WooVisibilityRunResult {
  httpStatus: number
  body: Record<string, unknown>
}

/** Caps for one run: the env caps, raised to an admin's explicit allowance. */
export function runCaps(env: Record<string, string | undefined>, allow?: WooVisibilityRunOptions['allow']): VisibilityCaps {
  const caps = capsFromEnv(env)
  const n = (v: number | undefined) => (Number.isInteger(v) && v! > 0 ? v! : 0)
  return { maxDraft: Math.max(caps.maxDraft, n(allow?.draft)), maxPublish: Math.max(caps.maxPublish, n(allow?.publish)) }
}

export async function runWooVisibility(db: Db, opts: WooVisibilityRunOptions): Promise<WooVisibilityRunResult> {
  if (!isWooConfigured()) {
    return { httpStatus: 503, body: { ok: false, skipped: 'WooCommerce is not configured here (WOO_STORE_URL / WOO_CONSUMER_KEY / WOO_CONSUMER_SECRET).' } }
  }
  const mode: 'dry' | 'apply' = !opts.forceDry && process.env.WOO_VISIBILITY_MODE === 'apply' ? 'apply' : 'dry'
  const startedAt = new Date().toISOString()

  const record = async (row: Record<string, unknown>) => {
    const { error } = await db.from('woo_visibility_runs').insert({ mode, started_at: startedAt, ...row })
    if (error) console.error('[woo-visibility] could not record the run:', error.message)
  }

  try {
    // Catalog: every product, paged (a short read would look like "hide everything",
    // which the caps also catch).
    const catalog: (CatalogVisibility & { id: string })[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await db.from('products').select('id, sku, is_active, manually_hidden, price_cents').order('id').range(from, from + 999)
      if (error) throw new Error(`catalog read failed: ${error.message}`)
      catalog.push(...(data ?? []))
      if (!data || data.length < 1000) break
    }
    if (catalog.length === 0) throw new Error('catalog read returned no products')

    const woo = await listWooProductStatuses()
    const plan = planVisibility(catalog, woo, runCaps(process.env, opts.allow))
    const summary = { woo_products: woo.length, to_draft: plan.toDraft, to_publish: plan.toPublish }
    const sample = plan.changes.slice(0, 200).map((c) => ({ sku: c.sku, from: c.from, to: c.to, reason: c.reason }))

    if (plan.refused) {
      await record({ status: 'refused', ...summary, details: { changes: sample }, message: `Refused: ${plan.refused}. Nothing was written.` })
      return { httpStatus: 409, body: { ok: false, mode, refused: plan.refused, ...summary } }
    }
    if (mode === 'dry' || plan.changes.length === 0) {
      await record({ status: 'ok', ...summary, details: { changes: sample }, message: mode === 'dry' ? 'Dry run: nothing written.' : 'Nothing to change.' })
      return { httpStatus: 200, body: { ok: true, mode, ...summary, changes: sample } }
    }

    // Apply: audit rows first (a failure stops the run), then the status writes.
    const idBySku = new Map(catalog.map((p) => [String(p.sku ?? '').trim().toUpperCase(), p.id]))
    const { error: auditErr } = await db.from('audit_log').insert(plan.changes.map((c) => ({
      action: c.to === 'draft' ? 'woo_product_drafted' : 'woo_product_published',
      entity_type: 'product',
      entity_id: idBySku.get(c.sku.trim().toUpperCase()) ?? c.sku,
      entity_label: c.sku,
      old_value: `woo #${c.wooId} ${c.from}`,
      new_value: `${c.to} (${c.reason})`,
      performed_by: opts.performedBy,
    })))
    if (auditErr) throw new Error(`audit write failed: ${auditErr.message}`)

    const results = await setWooProductStatuses(plan.changes.map((c) => ({ id: c.wooId, status: c.to })))
    let drafted = 0, published = 0
    const failures: string[] = []
    for (const c of plan.changes) {
      const r = results.get(c.wooId)
      if (r?.status === c.to) { if (c.to === 'draft') drafted++; else published++ }
      else failures.push(`${c.sku}: ${r?.error ?? `reads ${r?.status ?? 'nothing'}`}`)
    }
    await record({ status: failures.length ? 'partial' : 'ok', ...summary, drafted, published, failed: failures.length, details: { changes: sample, failures: failures.slice(0, 50) }, message: `Drafted ${drafted}, published ${published}${failures.length ? `, ${failures.length} failed` : ''}.` })
    return { httpStatus: 200, body: { ok: failures.length === 0, mode, ...summary, drafted, published, failures: failures.slice(0, 50) } }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Run failed'
    console.error('[woo-visibility] error:', message)
    await record({ status: 'error', message })
    return { httpStatus: 500, body: { ok: false, error: message } }
  }
}

/** Minutes between Web Connector-triggered runs. */
export const WOO_VISIBILITY_EVERY_MINUTES = 55

/** True when no run has started in the last WOO_VISIBILITY_EVERY_MINUTES. */
export function isWooVisibilityDue(lastStartedAt: string | null | undefined, now = new Date()): boolean {
  if (!lastStartedAt) return true
  const last = Date.parse(lastStartedAt)
  if (Number.isNaN(last)) return true
  return now.getTime() - last >= WOO_VISIBILITY_EVERY_MINUTES * 60_000
}

/**
 * The Web Connector's hourly run: runs only when the last one (from any
 * trigger) is 55+ minutes old. Off with WOO_VISIBILITY_QBWC=off.
 */
export async function maybeRunWooVisibility(db: Db, now = new Date()): Promise<boolean> {
  if (process.env.WOO_VISIBILITY_QBWC === 'off' || !isWooConfigured()) return false
  const { data, error } = await db.from('woo_visibility_runs').select('started_at').order('started_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw new Error(`could not read the last run: ${error.message}`)
  if (!isWooVisibilityDue((data as { started_at: string } | null)?.started_at, now)) return false
  await runWooVisibility(db, { performedBy: 'qbwc hourly /woo-visibility' })
  return true
}
