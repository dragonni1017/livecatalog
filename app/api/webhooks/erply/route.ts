/**
 * POST /api/webhooks/erply   (?token=… or Authorization: Bearer …)
 *
 * Erply calls this when stock changes (a register sale, an inventory
 * registration). It is only a TRIGGER: the payload isn't trusted for numbers.
 * It starts the same stock sync the nightly /api/sync runs (warehouse 1,
 * lib/erply-stock-live.ts), under a lock, at most every 3 minutes; a call that
 * comes sooner is marked pending and runs at the next call or at the Web
 * Connector's 15-minute check. Until 2026-12-03 this route trusted a guessed
 * payload shape and overwrote stock_qty by SKU; it was never switched on.
 *
 * Every /api/* route is public (middleware.ts): ERPLY_WEBHOOK_TOKEN is the only
 * guard and it fails closed when unset (lib/request-auth.ts).
 *
 * Setup in Erply (back office → Settings → Webhooks, or Erply's webhook app):
 *   events: sales documents and inventory changes (anything that moves stock)
 *   URL:    https://lyusa.app/api/webhooks/erply?token=<ERPLY_WEBHOOK_TOKEN>
 * The first call's top-level payload keys are saved in job_runs
 * (job erply_stock_live) so the real format is on record.
 */

import { after, NextRequest, NextResponse } from 'next/server'
import { hasBearerOrQueryToken } from '@/lib/request-auth'
import { payloadShape, requestLiveStockSync } from '@/lib/erply-stock-live'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  if (!hasBearerOrQueryToken(request, 'ERPLY_WEBHOOK_TOKEN')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const shape = payloadShape(await request.json().catch(() => null))
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  // Answer Erply at once; the sync (~20-40s) runs after the response.
  after(async () => {
    try {
      await requestLiveStockSync(db, 'Erply webhook', { payload: shape })
    } catch (err) {
      console.error('[erply-webhook] stock sync request failed:', err)
    }
  })
  return NextResponse.json({ ok: true, accepted: true })
}
