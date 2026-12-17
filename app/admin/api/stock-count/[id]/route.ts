import { NextRequest, NextResponse } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/stock-count/<id>
//   { action: 'count', lineId, counted }   save one counted number (0 = none)
//   { action: 'scan', code }               barcode or SKU -> its line (added if new here)
//   { action: 'submit' }                   open -> submitted (ready for review)
//   { action: 'cancel' }                   open -> cancelled
//   { action: 'reopen' }                   submitted -> open (fix before applying)
//   { action: 'apply' }                    submitted -> applied: writes the changes to
//                                          Erply (lib/stock-count-apply.ts). The only
//                                          action that touches Erply.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const b = (body ?? {}) as Record<string, unknown>
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const m = await import('@/lib/stock-count-db')
    const db = getAdminClient()
    let r: { error: string } | Record<string, unknown>
    if (b.action === 'count') {
      if (typeof b.lineId !== 'string' || typeof b.counted !== 'number') return NextResponse.json({ error: 'lineId and counted are required.' }, { status: 400 })
      r = await m.saveLineCount(db, id, b.lineId, b.counted)
    } else if (b.action === 'scan') {
      if (typeof b.code !== 'string') return NextResponse.json({ error: 'code is required.' }, { status: 400 })
      r = await m.findOrAddLine(db, id, b.code.slice(0, 60))
    } else if (b.action === 'reopen') {
      const { reopenCount } = await import('@/lib/stock-count-apply')
      r = await reopenCount(db, id)
    } else if (b.action === 'apply') {
      const { applyCount } = await import('@/lib/stock-count-apply')
      const actor = (await getActorEmail().catch(() => null)) ?? 'admin'
      r = await applyCount(db, id, actor) as { error: string } | Record<string, unknown>
    } else if (b.action === 'submit' || b.action === 'cancel') {
      r = await m.setCountStatus(db, id, b.action === 'submit' ? 'submitted' : 'cancelled')
    } else {
      return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
    }
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 409 })
    return NextResponse.json(r)
  } catch (err) {
    console.error('[admin/stock-count/id] failed:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed' }, { status: 500 })
  }
}
