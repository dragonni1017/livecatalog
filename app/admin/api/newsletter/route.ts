import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { logAudit } from '@/lib/audit'
import { NEWSLETTER_TABLE, signupsCsv, type SignupRow } from '@/lib/newsletter'

export const dynamic = 'force-dynamic'

// Newsletter signups (migration 0110). Under /admin, so middleware already
// gates it behind the admin login and two-factor.

/** j***@shop.com: enough for the audit trail without keeping a removed address. */
function masked(email: string): string {
  const [user, domain] = email.split('@')
  return `${user.slice(0, 1)}***@${domain ?? ''}`
}

// GET → CSV download of every signup, newest first.
export async function GET() {
  const db = getAdminClient()
  const rows: SignupRow[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from(NEWSLETTER_TABLE)
      .select('email, source, created_at')
      .order('created_at', { ascending: false })
      .order('email')
      .range(from, from + 999)
    if (error) {
      console.error('[admin/newsletter GET]', error.message)
      return NextResponse.json({ error: 'Could not load the signups.' }, { status: 500 })
    }
    rows.push(...((data ?? []) as SignupRow[]))
    if (!data || data.length < 1000) break
  }
  const day = new Date().toISOString().slice(0, 10)
  return new NextResponse(signupsCsv(rows), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="newsletter-signups-${day}.csv"`,
      'Cache-Control': 'no-store',
    },
  })
}

// DELETE { email } → removes one signup (someone asked to be taken off).
export async function DELETE(request: NextRequest) {
  const body = await request.json().catch(() => null)
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!email) return NextResponse.json({ error: 'Which email?' }, { status: 400 })
  const db = getAdminClient()
  const { data, error } = await db.from(NEWSLETTER_TABLE).delete().eq('email', email).select('email')
  if (error) {
    console.error('[admin/newsletter DELETE]', error.message)
    return NextResponse.json({ error: 'Could not remove it. Please try again.' }, { status: 500 })
  }
  if (!data?.length) return NextResponse.json({ error: 'That email is not on the list.' }, { status: 404 })
  await logAudit({ action: 'newsletter_signup_removed', entity_type: 'newsletter_signup', entity_label: masked(email) })
  return NextResponse.json({ ok: true })
}
