import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { logAudit } from '@/lib/audit'
import { GuideUnavailableError, loadGuide, normEmail, replaceGuide } from '@/lib/order-guide-db'

// Shared by /admin/api/customers/order-guide and /rep/api/order-guide: staff
// view and edit a customer's order guide. `allowed` decides whose guides this
// staff member may touch (admin: any customer profile; rep: only customers
// whose profile names them as sales rep). Staff always see prices.
//   GET ?email=  -> { items }
//   PUT { email, items } -> replace the list (audit-logged)
type Allowed = (db: ReturnType<typeof getAdminClient>, email: string) => Promise<boolean>

const unavailable = () => NextResponse.json({ error: 'Order guides are not available yet (run migration 0100).', unavailable: true }, { status: 503 })
const notYours = () => NextResponse.json({ error: 'You can only edit order guides of your own customers.' }, { status: 403 })

export async function staffGuideGet(request: NextRequest, allowed: Allowed) {
  const email = normEmail(request.nextUrl.searchParams.get('email') ?? '')
  if (!email) return NextResponse.json({ error: 'Missing email' }, { status: 400 })
  try {
    const db = getAdminClient()
    if (!(await allowed(db, email))) return notYours()
    return NextResponse.json({ items: await loadGuide(db, email, { withPrices: true }) })
  } catch (err) {
    if (err instanceof GuideUnavailableError) return unavailable()
    console.error('[order-guide staff GET]', err)
    return NextResponse.json({ error: 'Could not load the order guide.' }, { status: 500 })
  }
}

export async function staffGuidePut(request: NextRequest, allowed: Allowed, actor: string) {
  const body = await request.json().catch(() => ({}))
  const email = typeof body.email === 'string' ? normEmail(body.email) : ''
  if (!email) return NextResponse.json({ error: 'Missing email' }, { status: 400 })
  try {
    const db = getAdminClient()
    if (!(await allowed(db, email))) return notYours()
    const res = await replaceGuide(db, email, body.items, actor)
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 })
    await logAudit({
      action: 'order_guide_edited', entity_type: 'customer', entity_label: email,
      new_value: `${res.count} item(s)`, performed_by: actor,
    })
    return NextResponse.json({ ok: true, count: res.count })
  } catch (err) {
    if (err instanceof GuideUnavailableError) return unavailable()
    console.error('[order-guide staff PUT]', err)
    return NextResponse.json({ error: 'Could not save the order guide.' }, { status: 500 })
  }
}

/** A customer profile exists for this email. */
export async function hasProfile(db: ReturnType<typeof getAdminClient>, email: string): Promise<boolean> {
  const { data } = await db.from('customers').select('id').eq('email', normEmail(email)).maybeSingle()
  return !!data
}

/** This rep is the customer's sales rep (customers.assigned_rep_email, 0092). */
export async function isRepOf(db: ReturnType<typeof getAdminClient>, email: string, repEmail: string | null | undefined): Promise<boolean> {
  if (!repEmail) return false
  const { data } = await db.from('customers').select('assigned_rep_email').eq('email', normEmail(email)).maybeSingle()
  return !!data?.assigned_rep_email && normEmail(data.assigned_rep_email) === normEmail(repEmail)
}
