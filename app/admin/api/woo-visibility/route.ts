import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { runWooVisibility } from '@/lib/woo-visibility-run'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/woo-visibility { publish, draft }
//   "Apply anyway" on a refused WordPress show/hide run (/admin/sync). Runs now
//   with the caps raised to the counts the admin saw, for this run only. A fresh
//   plan bigger than that is still refused, so the click approves those numbers,
//   not whatever the store looks like by then. Still dry unless
//   WOO_VISIBILITY_MODE=apply.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { publish?: unknown; draft?: unknown } | null
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null)
  const publish = count(body?.publish)
  const draft = count(body?.draft)
  if (publish === null || draft === null) {
    return NextResponse.json({ error: 'Send { publish, draft } as whole numbers' }, { status: 400 })
  }
  const { getAdminClient } = await import('@/lib/supabase')
  const performedBy = `${(await getSessionUser())?.email ?? 'admin'} (apply anyway)`
  const { httpStatus, body: result } = await runWooVisibility(getAdminClient(), { allow: { publish, draft }, performedBy })
  return NextResponse.json(result, { status: httpStatus })
}
