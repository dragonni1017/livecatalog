import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { isWooConfigured, listWooProductStatuses, setWooProductStatuses } from '@/lib/woo'
import { capsFromEnv, planVisibility, type CatalogVisibility } from '@/lib/woo-visibility'

// GET /api/cron/woo-visibility   (hourly, from .github/workflows/woo-visibility.yml,
// plus a daily Vercel cron at 09:30 UTC, vercel.json, after the 08:00 sync: GitHub
// delays or drops scheduled runs, and none had fired 3 hours after the first
// deploy on 2026-12-01. Vercel Hobby only allows daily crons.)
//   ?dry=1   plan only, even when WOO_VISIBILITY_MODE=apply
//
// Makes ly-usa.com's published/draft status follow lyusa.app (lib/woo-visibility.ts):
// Erply's WooCommerce integration publishes every active Erply product, including
// ones the catalog hides and ones at $0. Status only; nothing else on a product
// is touched, nothing is deleted.
//
// Safety:
//   - every /api/* route is public (middleware.ts), so the CRON_SECRET bearer
//     check is the only guard, and it fails closed (lib/request-auth.ts);
//   - DRY unless WOO_VISIBILITY_MODE=apply;
//   - a run over the caps (WOO_VISIBILITY_MAX_DRAFT / _MAX_PUBLISH) writes
//     nothing, so a bad read can't mass-unpublish or mass-publish the store;
//   - one audit_log row per changed product, and a woo_visibility_runs row per run
//     (migration 0083), shown on /admin/sync.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isWooConfigured()) {
    return NextResponse.json({ ok: false, skipped: 'WooCommerce is not configured here (WOO_STORE_URL / WOO_CONSUMER_KEY / WOO_CONSUMER_SECRET).' }, { status: 503 })
  }
  const forceDry = new URL(request.url).searchParams.get('dry') === '1'
  const mode: 'dry' | 'apply' = !forceDry && process.env.WOO_VISIBILITY_MODE === 'apply' ? 'apply' : 'dry'
  const startedAt = new Date().toISOString()
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()

  const record = async (row: Record<string, unknown>) => {
    const { error } = await db.from('woo_visibility_runs').insert({ mode, started_at: startedAt, ...row })
    if (error) console.error('[cron/woo-visibility] could not record the run:', error.message)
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
    const plan = planVisibility(catalog, woo, capsFromEnv(process.env))
    const summary = { woo_products: woo.length, to_draft: plan.toDraft, to_publish: plan.toPublish }
    const sample = plan.changes.slice(0, 200).map((c) => ({ sku: c.sku, from: c.from, to: c.to, reason: c.reason }))

    if (plan.refused) {
      await record({ status: 'refused', ...summary, details: { changes: sample }, message: `Refused: ${plan.refused}. Nothing was written.` })
      return NextResponse.json({ ok: false, mode, refused: plan.refused, ...summary }, { status: 409 })
    }
    if (mode === 'dry' || plan.changes.length === 0) {
      await record({ status: 'ok', ...summary, details: { changes: sample }, message: mode === 'dry' ? 'Dry run: nothing written.' : 'Nothing to change.' })
      return NextResponse.json({ ok: true, mode, ...summary, changes: sample })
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
      performed_by: 'cron /api/cron/woo-visibility',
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
    return NextResponse.json({ ok: failures.length === 0, mode, ...summary, drafted, published, failures: failures.slice(0, 50) })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Run failed'
    console.error('[cron/woo-visibility] error:', message)
    await record({ status: 'error', message })
    return NextResponse.json({ ok: false, error: message }, { status: 500 })
  }
}
