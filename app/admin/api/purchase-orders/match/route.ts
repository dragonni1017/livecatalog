import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/purchase-orders/match: credit every container received
// since the oldest open order was sent to open orders (lib/po-receiving.ts).
// Receiving already does this per container; this catches anything it
// missed. Idempotent. Writes only the purchase-order tables.
export async function POST() {
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { matchRecentShipments } = await import('@/lib/po-receiving')
    return NextResponse.json(await matchRecentShipments(getAdminClient()))
  } catch (err) {
    const { RaceError } = await import('@/lib/po-receiving')
    if (err instanceof RaceError) {
      return NextResponse.json({ error: 'Another match was running at the same time. Press Match received containers again.' }, { status: 409 })
    }
    console.error('[admin/purchase-orders/match] failed:', err)
    return NextResponse.json({ error: 'Could not match containers.' }, { status: 500 })
  }
}
