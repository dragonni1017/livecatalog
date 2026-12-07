import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import { getPriceAudience } from '@/lib/price-access'
import { addToGuide, GuideUnavailableError, loadGuide, replaceGuide } from '@/lib/order-guide-db'

export const dynamic = 'force-dynamic'

// The signed-in customer's own order guide (migration 0100, lib/order-guide.ts).
// Every /api/* route is public, so the session is the only guard: the guide is
// always the session email's, never one named in the request.
//   GET  -> { items }   (prices only when the price gate lets this viewer see them)
//   PUT  { items }      -> replace the list (the editor's Save)
//   POST { items }      -> add (product page, past order); pieces add up
const writeLimiter = createRateLimiter({ name: 'order-guide', limit: 60, windowMs: 10 * 60_000 })

const unavailable = () => NextResponse.json({ error: 'Order guides are not available yet.', unavailable: true }, { status: 503 })

async function sessionEmail(): Promise<string | null> {
  const user = await getSessionUser()
  return user?.email ? user.email.toLowerCase() : null
}

export async function GET() {
  const user = await getSessionUser()
  if (!user?.email) return NextResponse.json({ error: 'Sign in to see your order guide.' }, { status: 401 })
  try {
    const db = getAdminClient()
    const withPrices = (await getPriceAudience(db, { user })) === 'priced'
    return NextResponse.json({ items: await loadGuide(db, user.email, { withPrices }) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (err) {
    if (err instanceof GuideUnavailableError) return unavailable()
    console.error('[account/order-guide GET]', err)
    return NextResponse.json({ error: 'Could not load your order guide.' }, { status: 500 })
  }
}

async function write(request: NextRequest, mode: 'replace' | 'add') {
  const email = await sessionEmail()
  if (!email) return NextResponse.json({ error: 'Sign in to save items to your order guide.' }, { status: 401 })
  if (!(await writeLimiter.hit(clientIp(request)))) return NextResponse.json({ error: 'Too many changes. Please wait a few minutes.' }, { status: 429 })
  const body = await request.json().catch(() => ({}))
  try {
    const db = getAdminClient()
    const res = mode === 'replace' ? await replaceGuide(db, email, body.items, 'customer') : await addToGuide(db, email, body.items, 'customer')
    if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 })
    return NextResponse.json({ ok: true, count: res.count })
  } catch (err) {
    if (err instanceof GuideUnavailableError) return unavailable()
    console.error(`[account/order-guide ${mode}]`, err)
    return NextResponse.json({ error: 'Could not save your order guide.' }, { status: 500 })
  }
}

export const PUT = (request: NextRequest) => write(request, 'replace')
export const POST = (request: NextRequest) => write(request, 'add')
