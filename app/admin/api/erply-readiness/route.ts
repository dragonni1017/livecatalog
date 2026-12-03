import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { runAndRecordReadiness } from '@/lib/erply-readiness-run'

// Lives under /admin, so middleware.ts already requires the admin login.
// POST /admin/api/erply-readiness   Run now on /admin/erply-readiness (1-2 min).
// Read-only against Erply and the catalog; records a job_runs row.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST() {
  const { getAdminClient } = await import('@/lib/supabase')
  const who = (await getSessionUser())?.email ?? 'admin'
  const { report, error } = await runAndRecordReadiness(getAdminClient(), `${who} (run now)`)
  if (error) return NextResponse.json({ error }, { status: 500 })
  return NextResponse.json({ ok: true, problems: report!.problems.length })
}
