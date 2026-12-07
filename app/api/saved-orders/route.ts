import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { clientIp } from '@/lib/rate-limit'
import { logAudit } from '@/lib/audit'
import { roleOf } from '@/lib/saved-orders'
import { createSaved, listSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import { NO_STORE, savedReadLimiter, savedUnavailable, savedWriteLimiter, tooMany } from '@/lib/saved-orders-http'

export const dynamic = 'force-dynamic'

// The signed-in user's own saved orders (migration 0102, lib/saved-orders.ts).
// Every /api/* route is public, so the session is the only guard: the list is
// always the session user's own, admins included (all owners' orders are on
// /admin/api/saved-orders, behind the admin gate).
//   GET  -> { orders, role }
//   POST { label, customerEmail?, contact, notes, poNumber, requiredShipDate,
//          tierCode, promoCode, items } -> { ok, id }

export async function GET(request: NextRequest) {
  const user = await getSessionUser()
  if (!user?.email) return NextResponse.json({ error: 'Sign in to see your saved orders.' }, { status: 401 })
  if (!(await savedReadLimiter.hit(clientIp(request)))) return tooMany()
  try {
    const orders = await listSaved(getAdminClient(), user.id)
    return NextResponse.json({ orders, role: roleOf(user) }, { headers: NO_STORE })
  } catch (err) {
    if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
    console.error('[saved-orders GET]', err)
    return NextResponse.json({ error: 'Could not load your saved orders.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const user = await getSessionUser()
  if (!user?.email) return NextResponse.json({ error: 'Sign in to save this order.' }, { status: 401 })
  if (!(await savedWriteLimiter.hit(clientIp(request)))) return tooMany()
  const body = await request.json().catch(() => ({}))
  const role = roleOf(user)
  try {
    const res = await createSaved(getAdminClient(), { userId: user.id, email: user.email, role }, body)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status ?? 400 })
    if (role !== 'customer') {
      await logAudit({
        action: 'saved_order_created', entity_type: 'saved_order', entity_id: res.id,
        entity_label: String((body as { label?: unknown }).label ?? '').slice(0, 80),
        new_value: `${res.count} items`, performed_by: user.email,
      })
    }
    return NextResponse.json({ ok: true, id: res.id, count: res.count })
  } catch (err) {
    if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
    console.error('[saved-orders POST]', err)
    return NextResponse.json({ error: 'Could not save the order.' }, { status: 500 })
  }
}
