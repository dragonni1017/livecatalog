import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { insertFollowup, validateFollowup } from '@/lib/followups'

export const dynamic = 'force-dynamic'

// POST { listId, outcome, note? } -> { followup } (migration 0107, lib/followups.ts).
// "Log a call" on /admin/gone-quiet. Under /admin, so middleware.ts already
// requires the admin role.
export async function POST(request: NextRequest) {
  try {
    const v = validateFollowup(await request.json().catch(() => null))
    if (!v.ok) return NextResponse.json({ error: v.error }, { status: 400 })
    const db = getAdminClient()
    const { data: c } = await db.from('qb_customer_directory').select('qb_customer_list_id').eq('qb_customer_list_id', v.listId).maybeSingle()
    if (!c) return NextResponse.json({ error: 'Customer not found.' }, { status: 404 })
    const f = await insertFollowup(db, { listId: v.listId, outcome: v.outcome, note: v.note, by: await getActorEmail() })
    if (!f) return NextResponse.json({ error: 'Run migration 0107_customer_followups.sql first.' }, { status: 503 })
    return NextResponse.json({ followup: f })
  } catch (err) {
    console.error('[admin/followups]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save the call.' }, { status: 500 })
  }
}
