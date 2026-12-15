import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { cleanShipments } from '@/lib/shipments'
import { saveShipments } from '@/lib/shipments-save'

// Under /admin, so middleware.ts gates it behind the admin login.
//
// PUT /admin/api/orders/shipments { id, shipments: [...], notify? }
// Replaces an order's packages (migration 0116). Converted orders only; the
// rules (shipped_at, buyer email, order.shipped) live in lib/shipments-save.ts,
// shared with labels bought through Shippo.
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

  const r = await saveShipments(getAdminClient(), id, cleaned.shipments, notify)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
  return NextResponse.json({ ok: true, shipments: r.shipments, shippedAt: r.shippedAt, added: r.added, emailed: r.emailed })
}
