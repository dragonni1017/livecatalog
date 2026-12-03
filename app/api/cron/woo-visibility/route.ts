import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { runWooVisibility } from '@/lib/woo-visibility-run'

// GET /api/cron/woo-visibility   (hourly, from .github/workflows/woo-visibility.yml,
// plus a daily Vercel cron at 09:30 UTC, vercel.json, after the 08:00 sync. GitHub
// drops most scheduled runs, so the reliable hourly is the QuickBooks Web
// Connector's, see lib/woo-visibility-run.ts. Vercel Hobby only allows daily crons.)
//   ?dry=1   plan only, even when WOO_VISIBILITY_MODE=apply
//
// Makes ly-usa.com's published/draft status follow lyusa.app (lib/woo-visibility.ts):
// Erply's WooCommerce integration publishes every active Erply product, including
// ones the catalog hides and ones at $0. Status only; nothing else on a product
// is touched, nothing is deleted.
//
// Every /api/* route is public (middleware.ts), so the CRON_SECRET bearer check
// is the only guard, and it fails closed (lib/request-auth.ts). The rest of the
// safety (dry by default, caps, audit rows) is in lib/woo-visibility-run.ts.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { getAdminClient } = await import('@/lib/supabase')
  const forceDry = new URL(request.url).searchParams.get('dry') === '1'
  const { httpStatus, body } = await runWooVisibility(getAdminClient(), { forceDry, performedBy: 'cron /api/cron/woo-visibility' })
  return NextResponse.json(body, { status: httpStatus })
}
