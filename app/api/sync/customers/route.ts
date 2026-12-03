/**
 * GET /api/sync/customers
 *
 * Daily Vercel cron (vercel.json, 09:00 UTC, an hour after the product sync):
 * reconciles Erply and ly-usa.com (WooCommerce) customers. The logic and its
 * invariants are in lib/customer-sync.ts.
 *
 *   GET /api/sync/customers            -> dry run: reads both sides, counts
 *                                         what it would do, writes nothing
 *   GET /api/sync/customers?apply=true -> real writes, only with
 *                                         SYNC_CUSTOMERS_ENABLED=true
 *
 * Switches (Vercel env):
 *   SYNC_CUSTOMERS_ENABLED=true     apply mode at all. The cron calls with
 *                                   ?apply=true, so until this is set every
 *                                   cron run returns "skipped".
 *   SYNC_CUSTOMERS_CREATE_WOO=true  also create ly-usa.com accounts. Off by
 *                                   default: ly-usa.com's "New account" email
 *                                   is on (checked 2026-12-03), so each one
 *                                   emails the customer.
 *   SYNC_CUSTOMERS_MAX_CREATE=n     an apply run that would create more than n
 *                                   on either side writes nothing (default 50).
 *
 * Kill switch history: off since 2026-08-07, when the first live runs created
 * 1,121 duplicate Erply customers (docs/memory/project-erply-duplicate-customer-incident.md).
 * Every /api/* route is public (middleware.ts), so the CRON_SECRET bearer
 * check is the only guard, and it fails closed (lib/request-auth.ts).
 */

import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { getErplyCustomers, createErplyCustomer, isConfigured as isErplyConfigured } from '@/lib/erply'
import { getAllWooCustomers, createWooCustomer, updateWooCustomerRole, isWooConfigured } from '@/lib/woo'
import { getAdminClient } from '@/lib/supabase'
import { recordJobRun, type JobRunStatus } from '@/lib/job-runs'
import { maxCreateFromEnv, runCustomerSync, type CustomerLinkRow, type CustomerSyncDeps } from '@/lib/customer-sync'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function realDeps(): CustomerSyncDeps {
  const db = getAdminClient()
  return {
    // Paginated: a bare select silently caps at 1,000 rows, which once made
    // 1,768 linked customers look unlinked (2026-08-07).
    async loadLinks() {
      const links: CustomerLinkRow[] = []
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('erply_woo_customer_links').select('*').order('id').range(from, from + 999)
        if (error) throw new Error(`Failed to load erply_woo_customer_links: ${error.message}`)
        links.push(...((data ?? []) as CustomerLinkRow[]))
        if (!data || data.length < 1000) break
      }
      return links
    },
    getErplyCustomers,
    getWooCustomers: getAllWooCustomers,
    async insertLink(row) {
      const { error } = await db.from('erply_woo_customer_links').insert({ ...row, last_synced_at: new Date().toISOString() })
      if (error) throw new Error(`link insert failed: ${error.message}`)
    },
    async updateLinkTier(id, tier, roleSlug) {
      const now = new Date().toISOString()
      const { error } = await db
        .from('erply_woo_customer_links')
        .update({ erply_tier: tier, woo_role_slug: roleSlug, last_synced_at: now, last_sync_source: 'erply', updated_at: now })
        .eq('id', id)
      if (error) throw new Error(`link update failed: ${error.message}`)
    },
    async audit(row) {
      const { error } = await db.from('audit_log').insert(row)
      if (error) throw new Error(`audit write failed: ${error.message}`)
    },
    createWooCustomer,
    updateWooCustomerRole,
    createErplyCustomer,
    async loadSkipEmails() {
      const { data, error } = await db.from('customer_sync_skips').select('email')
      if (error) throw new Error(`Failed to load customer_sync_skips (migration 0088): ${error.message}`)
      return (data ?? []).map((r: { email: string }) => r.email)
    },
  }
}

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const dryRun = request.nextUrl.searchParams.get('apply') !== 'true'
  // The scheduled run (?apply=true) is recorded in job_runs (0089) for the
  // dashboard's job health panel; hand-run dry runs aren't, so they can't hide
  // a missed night.
  const startedAt = Date.now()
  const record = async (status: JobRunStatus, message: string, details?: Record<string, unknown>) => {
    if (!dryRun) await recordJobRun(getAdminClient(), { job: 'customer_sync', status, startedAt, message, details })
  }
  if (!dryRun && process.env.SYNC_CUSTOMERS_ENABLED !== 'true') {
    await record('off', 'Turned off: SYNC_CUSTOMERS_ENABLED is not true.')
    return NextResponse.json({
      ok: true,
      skipped: true,
      reason: 'Write mode is off: set SYNC_CUSTOMERS_ENABLED=true to allow ?apply=true, or omit it for a dry run',
    })
  }
  // Never run against either side in stub mode.
  if (!isErplyConfigured() || !isWooConfigured()) {
    await record('off', 'Erply and/or WooCommerce not configured.')
    return NextResponse.json({ ok: true, skipped: true, reason: 'Erply and/or WooCommerce not configured — customer sync skipped' })
  }

  try {
    const result = await runCustomerSync(realDeps(), {
      dryRun,
      createWoo: process.env.SYNC_CUSTOMERS_CREATE_WOO === 'true',
      maxCreate: maxCreateFromEnv(process.env.SYNC_CUSTOMERS_MAX_CREATE),
    })
    const durationMs = Date.now() - startedAt
    const { outcome, errors, ...rest } = result
    console.log(`[sync/customers] ${outcome === 'refused' ? 'REFUSED' : dryRun ? 'DRY RUN' : 'APPLIED'} in ${durationMs}ms`, JSON.stringify({ ...rest, errors: errors.length }))
    const counts = { ...rest, errors: errors.length, durationMs }
    if (outcome === 'refused') {
      await record('refused', result.reason, counts)
      return NextResponse.json({ ok: false, refused: true, durationMs, ...rest, errors }, { status: 409 })
    }
    if (!dryRun) await record(errors.length ? 'error' : 'ok', `Erply created ${rest.erplyCreated}, ly-usa.com created ${rest.wooCreated}, linked ${rest.linkedExisting}, roles ${rest.wooRoleUpdated}${errors.length ? `, ${errors.length} errors: ${errors[0]}` : ''}`, counts)
    return NextResponse.json({ ok: true, syncedAt: new Date().toISOString(), durationMs, ...rest, errors })
  } catch (err) {
    console.error('[sync/customers] Failed:', err)
    await record('error', err instanceof Error ? err.message : 'Unknown error')
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'Unknown error' }, { status: 500 })
  }
}
