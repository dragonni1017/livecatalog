import { isSmtpConfigured, sendMail } from '@/lib/email'
import { formatPriceCents } from '@/lib/order-rules'
import { greetingName } from '@/lib/order-emails'
import { orderUrl } from '@/lib/order-access'
import { RETURN_REASONS, returnTotalCents, type ReturnReason, type ReturnRequestItem } from '@/lib/returns'

// Emails for return requests (lib/returns.ts). Staff get new requests the same
// way they get new orders (SALES_ALERT_TO, CC the order's rep); the customer
// hears back when a request is approved or declined.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export interface ReturnEmailOrder {
  reference_code: string
  customer_name: string
  customer_email: string
  customer_company: string | null
  access_token: string | null
  placed_by_rep: string | null
  assigned_rep_email: string | null
}

const itemLines = (items: ReturnRequestItem[]) =>
  items.map((i) => `  ${i.qty} × ${i.sku} — ${i.name} @ ${formatPriceCents(i.unit_price_cents)}`).join('\n')

/** The order's rep(s), for CC. placed_by_rep is free text, so only real addresses. */
export function repCc(order: Pick<ReturnEmailOrder, 'placed_by_rep' | 'assigned_rep_email'>): string | undefined {
  const list = [order.placed_by_rep, order.assigned_rep_email]
    .map((v) => v?.trim().toLowerCase())
    .filter((v): v is string => !!v && EMAIL_RE.test(v))
  const unique = [...new Set(list)]
  return unique.length ? unique.join(', ') : undefined
}

export async function notifyStaffOfReturn(args: {
  rmaNumber: string
  order: ReturnEmailOrder
  reason: ReturnReason
  details: string | null
  items: ReturnRequestItem[]
  photoCount: number
}): Promise<void> {
  const to = process.env.SALES_ALERT_TO
  if (!isSmtpConfigured() || !to) {
    console.log('[returns] SMTP / SALES_ALERT_TO not set — skipping staff notification')
    return
  }
  const { rmaNumber, order, reason, details, items, photoCount } = args
  const who = order.customer_company?.trim() || order.customer_name
  const text =
    `New return request ${rmaNumber} for order ${order.reference_code}\n\n` +
    `Customer: ${order.customer_name} <${order.customer_email}>${order.customer_company ? ` (${order.customer_company})` : ''}\n` +
    `Reason:   ${RETURN_REASONS[reason]}\n` +
    (details ? `Details:\n${details}\n` : '') +
    `\nItems\n${itemLines(items)}\n` +
    `Value: ${formatPriceCents(returnTotalCents(items))}\n` +
    `Photos: ${photoCount}\n\n` +
    `Approve or decline: https://lyusa.app/admin/returns\n` +
    `Nothing changes in QuickBooks until someone issues a credit memo there.`
  try {
    await sendMail({
      kind: 'return_request',
      to,
      cc: repCc(order),
      subject: `Return request ${rmaNumber} — ${who} (${order.reference_code})`,
      text,
      replyTo: order.customer_email,
      from: process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER,
    })
  } catch (err) {
    console.error('[returns] staff email failed:', err)
  }
}

export async function notifyCustomerOfReturnDecision(args: {
  rmaNumber: string
  order: ReturnEmailOrder
  status: 'approved' | 'declined'
  note: string | null
  items: ReturnRequestItem[]
}): Promise<void> {
  if (!isSmtpConfigured()) return
  const { rmaNumber, order, status, note, items } = args
  const link = orderUrl(order.reference_code, order.access_token)
  const hi = `Hi ${greetingName(order.customer_name)},\n\n`
  const body =
    status === 'approved'
      ? `Your return request ${rmaNumber} for order ${order.reference_code} has been approved.\n\n` +
        `Items\n${itemLines(items)}\n\n` +
        (note ? `From our team:\n${note}\n\n` : '') +
        `Please write ${rmaNumber} on the outside of the box. If you have questions about shipping it back or the credit, just reply to this email.\n\n`
      : `We've reviewed your return request ${rmaNumber} for order ${order.reference_code}, and we're unable to accept it.\n\n` +
        (note ? `From our team:\n${note}\n\n` : '') +
        `If you have questions, just reply to this email.\n\n`
  try {
    await sendMail({
      kind: 'return_decision',
      to: order.customer_email,
      subject: status === 'approved' ? `Return ${rmaNumber} approved — ${order.reference_code}` : `Return ${rmaNumber} — ${order.reference_code}`,
      text: hi + body + `Your order: ${link}\n\n— L & Y USA`,
      replyTo: process.env.SALES_ALERT_TO,
      from: process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER,
    })
  } catch (err) {
    console.error('[returns] customer email failed:', err)
  }
}
