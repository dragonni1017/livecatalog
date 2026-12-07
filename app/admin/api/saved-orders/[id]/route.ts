import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { deleteSaved, getSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import { NO_STORE, savedUnavailable } from '@/lib/saved-orders-http'

export const dynamic = 'force-dynamic'

// Any owner's saved order, for /admin/saved-orders (view items, delete).
// Under /admin, so middleware.ts already requires the admin role.
type Ctx = { params: Promise<{ id: string }> }

function fail(err: unknown, what: string) {
  if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
  console.error(`[admin/saved-orders ${what}]`, err)
  return NextResponse.json({ error: 'Something went wrong with the saved order.' }, { status: 500 })
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params
  try {
    const order = await getSaved(getAdminClient(), id, null, { withPrices: true })
    if (!order) return NextResponse.json({ error: 'Saved order not found.' }, { status: 404 })
    return NextResponse.json({ order }, { headers: NO_STORE })
  } catch (err) {
    return fail(err, 'GET')
  }
}

export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id } = await params
  try {
    const gone = await deleteSaved(getAdminClient(), id, null)
    if (!gone) return NextResponse.json({ error: 'Saved order not found.' }, { status: 404 })
    await logAudit({
      action: 'saved_order_deleted', entity_type: 'saved_order', entity_id: id,
      entity_label: gone.label, old_value: `owner ${gone.owner_email}`, performed_by: await getActorEmail(),
    })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return fail(err, 'DELETE')
  }
}
