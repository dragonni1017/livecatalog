import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { createRateLimiter } from '@/lib/rate-limit'
import { loadOneCustomerRep } from '@/lib/customer-reps'
import { insertFollowup, validateFollowup } from '@/lib/followups'

export const dynamic = 'force-dynamic'

// POST { listId, outcome, note? } -> { followup } (migration 0107). A rep
// logging a call to one of THEIR customers. Under /rep, so middleware.ts
// requires the rep role; ownership is checked here on every call.
const limiter = createRateLimiter({ name: 'rep-followups', limit: 60, windowMs: 10 * 60_000 })

export async function POST(request: NextRequest) {
  const user = await getSessionUser()
  const me = user?.app_metadata?.role === 'rep' && user.email ? user.email.toLowerCase() : null
  if (!me) return NextResponse.json({ error: 'Reps only.' }, { status: 403 })
  if (!(await limiter.hit(me))) return NextResponse.json({ error: 'Too many at once. Try again in a few minutes.' }, { status: 429 })
  try {
    const v = validateFollowup(await request.json().catch(() => null))
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })
    const db = getAdminClient()
    const c = await loadOneCustomerRep(db, v.listId)
    if (!c || c.rep !== me) return NextResponse.json({ error: 'Customer not found.' }, { status: 404 })
    const f = await insertFollowup(db, { listId: c.listId, outcome: v.outcome, note: v.note, by: me })
    if (!f) return NextResponse.json({ error: 'Not set up yet: the office needs to run migration 0107.' }, { status: 503 })
    return NextResponse.json({ followup: f })
  } catch (err) {
    console.error('[rep/followups]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save the call.' }, { status: 500 })
  }
}
