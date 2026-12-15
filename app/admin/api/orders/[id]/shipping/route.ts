import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getRates, shipFromAddress, shippoConfigured, shippoTestMode, ShippoError } from '@/lib/shippo'
import { cleanParcels } from '@/lib/shipping-parcels'
import { loadOrderForShipping } from '@/lib/shipping-order'

export const dynamic = 'force-dynamic'

// Under /admin, so middleware.ts gates it behind the admin login.
//
// GET  /admin/api/orders/<id>/shipping  -> setup state, ship-to, suggested boxes
// POST /admin/api/orders/<id>/shipping  { parcels } -> live rates, cheapest first
// Quoting buys nothing. Buying is .../shipping/label.

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!shippoConfigured()) return NextResponse.json({ configured: false })
  const order = await loadOrderForShipping(getAdminClient(), id)
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  return NextResponse.json({
    configured: true,
    testMode: shippoTestMode(),
    status: order.status,
    shipTo: order.shipTo,
    parcels: order.parcels,
    missing: order.missing,
  })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const from = shipFromAddress()
  if (!shippoConfigured() || !from) return NextResponse.json({ error: 'Shipping labels aren’t set up.' }, { status: 409 })
  const body = (await request.json().catch(() => ({}))) as { parcels?: unknown }
  const cleaned = cleanParcels(body.parcels)
  if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })
  const order = await loadOrderForShipping(getAdminClient(), id)
  if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (!order.shipTo) return NextResponse.json({ error: 'This order has no ship-to address.' }, { status: 409 })
  try {
    const { rates, messages } = await getRates(from, order.shipTo, cleaned.parcels)
    return NextResponse.json({ rates, messages, testMode: shippoTestMode() })
  } catch (err) {
    if (err instanceof ShippoError) return NextResponse.json({ error: err.message }, { status: 502 })
    console.error('[admin/orders/shipping] rates failed:', err)
    return NextResponse.json({ error: 'Could not get rates.' }, { status: 500 })
  }
}
