import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { buyLabel, shippoConfigured, ShippoError } from '@/lib/shippo'
import { readShipments, saveShipments } from '@/lib/shipments-save'
import { logAudit } from '@/lib/audit'

export const dynamic = 'force-dynamic'

// Under /admin, so middleware.ts gates it behind the admin login.
//
// POST /admin/api/orders/<id>/shipping/label { rateId, provider, amountCents, notify? }
// Buys the label for a rate from .../shipping (a live Shippo key charges the
// Shippo account), then adds the package (carrier, tracking, today, label
// link) through the same save as the shipment form: buyer email unless
// notify is false, order.shipped, audit. Converted orders only, checked
// BEFORE buying so nothing is charged for an order that can't take it.

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!shippoConfigured()) return NextResponse.json({ error: 'Shipping labels aren’t set up.' }, { status: 409 })
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const rateId = typeof body.rateId === 'string' && /^[A-Za-z0-9]{8,64}$/.test(body.rateId) ? body.rateId : null
  const provider = typeof body.provider === 'string' ? body.provider.slice(0, 40) : ''
  const amountCents = Number(body.amountCents)
  if (!rateId) return NextResponse.json({ error: 'Pick a rate.' }, { status: 400 })
  if (body.notify !== undefined && typeof body.notify !== 'boolean') {
    return NextResponse.json({ error: 'notify must be true or false' }, { status: 400 })
  }

  const db = getAdminClient()
  const current = await readShipments(db, id)
  if ('error' in current) return NextResponse.json({ error: current.error }, { status: current.httpStatus })
  if (current.status !== 'converted') {
    return NextResponse.json({ error: 'Mark the order Converted before buying a label.' }, { status: 409 })
  }

  let label
  try {
    label = await buyLabel(rateId, provider)
  } catch (err) {
    if (err instanceof ShippoError) return NextResponse.json({ error: err.message }, { status: 502 })
    console.error('[admin/orders/shipping/label] buy failed:', err)
    return NextResponse.json({ error: 'Could not buy the label.' }, { status: 500 })
  }

  const cost = Number.isFinite(amountCents) ? ` ($${(amountCents / 100).toFixed(2)}${label.test ? ', TEST label' : ''})` : ''
  const pkg = { carrier: label.carrier, tracking: label.tracking, shipped_on: today(), label_url: label.labelUrl }
  const saved = await saveShipments(db, id, [...current.shipments, pkg], body.notify !== false, ` (label bought via Shippo${cost})`)
  if (!saved.ok) {
    // The label is already paid for: say so and hand back what to record by hand.
    await logAudit({ action: 'order_label_unsaved', entity_type: 'order', entity_id: id, new_value: JSON.stringify(pkg) + cost })
    return NextResponse.json({ error: `The label was bought but not saved on the order (${saved.error}). Add it by hand: ${label.carrier.toUpperCase()} ${label.tracking}.`, label }, { status: 500 })
  }
  return NextResponse.json({ ok: true, label, shipments: saved.shipments, emailed: saved.emailed })
}
