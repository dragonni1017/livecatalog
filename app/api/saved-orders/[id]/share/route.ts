import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { clientIp } from '@/lib/rate-limit'
import { logAudit } from '@/lib/audit'
import { isStaff, roleOf } from '@/lib/saved-orders'
import { getSaved, SavedOrdersUnavailableError } from '@/lib/saved-orders-db'
import { NO_STORE, savedUnavailable, savedWriteLimiter, tooMany } from '@/lib/saved-orders-http'
import { buildQuoteSnapshot, newShareToken } from '@/lib/quotes'

export const dynamic = 'force-dynamic'

// POST /api/saved-orders/[id]/share { action: 'share' | 'stop' } (migration 0117)
//   share  price the saved order now (its tier, hand prices), store that
//          snapshot and keep or make its link token; returns { url }.
//          Sharing again refreshes the prices and clears an old answer.
//   stop   drop the token: the old link stops working.
// /api/* is public (middleware gates only /admin and /rep), so this checks
// itself: a signed-in rep or admin, and only their own saved order; anyone
// else's id answers 404 like a missing one.

type Ctx = { params: Promise<{ id: string }> }
const notFound = () => NextResponse.json({ error: 'Saved order not found.' }, { status: 404 })

export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params
  const user = await getSessionUser()
  if (!user?.email) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 })
  if (!isStaff(roleOf(user))) return NextResponse.json({ error: 'Only reps can share a quote.' }, { status: 403 })
  if (!(await savedWriteLimiter.hit(clientIp(request)))) return tooMany()
  const body = (await request.json().catch(() => ({}))) as { action?: unknown }
  if (body.action !== 'share' && body.action !== 'stop') {
    return NextResponse.json({ error: 'Send { action: "share" | "stop" }' }, { status: 400 })
  }
  try {
    const db = getAdminClient()
    const saved = await getSaved(db, id, user.id, { withPrices: true })
    if (!saved) return notFound()
    if (saved.submitted_at) return NextResponse.json({ error: 'This order was already placed.' }, { status: 409 })

    const { data: cur, error: curErr } = await db.from('saved_orders').select('share_token').eq('id', id).maybeSingle()
    if (curErr) {
      // Before migration 0117 the column doesn't exist.
      return NextResponse.json({ error: 'Sharing quotes isn’t set up yet (migration 0117).' }, { status: 409 })
    }

    if (body.action === 'stop') {
      const { error } = await db.from('saved_orders').update({ share_token: null }).eq('id', id)
      if (error) throw new Error(error.message)
      await logAudit({ action: 'quote_share_stopped', entity_type: 'saved_order', entity_id: id, entity_label: saved.label, performed_by: user.email })
      return NextResponse.json({ ok: true }, { headers: NO_STORE })
    }

    if (!saved.items.some((i) => i.available)) {
      return NextResponse.json({ error: 'Nothing on this order can be quoted (hidden or removed products).' }, { status: 400 })
    }
    const snapshot = await buildQuoteSnapshot(db, saved)
    if ('error' in snapshot) return NextResponse.json({ error: snapshot.error }, { status: 500 })
    if (!snapshot.lines.length) return NextResponse.json({ error: 'None of these products has a price yet.' }, { status: 400 })

    const token = (cur?.share_token as string | null) ?? newShareToken()
    const now = new Date().toISOString()
    const { error } = await db
      .from('saved_orders')
      .update({ share_token: token, shared_at: now, quote_snapshot: snapshot, customer_response: null, customer_response_at: null, customer_message: null })
      .eq('id', id)
    if (error) throw new Error(error.message)
    await logAudit({
      action: 'quote_shared', entity_type: 'saved_order', entity_id: id, entity_label: saved.label,
      new_value: `${snapshot.lines.length} lines, subtotal ${snapshot.subtotal_cents}`, performed_by: user.email,
    })
    return NextResponse.json({ ok: true, url: `/quote/${token}`, sharedAt: now }, { headers: NO_STORE })
  } catch (err) {
    if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
    console.error('[saved-orders share]', err)
    return NextResponse.json({ error: 'Something went wrong sharing the quote.' }, { status: 500 })
  }
}
