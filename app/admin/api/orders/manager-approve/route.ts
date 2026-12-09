import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { approveCustomPrices } from '@/lib/manager-approval'

export const dynamic = 'force-dynamic'

// POST /admin/api/orders/manager-approve { id }: approve a rep's custom
// prices on a held order (migration 0112, lib/manager-approval.ts), so it can
// be converted / keyed into QuickBooks. One-way and audited. Under /admin, so
// middleware already requires the admin login and two-factor.
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Which order?' }, { status: 400 })
  try {
    const by = await getActorEmail()
    const r = await approveCustomPrices(getAdminClient(), id, by)
    if (r === 'not-found') return NextResponse.json({ error: 'Order not found.' }, { status: 404 })
    if (r === 'not-held') return NextResponse.json({ error: 'This order has no custom prices to approve.' }, { status: 409 })
    if (r === 'ok') await logAudit({ action: 'order_custom_prices_approved', entity_type: 'order', entity_id: id, new_value: 'approved', performed_by: by })
    return NextResponse.json({ ok: true, already: r === 'already' })
  } catch (err) {
    console.error('[admin/orders/manager-approve]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not approve. Please try again.' }, { status: 500 })
  }
}
