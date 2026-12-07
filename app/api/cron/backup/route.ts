import { NextRequest, NextResponse } from 'next/server'
import { hasBearerSecret } from '@/lib/request-auth'
import { runAndRecordBackup } from '@/lib/backup-run'

// GET /api/cron/backup  (Vercel Cron, daily 11:00 UTC; vercel.json)
//
// Nightly backup of the business data to the private `backups` bucket
// (lib/backup.ts, migration 0098). Every /api/* route is public
// (middleware.ts), so the CRON_SECRET bearer check is the only guard, and it
// fails closed (lib/request-auth.ts).

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: NextRequest) {
  if (!hasBearerSecret(request, 'CRON_SECRET')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const { getAdminClient } = await import('@/lib/supabase')
  const r = await runAndRecordBackup(getAdminClient(), 'cron /api/cron/backup')
  if (r.status === 'ok') return NextResponse.json({ ok: true, date: r.manifest.date, rows: r.manifest.totalRows, bytes: r.manifest.totalBytes })
  if (r.status === 'busy') return NextResponse.json({ ok: true, skipped: r.message })
  return NextResponse.json({ ok: false, error: r.message }, { status: 500 })
}
