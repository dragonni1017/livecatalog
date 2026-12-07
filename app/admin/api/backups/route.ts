import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { BACKUP_BUCKET } from '@/lib/backup'
import { runAndRecordBackup } from '@/lib/backup-run'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// Under /admin, so middleware.ts already requires the admin role.
//
// GET ?file=<YYYY-MM-DD>/<table>.json.gz -> redirect to a 5-minute signed link
//   (the bucket is private; this is the only way to open a backup).
// POST -> "Run backup now": the same run as the nightly cron (lock + job_runs).

export async function GET(request: NextRequest) {
  const file = request.nextUrl.searchParams.get('file') ?? ''
  if (!/^\d{4}-\d{2}-\d{2}\/[a-z0-9_]+\.(json\.gz|json)$/.test(file)) {
    return NextResponse.json({ error: 'Invalid file.' }, { status: 400 })
  }
  const { data, error } = await getAdminClient().storage.from(BACKUP_BUCKET).createSignedUrl(file, 300, { download: true })
  if (error || !data) return NextResponse.json({ error: 'Backup file not found.' }, { status: 404 })
  return NextResponse.redirect(data.signedUrl)
}

export async function POST() {
  const r = await runAndRecordBackup(getAdminClient(), 'admin Run backup now')
  if (r.status === 'ok') return NextResponse.json({ ok: true, date: r.manifest.date, tables: r.manifest.tables.length, rows: r.manifest.totalRows, bytes: r.manifest.totalBytes, skipped: r.manifest.skipped })
  if (r.status === 'busy') return NextResponse.json({ error: r.message }, { status: 409 })
  return NextResponse.json({ error: r.message }, { status: 500 })
}
