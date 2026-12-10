import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { logAudit } from '@/lib/audit'
import { notifyShipped } from '@/lib/order-emails'
import { cleanShipments, newShipments, type Shipment } from '@/lib/shipments'
import { emitOrderEventLater } from '@/lib/webhooks'

// Under /admin, so middleware.ts gates it behind the admin login.
//
// PUT /admin/api/orders/shipments { id, shipments: [...], notify? }
// Replaces an order's packages (migration 0116). Converted orders only.
// shipped_at is set the first time there is a package and cleared when all
// are removed. New packages email the buyer (unless notify is false) and fire
// order.shipped. Nothing here touches stock, QuickBooks or the status.
export async function PUT(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
  const id = typeof body.id === 'string' ? body.id : ''
  if (!id) return NextResponse.json({ error: 'Missing order id' }, { status: 400 })
  if (body.notify !== undefined && typeof body.notify !== 'boolean') {
    return NextResponse.json({ error: 'notify must be true or false' }, { status: 400 })
  }
  const notify = body.notify !== false
  const cleaned = cleanShipments(body.shipments, new Date().toISOString().slice(0, 10))
  if ('error' in cleaned) return NextResponse.json({ error: cleaned.error }, { status: 400 })

  const db = getAdminClient()
  const { data: current, error: readError } = await db
    .from('order_requests')
    .select('status, shipments, shipped_at')
    .eq('id', id)
    .maybeSingle()
  if (readError) {
    // Before migration 0116 the columns don't exist.
    return NextResponse.json({ error: 'Shipment tracking isn’t set up yet (migration 0116).' }, { status: 409 })
  }
  if (!current) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (current.status !== 'converted') {
    return NextResponse.json({ error: 'Mark the order Converted before adding shipments.' }, { status: 409 })
  }

  const prev = (Array.isArray(current.shipments) ? current.shipments : []) as Shipment[]
  const next = cleaned.shipments
  const added = newShipments(prev, next)
  const now = new Date().toISOString()
  const shippedAt = next.length ? (current.shipped_at ?? now) : null
  const { error } = await db
    .from('order_requests')
    .update({ shipments: next, shipped_at: shippedAt, updated_at: now })
    .eq('id', id)
  if (error) {
    console.error('[admin/orders/shipments] update failed:', error.message)
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }

  await logAudit({
    action: 'order_shipments',
    entity_type: 'order',
    entity_id: id,
    old_value: JSON.stringify(prev),
    new_value: JSON.stringify(next) + (added.length && !notify ? ' (no customer email)' : ''),
  })

  let emailed = false
  if (added.length) {
    if (notify) {
      await notifyShipped({ orderId: id, packages: added, first: prev.length === 0, db })
      emailed = true
    }
    emitOrderEventLater(db, 'order.shipped', id, { shipments: next })
  }
  return NextResponse.json({ ok: true, shipments: next, shippedAt, added: added.length, emailed })
}
