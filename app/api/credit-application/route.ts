import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { isSmtpConfigured, sendMail } from '@/lib/email'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

// Public form. Every submission is stored and emailed to SALES_ALERT_TO, so
// fields are type-checked and capped, and each IP gets 5 an hour (per server
// instance, lib/rate-limit.ts). Security re-check 2026-12-03.
const limiter = createRateLimiter({ name: 'credit-application', limit: 5, windowMs: 60 * 60_000 })
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** A trimmed string, or null when missing/blank. Non-strings count as missing; numbers are accepted as text. */
function text(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  if (typeof v !== 'string') return null
  return v.trim() || null
}

export async function POST(request: NextRequest) {
  if (!(await limiter.hit(clientIp(request)))) {
    return NextResponse.json({ error: 'Too many applications from this connection. Please try again later.' }, { status: 429 })
  }
  try {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })

    const f = {
      companyName: text(body.company_name),
      contactName: text(body.contact_name),
      email: text(body.email)?.toLowerCase() ?? null,
      phone: text(body.phone),
      address: text(body.address),
      yearsInBusiness: text(body.years_in_business),
      annualPurchaseEstimate: text(body.annual_purchase_estimate),
      tradeReferences: text(body.trade_references),
      notes: text(body.notes),
    }
    const requestedTerms = text(body.requested_terms) ?? 'net-30'

    if (!f.companyName || !f.contactName || !f.email) {
      return NextResponse.json({ error: 'Company name, contact name, and email are required.' }, { status: 400 })
    }
    if (!EMAIL_RE.test(f.email)) {
      return NextResponse.json({ error: 'Please enter a valid email address.' }, { status: 400 })
    }
    if (!['net-30', 'net-60'].includes(requestedTerms)) {
      return NextResponse.json({ error: 'Invalid terms selection.' }, { status: 400 })
    }
    const caps: [keyof typeof f, number][] = [['tradeReferences', 4000], ['notes', 4000], ['address', 500]]
    for (const [k, v] of Object.entries(f) as [keyof typeof f, string | null][]) {
      const max = caps.find(([c]) => c === k)?.[1] ?? 200
      if (v && v.length > max) return NextResponse.json({ error: 'One of the fields is too long.' }, { status: 400 })
    }

    const db = getAdminClient()
    const { error } = await db.from('credit_applications').insert({
      company_name:             f.companyName,
      contact_name:             f.contactName,
      email:                    f.email,
      phone:                    f.phone,
      address:                  f.address,
      years_in_business:        f.yearsInBusiness,
      annual_purchase_estimate: f.annualPurchaseEstimate,
      requested_terms:          requestedTerms,
      trade_references:         f.tradeReferences,
      notes:                    f.notes,
    })

    if (error) throw error

    // Notify the sales team
    const to = process.env.SALES_ALERT_TO
    if (isSmtpConfigured() && to) {
      await sendMail({ kind: 'credit_application',
        to,
        subject: `Net-terms application — ${f.companyName}`,
        text: [
          `New net-terms credit application received.`,
          ``,
          `Company:   ${f.companyName}`,
          `Contact:   ${f.contactName}`,
          `Email:     ${f.email}`,
          `Phone:     ${f.phone || '—'}`,
          `Address:   ${f.address || '—'}`,
          ``,
          `Requested terms:         ${requestedTerms}`,
          `Years in business:       ${f.yearsInBusiness || '—'}`,
          `Est. annual purchases:   ${f.annualPurchaseEstimate || '—'}`,
          ``,
          `Trade references:`,
          f.tradeReferences || '(none provided)',
          ``,
          `Additional notes:`,
          f.notes || '(none)',
          ``,
          `Review at: ${process.env.NEXT_PUBLIC_SITE_URL ?? 'https://livecatalog.vercel.app'}/admin/credit-applications`,
        ].join('\n'),
      })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[credit-application] error:', err)
    return NextResponse.json({ error: 'Failed to submit application. Please try again.' }, { status: 500 })
  }
}
