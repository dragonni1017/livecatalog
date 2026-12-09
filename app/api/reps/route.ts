import { NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { listActiveRepEmails } from '@/lib/reps'

export const dynamic = 'force-dynamic'

// GET /api/reps: active rep account emails for the checkout's "Placed by
// (rep)" dropdown. Reps and admin only since 2026-12-08, when the rep fields
// stopped showing to customers; every /api/* route is public (middleware.ts),
// so the session check here is the only guard.
export async function GET() {
  const user = await getSessionUser()
  const role = user?.app_metadata?.role
  if (role !== 'rep' && role !== 'admin') return NextResponse.json({ error: 'Reps and admin only.', reps: [] }, { status: 401 })
  try {
    return NextResponse.json({ reps: await listActiveRepEmails(getAdminClient()) })
  } catch (err) {
    console.error('[api/reps] error:', err)
    return NextResponse.json({ reps: [] })
  }
}
