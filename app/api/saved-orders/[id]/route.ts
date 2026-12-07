import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { clientIp } from '@/lib/rate-limit'
import { logAudit } from '@/lib/audit'
import { getPriceAudience } from '@/lib/price-access'
import { roleOf } from '@/lib/saved-orders'
import { deleteSaved, getSaved, markSubmitted, SavedOrdersUnavailableError, updateSaved } from '@/lib/saved-orders-db'
import { NO_STORE, savedReadLimiter, savedUnavailable, savedWriteLimiter, tooMany } from '@/lib/saved-orders-http'

export const dynamic = 'force-dynamic'

// One of the signed-in user's own saved orders. Another owner's id answers
// 404 exactly like a missing one, admins included (they use /admin/api).
//   GET    -> { order }        (custom prices only when the price gate allows)
//   PUT    { ...same as POST } -> replace it ("Update saved order")
//   DELETE                     -> remove it
//   PATCH  { submittedReference } -> mark it placed, sent by the cart only
//          AFTER /api/orders succeeded; it never touches the order itself.

type Ctx = { params: Promise<{ id: string }> }
const notFound = () => NextResponse.json({ error: 'Saved order not found.' }, { status: 404 })
const signIn = () => NextResponse.json({ error: 'Sign in to use saved orders.' }, { status: 401 })

function fail(err: unknown, what: string) {
  if (err instanceof SavedOrdersUnavailableError) return savedUnavailable()
  console.error(`[saved-orders ${what}]`, err)
  return NextResponse.json({ error: 'Something went wrong with the saved order.' }, { status: 500 })
}

export async function GET(request: NextRequest, { params }: Ctx) {
  const { id } = await params
  const user = await getSessionUser()
  if (!user?.email) return signIn()
  if (!(await savedReadLimiter.hit(clientIp(request)))) return tooMany()
  try {
    const db = getAdminClient()
    const withPrices = (await getPriceAudience(db, { user })) === 'priced'
    const order = await getSaved(db, id, user.id, { withPrices })
    if (!order) return notFound()
    return NextResponse.json({ order, role: roleOf(user) }, { headers: NO_STORE })
  } catch (err) {
    return fail(err, 'GET')
  }
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  const { id } = await params
  const user = await getSessionUser()
  if (!user?.email) return signIn()
  if (!(await savedWriteLimiter.hit(clientIp(request)))) return tooMany()
  const body = await request.json().catch(() => ({}))
  const role = roleOf(user)
  try {
    const res = await updateSaved(getAdminClient(), id, { userId: user.id, email: user.email, role }, body)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.status ?? 400 })
    if (role !== 'customer') {
      await logAudit({
        action: 'saved_order_updated', entity_type: 'saved_order', entity_id: id,
        entity_label: String((body as { label?: unknown }).label ?? '').slice(0, 80),
        new_value: `${res.count} items`, performed_by: user.email,
      })
    }
    return NextResponse.json({ ok: true, id, count: res.count })
  } catch (err) {
    return fail(err, 'PUT')
  }
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  const { id } = await params
  const user = await getSessionUser()
  if (!user?.email) return signIn()
  if (!(await savedWriteLimiter.hit(clientIp(request)))) return tooMany()
  try {
    const gone = await deleteSaved(getAdminClient(), id, user.id)
    if (!gone) return notFound()
    if (roleOf(user) !== 'customer') {
      await logAudit({ action: 'saved_order_deleted', entity_type: 'saved_order', entity_id: id, entity_label: gone.label, performed_by: user.email })
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return fail(err, 'DELETE')
  }
}

export async function PATCH(request: NextRequest, { params }: Ctx) {
  const { id } = await params
  const user = await getSessionUser()
  if (!user?.email) return signIn()
  if (!(await savedWriteLimiter.hit(clientIp(request)))) return tooMany()
  const body = (await request.json().catch(() => ({}))) as { submittedReference?: unknown }
  if (typeof body.submittedReference !== 'string') return NextResponse.json({ error: 'submittedReference is required.' }, { status: 400 })
  try {
    const res = await markSubmitted(getAdminClient(), id, user.id, body.submittedReference)
    if (res === 'not-found') return notFound()
    if (res === 'no-order') return NextResponse.json({ error: 'No such order.' }, { status: 400 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return fail(err, 'PATCH')
  }
}
