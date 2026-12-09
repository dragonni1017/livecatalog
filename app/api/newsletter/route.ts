import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import { NEWSLETTER_TABLE, parseSignup } from '@/lib/newsletter'

export const dynamic = 'force-dynamic'

// Public footer signup (migration 0110). Every /api/* route is public, so the
// checks here are the only guard: 5 tries an hour per connection (shared
// count, lib/rate-limit.ts), a honeypot field, and a strict email check. A new
// and an already-listed email get the same answer, so the form can't be used
// to find out who is subscribed. Nothing is emailed on signup.
const limiter = createRateLimiter({ name: 'newsletter', limit: 5, windowMs: 60 * 60_000 })

export async function POST(request: NextRequest) {
  if (!(await limiter.hit(clientIp(request)))) {
    return NextResponse.json({ error: 'Too many tries from this connection. Please try again later.' }, { status: 429 })
  }
  const parsed = parseSignup(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  if ('spam' in parsed) return NextResponse.json({ ok: true })

  const db = getAdminClient()
  const { error } = await db
    .from(NEWSLETTER_TABLE)
    .upsert({ email: parsed.email, source: 'footer' }, { onConflict: 'email', ignoreDuplicates: true })
  if (error) {
    console.error('[newsletter POST]', error.message)
    return NextResponse.json({ error: 'Could not sign you up just now. Please try again.' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
