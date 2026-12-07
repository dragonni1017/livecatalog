import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'

export const dynamic = 'force-dynamic'

// Mark a server error resolved / reopen it (migration 0096, /admin/errors).
// Under /admin, so middleware.ts already requires the admin role. Applies to
// every hour of that error; a new occurrence reopens it by itself.
//
// PATCH { fingerprint, action: 'resolve' | 'reopen' }
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const fingerprint = typeof body.fingerprint === 'string' ? body.fingerprint : ''
    if (!/^[0-9a-f]{20}$/.test(fingerprint)) return NextResponse.json({ error: 'Missing or invalid fingerprint' }, { status: 400 })
    if (body.action !== 'resolve' && body.action !== 'reopen') return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
    const resolve = body.action === 'resolve'
    const actor = await getActorEmail()
    const now = new Date().toISOString()
    const db = getAdminClient()
    const { data, error } = await db
      .from('error_log')
      .update({ resolved_at: resolve ? now : null, resolved_by: resolve ? actor : null })
      .eq('fingerprint', fingerprint)
      .select('fingerprint')
    if (error) throw new Error(error.message)
    if (!data?.length) return NextResponse.json({ error: 'Error not found' }, { status: 404 })
    return NextResponse.json({ ok: true, resolved_at: resolve ? now : null, resolved_by: resolve ? actor : null })
  } catch (err) {
    console.error('[admin/errors PATCH]', err)
    return NextResponse.json({ error: 'Could not update the error.' }, { status: 500 })
  }
}
