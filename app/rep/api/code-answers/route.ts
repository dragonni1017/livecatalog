import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { getAdminClient } from '@/lib/supabase'
import { createRateLimiter } from '@/lib/rate-limit'
import { initialsKey } from '@/lib/customer-reps'
import { lookupCode, saveRepCodeAnswer, undoRepCodeAnswer } from '@/lib/rep-code-questions'

export const dynamic = 'force-dynamic'

// POST { code, answer: 'yes' | 'no' | 'undo' } (migration 0109). A rep saying
// whether a QuickBooks Rep code is them. Under /rep, so middleware.ts requires
// the rep role; checked again here. Nothing is mapped: a yes waits for the
// office on /admin/customer-reps.
const limiter = createRateLimiter({ name: 'rep-code-answers', limit: 40, windowMs: 10 * 60_000 })

export async function POST(request: NextRequest) {
  const user = await getSessionUser()
  const me = user?.app_metadata?.role === 'rep' && user.email ? user.email.toLowerCase() : null
  if (!me) return NextResponse.json({ error: 'Reps only.' }, { status: 403 })
  if (!(await limiter.hit(me))) return NextResponse.json({ error: 'Too many at once. Try again in a few minutes.' }, { status: 429 })
  try {
    const body = await request.json().catch(() => null)
    const code = initialsKey(typeof body?.code === 'string' ? body.code : '')
    const answer = body?.answer
    if (!code || code.length > 41) return NextResponse.json({ error: 'Missing Rep code.' }, { status: 400 })
    if (answer !== 'yes' && answer !== 'no' && answer !== 'undo') return NextResponse.json({ error: 'Answer yes or no.' }, { status: 400 })
    const db = getAdminClient()

    const r = answer === 'undo'
      ? await undoRepCodeAnswer(db, code, me)
      : await (async () => {
          const found = await lookupCode(db, code)
          if (!found.known) return { ok: false as const, status: 404, error: 'QuickBooks has no such Rep code.' }
          return saveRepCodeAnswer(db, { code, rep: me, answer, qbName: found.name })
        })()
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[rep/code-answers]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save your answer.' }, { status: 500 })
  }
}
