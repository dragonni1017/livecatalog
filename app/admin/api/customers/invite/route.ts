import { randomBytes } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { isSmtpConfigured, sendMail } from '@/lib/email'
import { INVITE_REPEAT_MINUTES, inviteEmail, inviteLink } from '@/lib/customer-invite'

export const dynamic = 'force-dynamic'

// POST { email } -> { mode: 'created' | 'existing' }
// Invite a customer profile's email to the website (lib/customer-invite.ts).
// Under /admin, so middleware.ts already requires the admin role.
//   No account yet: create it (email confirmed, a random password nobody
//     sees, no role = customer, the same as a self-registered account) and
//     email a set-password link.
//   Account exists: create nothing; email a set/reset-password link.
//   Admin or rep account: refused, never touched.
// The profile's tier and rep apply from the first sign-in, because pricing
// and order ownership are keyed by the same email.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type Db = ReturnType<typeof getAdminClient>

async function findUser(db: Db, email: string) {
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw new Error(error.message)
    const users = data?.users ?? []
    const hit = users.find((u) => u.email?.toLowerCase() === email)
    if (hit) return hit
    if (users.length < 1000) return null
  }
  return null
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (!EMAIL_RE.test(email)) return NextResponse.json({ error: 'Valid email is required.' }, { status: 400 })
    if (!isSmtpConfigured()) return NextResponse.json({ error: 'Email sending is not set up, so no invite can be sent.' }, { status: 503 })

    const db = getAdminClient()
    const { data: profile } = await db.from('customers').select('email, name, price_tier_code').eq('email', email).maybeSingle()
    if (!profile) return NextResponse.json({ error: 'Add a customer profile for this email first.' }, { status: 404 })

    // One invite per email per INVITE_REPEAT_MINUTES (double clicks, impatience).
    const since = new Date(Date.now() - INVITE_REPEAT_MINUTES * 60_000).toISOString()
    const { data: recent } = await db
      .from('email_log')
      .select('id')
      .eq('kind', 'customer_invite')
      .eq('recipient', email)
      .neq('status', 'failed')
      .gte('sent_at', since)
      .limit(1)
    if (recent?.length) {
      return NextResponse.json({ error: `An invite was sent to ${email} in the last ${INVITE_REPEAT_MINUTES} minutes. Give it a moment before sending another.` }, { status: 429 })
    }

    const existing = await findUser(db, email)
    const role = existing?.app_metadata?.role
    if (role === 'admin' || role === 'rep') {
      return NextResponse.json({ error: 'That email is a staff account; invites are for customers only.' }, { status: 400 })
    }

    let mode: 'created' | 'existing' = 'existing'
    if (!existing) {
      const { error } = await db.auth.admin.createUser({
        email,
        // Never shown or sent: the customer chooses their own through the link.
        password: randomBytes(24).toString('base64url'),
        email_confirm: true,
        user_metadata: { name: profile.name ?? undefined },
      })
      if (error) throw new Error(`createUser: ${error.message}`)
      mode = 'created'
    }

    // generateLink does not send Supabase's own email.
    const { data: link, error: linkError } = await db.auth.admin.generateLink({ type: 'recovery', email })
    const hashed = link?.properties?.hashed_token
    if (linkError || !hashed) throw new Error(`generateLink: ${linkError?.message ?? 'no token'}`)

    let tierLabel: string | null = null
    if (profile.price_tier_code) {
      const { data: tier } = await db.from('price_tiers').select('label, active').eq('code', profile.price_tier_code).maybeSingle()
      tierLabel = tier?.active ? tier.label : null
    }

    const { subject, text } = inviteEmail({ mode, name: profile.name, tierLabel, link: inviteLink(new URL(request.url).origin, hashed) })
    try {
      await sendMail({
        kind: 'customer_invite',
        to: email,
        subject,
        text,
        replyTo: process.env.SALES_ALERT_TO,
        from: process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER,
      })
    } catch (mailErr) {
      console.error('[admin/customers/invite] email failed:', mailErr)
      return NextResponse.json(
        { error: mode === 'created' ? 'The account was created, but the email could not be sent. Try Send invite again.' : 'The email could not be sent. Please try again.', mode },
        { status: 502 },
      )
    }

    await logAudit({
      action: mode === 'created' ? 'customer_invited' : 'customer_password_link_sent',
      entity_type: 'customer',
      entity_label: email,
      new_value: mode === 'created' ? 'account created + invite emailed' : 'set-password link emailed',
      performed_by: await getActorEmail(),
    })
    return NextResponse.json({ mode })
  } catch (err) {
    console.error('[admin/customers/invite] error:', err)
    return NextResponse.json({ error: 'Could not send the invite. Please try again.' }, { status: 500 })
  }
}
