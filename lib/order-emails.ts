import { isSmtpConfigured, sendMail } from '@/lib/email'
import { sanitizeGreetingName } from '@/lib/cart-session-items'
import { formatPriceCents, SHIPPING_NOTE } from '@/lib/order-rules'
import type { CheckoutContact } from '@/lib/types'
import { orderUrl } from '@/lib/order-access'
import { TAX_ESTIMATE_NOTE, taxTextLines, type OrderTaxFields } from '@/lib/sales-tax'
import { unitLabel } from '@/lib/order-units'
import { paidPrice, paidPriceText } from '@/lib/order-line-price'
import { shipmentLine, type Shipment } from '@/lib/shipments'

// "Estimated sales tax ...: $x\nEstimated total: $y\n" under the subtotal, or
// nothing when tax isn't collected for the ship-to state.
function taxBlock(tax: OrderTaxFields | undefined, subtotalCents: number, note: string | null): string {
  const lines = tax ? taxTextLines(tax, subtotalCents) : []
  if (!lines.length) return ''
  return lines.join('\n') + '\n' + (note ? `(${note})\n` : '')
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// Combines the manually-typed "CC sales rep" field with whichever rep was
// picked from the "Placed by (rep)" dropdown, so a rep is automatically on
// the email chain for any order attributed to them — not just when someone
// remembers to also fill in the separate CC field. Dedupes and validates
// both as email addresses (placedByRep is a dropdown of real rep accounts
// today, but this stays defensive against a malformed direct API call).
function buildRepCcList(contact: CheckoutContact): string | undefined {
  const candidates = [contact.ccEmail, contact.placedByRep]
    .map((v) => v?.trim().toLowerCase())
    .filter((v): v is string => !!v && EMAIL_RE.test(v))
  const unique = [...new Set(candidates)]
  return unique.length > 0 ? unique.join(', ') : undefined
}

type LineItem = {
  sku: string
  name: string
  unit_price_cents: number
  qty: number
  line_total_cents: number
  /** products.case_price_cents at order time, to show a case-break line as cases + extras. */
  case_price_cents?: number | null
  backorder_qty?: number
  order_unit?: 'pc' | 'pack' | 'case' | null
  unit_size?: number | null
}

// "2 cases (240 pcs)" for a pack/case line, else the bare piece count as before.
const qtyText = (li: LineItem) => unitLabel(li.qty, li.order_unit, li.unit_size) ?? String(li.qty)

// What was actually paid (lib/order-line-price.ts), not the catalog price.
const paidText = (li: LineItem) => paidPriceText(paidPrice(li, li.case_price_cents))

const backorderNote = (li: LineItem) => (li.backorder_qty ? ` (${li.backorder_qty} on backorder)` : '')

export async function notifyReps(args: {
  referenceCode: string
  contact: CheckoutContact
  lineItems: LineItem[]
  subtotalCents: number
  outOfStock: string[]
  discountPct?: number
  /** Replaces the "N% discount" note when the tier priced from case prices (migration 0084). */
  pricingNote?: string
  /** Estimated sales tax snapshot (lib/sales-tax.ts taxColumns). */
  tax?: OrderTaxFields
  /**
   * False when the buyer may not see prices (migration 0093): they checked
   * out without any. Reps still get the prices, but the subject has no total
   * and replies go to sales, not the customer, so a rep's reply (which quotes
   * this email) can't show the customer prices they were never shown.
   */
  buyerSawPrices?: boolean
}): Promise<void> {
  const to = process.env.SALES_ALERT_TO
  if (!isSmtpConfigured() || !to) {
    console.log('[orders] SMTP / SALES_ALERT_TO not set — skipping rep notification')
    return
  }

  const { referenceCode, contact, lineItems, subtotalCents, outOfStock, discountPct, pricingNote, tax, buyerSawPrices = true } = args
  const who = contact.company?.trim() || contact.name.trim()
  const subject = buyerSawPrices
    ? `New order request ${referenceCode} — ${who} (${formatPriceCents(subtotalCents)})`
    : `New order request ${referenceCode} — ${who} (customer saw no prices)`

  const cc = buildRepCcList(contact)

  const itemLines = lineItems
    .map((li) => `  ${qtyText(li)} × ${li.sku} — ${li.name}${paidText(li)} = ${formatPriceCents(li.line_total_cents)}${backorderNote(li)}`)
    .join('\n')

  const text =
    `New order request: ${referenceCode}\n\n` +
    (buyerSawPrices
      ? ''
      : `⚠️ This customer checked out WITHOUT seeing prices. Don't reply to or forward this email to them: ` +
        `it shows prices. Write to ${contact.email.trim()} in a new email.\n\n`) +
    `Customer\n` +
    `  Name:    ${contact.name.trim()}\n` +
    `  Email:   ${contact.email.trim()}\n` +
    `  Phone:   ${contact.phone?.trim() || '—'}\n` +
    `  Company: ${contact.company?.trim() || '—'}\n` +
    `  Rep:     ${contact.placedByRep?.trim() || '—'}\n` +
    `  PO #:    ${contact.poNumber?.trim() || '—'}\n` +
    `  CC:      ${cc || '—'}\n\n` +
    `Items\n${itemLines}\n\n` +
    `Subtotal: ${formatPriceCents(subtotalCents)}` +
    (pricingNote ? ` (${pricingNote})` : discountPct ? ` (${discountPct}% customer discount applied)` : '') +
    `\n` +
    taxBlock(tax, subtotalCents, 'estimate only; QuickBooks charges the real tax') +
    `\n` +
    (contact.notes?.trim() ? `Notes\n  ${contact.notes.trim()}\n\n` : '') +
    (outOfStock.length
      ? `⚠️ Backorders (over stock when ordered; confirm timing with the customer):\n${outOfStock.map((s) => `  ${s}`).join('\n')}\n\n`
      : '') +
    (buyerSawPrices
      ? `Reply to this email to reach the customer directly.\n`
      : `Replies to this email go to sales, not the customer.\n`)

  await sendMail({
    kind: 'order_reps',
    to,
    subject,
    text,
    // Unset = replies go to the From address (sales), never the customer.
    replyTo: buyerSawPrices ? contact.email.trim() : undefined,
    from: process.env.SALES_ALERT_FROM || undefined,
    cc,
  })
}

export async function notifyOrderStatusChange(args: {
  orderId: string
  status: 'contacted' | 'converted' | 'lost'
  db: Awaited<ReturnType<typeof import('@/lib/supabase').getAdminClient>>
}): Promise<void> {
  if (!isSmtpConfigured()) return

  const { orderId, status, db } = args
  const { data: order } = await db
    .from('order_requests')
    .select('customer_name, customer_email, reference_code, access_token')
    .eq('id', orderId)
    .single()

  if (!order) return

  // Carries the order's secret token: the reference alone no longer opens
  // the page (lib/order-access.ts).
  const trackUrl = orderUrl(order.reference_code, order.access_token)
  const replyTo = process.env.SALES_ALERT_TO
  const from = process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER

  let subject: string
  let text: string

  if (status === 'contacted') {
    subject = `Update on your order ${order.reference_code}`
    text = `Hi ${order.customer_name},\n\nWe've reviewed your order request and a member of our team will be in touch with you shortly to confirm availability and next steps.\n\nYour reference: ${order.reference_code}\nTrack your order: ${trackUrl}\n\nIf you have any questions in the meantime, just reply to this email.\n\n— L & Y USA`
  } else if (status === 'converted') {
    subject = `Your order ${order.reference_code} is confirmed`
    text = `Hi ${order.customer_name},\n\nGreat news — your order has been confirmed and is being processed by our team.\n\nYour reference: ${order.reference_code}\nTrack your order: ${trackUrl}\n\nIf you have any questions, just reply to this email.\n\n— L & Y USA`
  } else {
    subject = `Regarding your order request ${order.reference_code}`
    text = `Hi ${order.customer_name},\n\nThank you for your interest. Unfortunately, we're unable to fulfill order request ${order.reference_code} at this time — this may be due to availability, minimum quantities, or other factors.\n\nIf you'd like to discuss alternatives or place a new request, please reply to this email and we'll be happy to help.\n\n— L & Y USA`
  }

  try {
    await sendMail({ kind: 'order_status', to: order.customer_email, subject, text, replyTo, from })
  } catch (mailErr) {
    console.error('[admin/orders PATCH] customer email failed:', mailErr)
  }
}

/** Subject and body of the shipped email. Pure. */
export function shippedEmail(o: { name: string; reference: string; url: string; packages: Shipment[]; first: boolean }): { subject: string; text: string } {
  const n = o.packages.length
  const lead = o.first
    ? 'Your order is on its way.'
    : `${n === 1 ? 'Another package' : `${n} more packages`} from your order ${n === 1 ? 'is' : 'are'} on the way.`
  return {
    subject: o.first ? `Your order ${o.reference} has shipped` : `Shipping update for order ${o.reference}`,
    text: [
      `Hi ${greetingName(o.name)},`,
      '',
      lead,
      '',
      ...o.packages.map(shipmentLine),
      '',
      `Your reference: ${o.reference}`,
      `Order details: ${o.url}`,
      '',
      'If you have any questions, just reply to this email.',
      '',
      '— L & Y USA',
    ].join('\n'),
  }
}

/**
 * "Your order has shipped" (migration 0116), with a line per new package.
 * `first` = the order's first shipment; later saves say "shipping update".
 * Best-effort: never throws.
 */
export async function notifyShipped(args: {
  orderId: string
  packages: Shipment[]
  first: boolean
  db: Awaited<ReturnType<typeof import('@/lib/supabase').getAdminClient>>
}): Promise<void> {
  if (!isSmtpConfigured() || !args.packages.length) return
  const { data: order } = await args.db
    .from('order_requests')
    .select('customer_name, customer_email, reference_code, access_token')
    .eq('id', args.orderId)
    .single()
  if (!order) return
  const { subject, text } = shippedEmail({
    name: order.customer_name,
    reference: order.reference_code,
    url: orderUrl(order.reference_code, order.access_token),
    packages: args.packages,
    first: args.first,
  })
  try {
    await sendMail({
      kind: 'order_shipped',
      to: order.customer_email,
      subject,
      text,
      replyTo: process.env.SALES_ALERT_TO,
      from: process.env.SALES_ALERT_FROM || process.env.TITAN_SMTP_USER,
    })
  } catch (mailErr) {
    console.error('[orders/shipments] shipped email failed:', mailErr)
  }
}

/**
 * The name in "Hi …" on the customer confirmation. The order form is public
 * and this mail goes out from the company mailbox to the address typed in, so
 * the name is letters only (sanitizeGreetingName) AND name-shaped: at most 4
 * words and 40 characters, else "there". Otherwise a "name" can carry a
 * phishing sentence (security re-check 2026-12-03).
 */
export function greetingName(raw: unknown): string {
  const name = sanitizeGreetingName(raw)
  if (!name || name.length > 40 || name.split(' ').length > 4) return 'there'
  return name
}

export async function notifyCustomer(args: {
  referenceCode: string
  /** order_requests.access_token, so the tracking link opens the page. */
  accessToken: string | null
  contact: CheckoutContact
  lineItems: LineItem[]
  subtotalCents: number
  /** Estimated sales tax snapshot (lib/sales-tax.ts taxColumns). */
  tax?: OrderTaxFields
  /**
   * The buyer may not see prices ("Show prices only to approved customers",
   * migration 0093): items and quantities only, no prices, subtotal or tax.
   */
  hidePrices?: boolean
  /** Stock hidden from customers (lib/stock-visibility.ts): no "(N on backorder)" notes. */
  hideBackorders?: boolean
}): Promise<void> {
  if (!isSmtpConfigured()) {
    console.log('[orders] SMTP not set — skipping customer confirmation')
    return
  }

  const { referenceCode, accessToken, contact, lineItems, subtotalCents, tax, hidePrices = false, hideBackorders = false } = args
  const to = contact.email.trim()
  const note = (li: LineItem) => (hideBackorders ? '' : backorderNote(li))
  const subject = `We received your order request — ${referenceCode}`

  const itemLines = lineItems
    .map((li) =>
      hidePrices
        ? `  ${qtyText(li)} × ${li.name} (${li.sku})${note(li)}`
        : `  ${qtyText(li)} × ${li.name} (${li.sku})${paidText(li)} = ${formatPriceCents(li.line_total_cents)}${note(li)}`,
    )
    .join('\n')
  const totals = hidePrices
    ? `Pricing is confirmed by our team after we review your request.\n`
    : `Subtotal: ${formatPriceCents(subtotalCents)}\n` + taxBlock(tax, subtotalCents, TAX_ESTIMATE_NOTE)

  const text =
    `Hi ${greetingName(contact.name)},\n\n` +
    `Thanks for your request — we've received it and a member of our team will be in touch shortly to confirm availability and next steps.\n\n` +
    `Your reference: ${referenceCode}\n\n` +
    `Items requested\n${itemLines}\n\n` +
    totals +
    `${SHIPPING_NOTE}\n` +
    `\n` +
    `Track your order status: ${orderUrl(referenceCode, accessToken)}\n\n` +
    `This is a request, not a finalized order — pricing and availability are confirmed by our team before anything is charged.\n\n` +
    `If you have any questions, just reply to this email.\n\n` +
    `— L & Y USA\n`

  await sendMail({
    kind: 'order_customer',
    to,
    subject,
    text,
    replyTo: process.env.SALES_ALERT_TO || undefined,
    from: process.env.SALES_ALERT_FROM || undefined,
    // Puts the rep on the actual customer-facing thread (not just the
    // internal alert) so they see any reply the customer sends here too.
    cc: buildRepCcList(contact),
  })
}
