/**
 * GET /api/sync
 *
 * Called by Vercel Cron once a day at 08:00 UTC (vercel.json; Hobby allows
 * daily crons only). Live against real Erply since ~2026-09-23. Pulls the
 * full product + inventory list from Erply and upserts it into Supabase.
 *
 * Security: requires  Authorization: Bearer {CRON_SECRET}  header.
 * Vercel Cron sends this automatically when CRON_SECRET is set in env vars.
 *
 * Without Erply credentials it skips the product sync entirely (a stub sync
 * would deactivate the catalog) and only runs the low-stock/abandoned-cart
 * checks.
 *
 * Every run (ok / partial / error / skipped) is recorded in sync_runs
 * (lib/sync-runs.ts) and shown on /admin/sync: Hobby keeps runtime logs for
 * one hour, so a 1 AM run's output is otherwise gone by morning.
 */

import { hasBearerSecret } from '@/lib/request-auth'
import { NextRequest, NextResponse } from 'next/server'
import { getErplyProducts, getErplyStock, isConfigured, syncPriceCents } from '@/lib/erply'
import { syncToSupabase, syncStockFromErply, type SyncProduct } from '@/lib/product-sync'
import { resolveErplyCategoryAlias } from '@/lib/erply-category-aliases'
import type { ImportResult } from '@/lib/types'
import { recordSyncRun } from '@/lib/sync-runs'
import { checkStockDrift } from '@/lib/stock-drift'
import { checkCertificateReminders } from '@/lib/cert-reminders'
import { withStockSyncLock } from '@/lib/erply-stock-live'

/**
 * Resale-certificate expiry emails (lib/cert-reminders.ts). Never throws; any
 * failed send is reported as an `error` so the run is recorded as partial.
 */
async function runCertReminders(db: Parameters<typeof checkCertificateReminders>[0]): Promise<Record<string, unknown>> {
  try {
    const r = await checkCertificateReminders(db)
    return r.failed ? { ...r, error: `${r.failed} certificate email(s) failed to send` } : { ...r }
  } catch (err) {
    console.error('[sync] certificate reminders failed (non-fatal):', err)
    return { error: String(err) }
  }
}

// Default Vercel function timeout (10s) isn't enough for the batched
// adjust_stock() calls a full-catalog stock sync makes (see
// syncStockFromErply in lib/product-sync.ts). 60s is the safe max for both
// Hobby and Pro plans without checking which tier this project is on —
// raise it (Pro allows up to 300s) if a real run still times out against
// the full ~3,000-product catalog.
// 300 since 2026-12-03: the stock step may wait up to a minute for a
// webhook-started stock sync to finish (lib/erply-stock-live.ts).
export const maxDuration = 300

function isAuthorized(request: NextRequest): boolean {
  // Fails closed when CRON_SECRET is unset -- see lib/request-auth.ts.
  return hasBearerSecret(request, 'CRON_SECRET')
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Guard: never run the sync in stub mode. getErplyProducts() returns only a
  // handful of demo products when Erply isn't configured, and syncToSupabase
  // deactivates every product NOT in the incoming batch — which would wipe the
  // entire live catalog. Skip entirely until real Erply credentials are set.
  if (!isConfigured()) {
    console.warn('[sync] Erply not configured — skipping product sync to avoid deactivating the catalog')
    // Still run the daily low-stock check against current DB stock — it's
    // decoupled from the (destructive, disabled) product sync.
    let lowStock: unknown = { skipped: 'not run' }
    let abandonedCarts: unknown = { skipped: 'not run' }
    try {
      const { getAdminClient } = await import('@/lib/supabase')
      const { checkLowStockAndNotify } = await import('@/lib/low-stock-alert')
      const { checkAbandonedCarts } = await import('@/lib/abandoned-cart')
      const db = getAdminClient()
      lowStock = await checkLowStockAndNotify(db)
      try {
        await checkAbandonedCarts(db)
        abandonedCarts = { ok: true }
      } catch (err) {
        console.error('[sync] abandoned-cart check failed (non-fatal):', err)
        abandonedCarts = { error: String(err) }
      }
    } catch (err) {
      console.error('[sync] low-stock check failed (non-fatal):', err)
    }
    try {
      const { getAdminClient } = await import('@/lib/supabase')
      const certReminders = await runCertReminders(getAdminClient())
      await recordSyncRun(getAdminClient(), {
        source: 'cron',
        startedAt: Date.now(),
        skippedReason: 'Erply not configured',
        details: { lowStock, abandonedCarts, certReminders },
      })
    } catch {
      // history is best-effort
    }
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: 'Erply not configured; product sync skipped to protect the catalog',
      lowStock,
      abandonedCarts,
      syncedAt: new Date().toISOString(),
    })
  }

  const startedAt = Date.now()
  // Outside the try so the failure path below can still record the run.
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()

  try {
    // 1. Pull products from Erply
    const erplyProducts = await getErplyProducts()

    // 2. Map Erply fields → our DB schema
    const products: SyncProduct[] = erplyProducts.map((p) => ({
      sku: p.sku,
      barcode: p.barcode,
      name: p.name,
      price_cents: syncPriceCents(p),
      case_price_cents: p.caseCents,
      description: p.description || null,
      stock_qty: p.stockQty,
      image_url: p.imageUrl,
      is_active: p.isActive,
      // Erply's raw groups are more granular than this catalog's
      // consolidated categories (e.g. "Tumblers" -> "Drinkware & Cups") --
      // see lib/erply-category-aliases.ts for the full mapping and why.
      category_name: resolveErplyCategoryAlias(p.categoryName),
    }))

    // 3. Upsert into Supabase
    // Erply's images aren't accessible yet and its inventory reads 0 across the
    // board (see docs/ERPLY-INTEGRATION-STATUS-HANDOFF.md) — don't let a real
    // sync null out working Cloudinary images or zero out real stock counts.
    // 'category' is skipped too: several categories are deliberate manual
    // carve-outs the alias map above can't fully capture (see
    // lib/erply-category-aliases.ts) — only set on first insert, never
    // reassigned on update, so this cron can't flatten curated categories
    // back on a schedule.
    // 'description' is insert-only for the same reason: descriptions are
    // catalog-owned (edited in /admin/cleanup and /admin/products), so a
    // new product starts with Erply's text and is never overwritten after.
    const result: ImportResult = await syncToSupabase(products, db, {
      skipFields: ['image_url', 'stock_qty', 'category', 'description'],
    })

    // 3b. Stock sync — separate from the upsert above, since blindly
    // overwriting stock_qty would clobber any order-fulfillment decrement
    // or manual admin edit made since the last run. See syncStockFromErply
    // in lib/product-sync.ts for the delta-anchored approach that avoids
    // that. Warehouse 1 ("L&Y USA") only — Dragon decided 2026-09-03 that
    // warehouse 2 ("Store LA") may be retail/in-store-only stock that
    // shouldn't be sold to wholesale catalog customers.
    let stockSync: unknown = { skipped: 'not run' }
    let stockDrift: unknown = { skipped: 'not run' }
    try {
      // Under the same lock as the webhook-started runs (lib/erply-stock-live.ts),
      // so the two never overlap and apply the same change twice.
      const erplyStock = await getErplyStock(1)
      const locked = await withStockSyncLock(db, () => syncStockFromErply(erplyStock, db))
      if (locked === null) throw new Error('a webhook-started stock sync held the lock for over a minute; skipped tonight')
      stockSync = locked
      // 3c. Did the stock sync leave the catalog matching Erply? Read-only,
      // from the stock already fetched; see lib/stock-drift.ts. A failure
      // here is reported as skipped, not as an error: it's a health check,
      // the run itself is unaffected.
      try {
        stockDrift = await checkStockDrift(erplyStock, db)
      } catch (err) {
        console.error('[sync] stock drift check failed (non-fatal):', err)
        stockDrift = { skipped: `check failed: ${err instanceof Error ? err.message : String(err)}` }
      }
    } catch (err) {
      console.error('[sync] stock sync failed (non-fatal to the rest of this run):', err)
      stockSync = { error: err instanceof Error ? err.message : String(err) }
    }

    // 4. Run daily auxiliary checks (low-stock + abandoned carts)
    let lowStock: unknown = { skipped: 'not run' }
    let abandonedCarts: unknown = { skipped: 'not run' }
    try {
      const { checkLowStockAndNotify } = await import('@/lib/low-stock-alert')
      lowStock = await checkLowStockAndNotify(db)
    } catch (err) {
      console.error('[sync] low-stock check failed (non-fatal):', err)
    }
    try {
      const { checkAbandonedCarts } = await import('@/lib/abandoned-cart')
      await checkAbandonedCarts(db)
      abandonedCarts = { ok: true }
    } catch (err) {
      console.error('[sync] abandoned-cart check failed (non-fatal):', err)
      abandonedCarts = { error: String(err) }
    }
    const certReminders = await runCertReminders(db)

    // 5. Products hidden only for want of a photo that got one some other way
    // (a script, a hand edit) go on the storefront (lib/photo-release.ts).
    let photoRelease: unknown = { skipped: 'not run' }
    try {
      const { releasePhotoHolds } = await import('@/lib/photo-release')
      const r = await releasePhotoHolds(db, { actor: 'cron /api/sync (photo added)' })
      photoRelease = r.unavailable ? { skipped: 'migration 0104 not applied' } : { shown: r.shown.map((s) => s.sku), held: r.held.map((h) => h.sku) }
    } catch (err) {
      console.error('[sync] photo release failed (non-fatal):', err)
      photoRelease = { error: err instanceof Error ? err.message : String(err) }
    }

    // 6. Photos not checked yet (set any way), a batch a night: results on
    // /admin/catalog-health (lib/photo-check.ts).
    let photoCheck: unknown = { skipped: 'not run' }
    try {
      const { checkNewPhotos } = await import('@/lib/photo-check')
      photoCheck = await checkNewPhotos(db, { limit: 150 })
    } catch (err) {
      console.error('[sync] photo check failed (non-fatal):', err)
      photoCheck = { error: err instanceof Error ? err.message : String(err) }
    }

    // 7. Name review rows whose product was renamed after they were queued:
    // updated or skipped, so Approve isn't refused (lib/name-review-refresh.ts).
    let nameReview: unknown = { skipped: 'not run' }
    try {
      const { refreshNameReview } = await import('@/lib/name-review-refresh')
      nameReview = await refreshNameReview(db)
    } catch (err) {
      console.error('[sync] name review refresh failed (non-fatal):', err)
      nameReview = { error: err instanceof Error ? err.message : String(err) }
    }

    const elapsed = Date.now() - startedAt
    console.log(`[sync] Done in ${elapsed}ms — inserted:${result.inserted} updated:${result.updated} deactivated:${result.deactivated} errors:${result.errors.length} stockSync:${JSON.stringify(stockSync)}`)
    await recordSyncRun(db, { source: 'cron', startedAt, result, details: { stockSync, stockDrift, lowStock, abandonedCarts, certReminders, photoRelease, photoCheck, nameReview } })

    return NextResponse.json({
      ok: true,
      syncedAt: new Date().toISOString(),
      durationMs: elapsed,
      lowStock,
      abandonedCarts,
      certReminders,
      stockSync,
      ...result,
    })
  } catch (err) {
    console.error('[sync] Failed:', err)
    await recordSyncRun(db, { source: 'cron', startedAt, failure: err })
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Unknown error' },
      { status: 500 },
    )
  }
}
