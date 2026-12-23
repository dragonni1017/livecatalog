import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { runAndRecordReadiness } from '@/lib/erply-readiness-run'
import { runAndRecordRegisterSales } from '@/lib/register-sales-run'

// GET /api/cron/erply-readiness  (Vercel Cron, Mondays 10:00 UTC; vercel.json)
//
// The weekly Erply readiness check (lib/erply-readiness.ts): reads Erply and
// the catalog, writes nothing but its job_runs row, shown on the dashboard's
// Background jobs panel and /admin/erply-readiness. Also the register-sales
// watch (lib/register-sales-run.ts), its own job_runs row.
// Every /api/* route is public (middleware.ts), so the CRON_SECRET bearer
// check is the only guard, and it fails closed (lib/request-auth.ts).

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  const [{ report, error }] = await Promise.all([runAndRecordReadiness(db, 'cron /api/cron/erply-readiness'), runAndRecordRegisterSales(db)])
  if (error) return NextResponse.json({ ok: false, error }, { status: 500 })
  return NextResponse.json({ ok: true, problems: report!.problems.length, notes: report!.notes.length })
}
