import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { isSmtpConfigured, sendMail } from '@/lib/email'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/emails   Send test email: one message to the signed-in
//   admin, from the same address order emails use (SALES_ALERT_FROM, else the
//   SMTP mailbox), so a refused sender shows up here the way it would on an
//   order. Logged in email_log as kind 'test' (lib/email.ts).

export const dynamic = 'force-dynamic'

export async function POST() {
  const user = await getSessionUser()
  if (!user?.email) return NextResponse.json({ error: 'Sign in again to send a test.' }, { status: 401 })
  if (!isSmtpConfigured()) return NextResponse.json({ error: 'SMTP is not configured (TITAN_SMTP_HOST / _PORT / _USER / _PASS).' }, { status: 503 })
  const from = process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER
  try {
    const how = await sendMail({
      kind: 'test',
      to: user.email,
      subject: 'lyusa.app test email',
      text: `This is a test from lyusa.app admin → Emails.\n\nIt was sent the way order emails are, from ${from}.\n`,
      from,
      replyTo: process.env.SALES_ALERT_TO || undefined,
    })
    return NextResponse.json({ ok: true, how, to: user.email, from: how === 'sent' ? from : process.env.TITAN_SMTP_USER, asked: from })
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : 'Send failed' }, { status: 502 })
  }
}
