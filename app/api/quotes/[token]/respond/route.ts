import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import { logAudit } from '@/lib/audit'
import { isSmtpConfigured, sendMail } from '@/lib/email'
import { isShareToken, parseResponse } from '@/lib/quotes'

export const dynamic = 'force-dynamic'

// POST /api/quotes/[token]/respond { response: 'approved' | 'changes', message? }
// The customer's answer to a shared quote (migration 0117). Public on purpose:
// the random link token is the only key, like an order's access token. Saves
// the latest answer on the saved order and emails the rep who shared it.
// Creates no order: the rep submits the saved order as usual.

const limiter = createRateLimiter({ name: 'quote-respond', limit: 10, windowMs: 10 * 60_000 })
type Ctx = { params: Promise<{ token: string }> }
const gone = () => NextResponse.json({ error: 'This quote link isn’t active any more. Please contact your sales rep.' }, { status: 404 })

export async function POST(request: NextRequest, { params }: Ctx) {
  const { token } = await params
  if (!isShareToken(token)) return gone()
  if (!(await limiter.hit(clientIp(request)))) {
    return NextResponse.json({ error: 'Too many requests. Please wait a few minutes.' }, { status: 429 })
  }
  const parsed = parseResponse(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })

  try {
    const db = getAdminClient()
    const { data: q, error } = await db
      .from('saved_orders')
      .select('id, label, owner_email, contact, customer_email, submitted_at')
      .eq('share_token', token)
      .maybeSingle()
    if (error || !q) return gone()
    if (q.submitted_at) return NextResponse.json({ error: 'This order has already been placed.' }, { status: 409 })

    const now = new Date().toISOString()
    const { error: upErr } = await db
      .from('saved_orders')
      .update({ customer_response: parsed.response, customer_response_at: now, customer_message: parsed.message })
      .eq('id', q.id)
    if (upErr) throw new Error(upErr.message)

    const who = ((q.contact as { company?: string; name?: string } | null)?.company || (q.contact as { name?: string } | null)?.name || q.customer_email || 'The customer').toString()
    await logAudit({
      action: parsed.response === 'approved' ? 'quote_approved' : 'quote_changes_requested',
      entity_type: 'saved_order', entity_id: q.id, entity_label: q.label,
      new_value: parsed.message ?? undefined, performed_by: 'customer (quote link)',
    })

    if (isSmtpConfigured() && q.owner_email) {
      const approved = parsed.response === 'approved'
      const text = [
        `${who} ${approved ? 'approved' : 'asked for changes to'} your quote "${q.label}".`,
        ...(parsed.message ? ['', 'Their message:', parsed.message] : []),
        '',
        approved
          ? 'Open it on your saved orders, Resume, and place the order: https://lyusa.app/saved-orders'
          : 'Update it from your saved orders (Resume, change, Save order, then Share quote again): https://lyusa.app/saved-orders',
      ].join('\n')
      try {
        await sendMail({
          kind: 'quote_response',
          to: q.owner_email,
          subject: `${approved ? 'Quote approved' : 'Changes requested'}: ${q.label}`.slice(0, 150),
          text,
          from: process.env.SALES_ALERT_FROM || undefined,
        })
      } catch (mailErr) {
        console.error('[quotes respond] email failed:', mailErr)
      }
    }
    return NextResponse.json({ ok: true, response: parsed.response, at: now })
  } catch (err) {
    console.error('[quotes respond]', err)
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
