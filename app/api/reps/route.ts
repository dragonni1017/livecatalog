import { NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { listActiveRepEmails } from '@/lib/reps'

export const dynamic = 'force-dynamic'

// GET /api/reps — public, unauthenticated (the checkout form's "Placed by
// (rep)" dropdown needs this before the buyer has any session). Returns only
// active rep account emails — same info already exposed via ?rep= links and
// the "CC sales rep" field, just listed instead of typed freehand.
export async function GET() {
  try {
    return NextResponse.json({ reps: await listActiveRepEmails(getAdminClient()) })
  } catch (err) {
    console.error('[api/reps] error:', err)
    return NextResponse.json({ reps: [] })
  }
}
