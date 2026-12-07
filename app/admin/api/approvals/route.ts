import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { isSmtpConfigured, sendMail } from '@/lib/email'
import { greetingName } from '@/lib/order-emails'
import { listActiveRepEmails } from '@/lib/reps'
import { loadAccounts } from '@/lib/account-approvals-load'
import { approvalEmail, STANDARD_PRICING_NOTE } from '@/lib/account-approvals'

export const dynamic = 'force-dynamic'

// Approve new accounts (/admin/approvals, lib/account-approvals.ts). Under
// /admin, so middleware.ts already requires the admin role.
//
// POST { action: 'approve', tier, items: [{ email, rep? }], notify? }
// POST { action: 'standard', items: [{ email }] }
//   approve:  creates each account's customers row with that (active) tier and
//             optional sales rep (an active rep account), and emails them when
//             notify is true. A send failure never undoes the approval.
//   standard: creates the row with no tier ("reviewed: standard pricing"), so
//             it leaves the queue; no email.
// Never overwrites: an account that got a profile meanwhile is skipped. Only
// registered customer accounts (not admin/rep) can be approved.

const MAX_ITEMS = 200

type Result = { email: string; ok: boolean; message?: string; emailed?: boolean }

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = body.action
    if (action !== 'approve' && action !== 'standard') return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
    const items: { email: string; rep: string | null }[] = (Array.isArray(body.items) ? body.items : [])
      .map((i: { email?: unknown; rep?: unknown }) => ({
        email: typeof i?.email === 'string' ? i.email.trim().toLowerCase() : '',
        rep: typeof i?.rep === 'string' && i.rep.trim() ? i.rep.trim().toLowerCase() : null,
      }))
      .filter((i: { email: string }) => i.email)
    if (items.length === 0) return NextResponse.json({ error: 'Choose at least one account.' }, { status: 400 })
    if (items.length > MAX_ITEMS) return NextResponse.json({ error: `At most ${MAX_ITEMS} at a time.` }, { status: 400 })

    const db = getAdminClient()
    let tier: { code: string; label: string } | null = null
    if (action === 'approve') {
      const code = typeof body.tier === 'string' ? body.tier : ''
      const { data } = await db.from('price_tiers').select('code, label, active').eq('code', code).maybeSingle()
      if (!data || !data.active) return NextResponse.json({ error: 'Choose an active price tier.' }, { status: 400 })
      tier = { code: data.code, label: data.label }
      if (items.some((i) => i.rep)) {
        const reps = new Set(await listActiveRepEmails(db))
        const bad = items.find((i) => i.rep && !reps.has(i.rep))
        if (bad) return NextResponse.json({ error: `${bad.rep} is not an active rep account.` }, { status: 400 })
      }
    }

    // Only real customer accounts, and only ones still without a profile.
    const accounts = await loadAccounts(db)
    const byEmail = new Map(accounts.filter((a) => a.email).map((a) => [a.email!.toLowerCase(), a]))
    const { data: existing } = await db.from('customers').select('email').in('email', items.map((i) => i.email))
    const has = new Set((existing ?? []).map((r: { email: string }) => r.email.toLowerCase()))

    const actor = await getActorEmail()
    const results: Result[] = []
    for (const it of items) {
      const acct = byEmail.get(it.email)
      if (!acct) { results.push({ email: it.email, ok: false, message: 'No website account with this email.' }); continue }
      if (acct.role === 'admin' || acct.role === 'rep') { results.push({ email: it.email, ok: false, message: 'Staff account; nothing to approve.' }); continue }
      if (has.has(it.email)) { results.push({ email: it.email, ok: false, message: 'Already has a profile; change it on Customers.' }); continue }

      // Every insert carries the same keys (CLAUDE.md bulk-insert rule).
      const row = {
        email: it.email,
        name: acct.name ?? null,
        company: acct.company ?? null,
        price_tier_code: tier?.code ?? null,
        assigned_rep_email: action === 'approve' ? it.rep : null,
        notes: action === 'approve' ? `approved ${new Date().toISOString().slice(0, 10)} by ${actor}` : STANDARD_PRICING_NOTE,
      }
      const { data: ins, error } = await db.from('customers').upsert(row, { onConflict: 'email', ignoreDuplicates: true }).select('id')
      if (error) { results.push({ email: it.email, ok: false, message: 'Could not save; try again.' }); continue }
      if (!ins?.length) { results.push({ email: it.email, ok: false, message: 'Already has a profile; change it on Customers.' }); continue }

      await logAudit({
        action: action === 'approve' ? 'account_approved' : 'account_reviewed_standard',
        entity_type: 'customer',
        entity_id: ins[0].id,
        entity_label: it.email,
        new_value: action === 'approve' ? `${tier!.code}${it.rep ? ` rep ${it.rep}` : ''}` : 'standard pricing',
        performed_by: actor,
      })

      let emailed = false
      let message: string | undefined
      if (action === 'approve' && body.notify === true) {
        if (!isSmtpConfigured()) message = 'Approved; email not sent (mail is not set up).'
        else {
          try {
            const mail = approvalEmail({ greeting: greetingName(acct.name), tierLabel: tier!.label })
            await sendMail({ kind: 'account_approved', to: it.email, subject: mail.subject, text: mail.text, replyTo: process.env.SALES_ALERT_TO, from: process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER })
            emailed = true
          } catch (err) {
            console.error('[admin/approvals] email failed:', err)
            message = 'Approved, but the email could not be sent.'
          }
        }
      }
      results.push({ email: it.email, ok: true, emailed, message })
    }
    return NextResponse.json({ results, approved: results.filter((r) => r.ok).length })
  } catch (err) {
    console.error('[admin/approvals] error:', err)
    return NextResponse.json({ error: 'Could not save the approvals. Please try again.' }, { status: 500 })
  }
}
