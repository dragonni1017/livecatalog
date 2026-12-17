import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn(async () => {}) }))
vi.mock('@/lib/email', () => ({ isSmtpConfigured: () => true, sendMail }))

import { notifyCustomer, notifyReps } from '@/lib/order-emails'
import { SHIPPING_NOTE } from '@/lib/order-rules'

beforeEach(() => sendMail.mockClear())

describe('notifyReps', () => {
  type Mail = { subject: string; text: string; replyTo?: string }
  const alert = async (buyerSawPrices?: boolean) => {
    vi.stubEnv('SALES_ALERT_TO', 'sales@x.com')
    await notifyReps({
      referenceCode: 'ORD-2026-0003',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      contact: { name: 'Jane', email: 'jane@example.com', company: 'Jane Co' } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lineItems: [{ qty: 2, name: 'Widget', sku: 'W1', unit_price_cents: 250, line_total_cents: 500 }] as any,
      subtotalCents: 500,
      outOfStock: [],
      ...(buyerSawPrices === undefined ? {} : { buyerSawPrices }),
    })
    vi.unstubAllEnvs()
    return (sendMail.mock.calls.at(-1) as unknown as [Mail])[0]
  }

  it('lines show the price paid, a case-break line as cases + extras', async () => {
    vi.stubEnv('SALES_ALERT_TO', 'sales@x.com')
    await notifyReps({
      referenceCode: 'ORD-2026-0004',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      contact: { name: 'Jane', email: 'jane@example.com' } as any,
      lineItems: [
        // Stored at the $12.00 catalog price; paid 3 cases at $6.00 + 11 at $7.20.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { qty: 47, name: 'Bow - 1/pk 12bx/cs', sku: 'F1', unit_price_cents: 1200, line_total_cents: 29520, case_price_cents: 600 } as any,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { qty: 5, name: 'Box', sku: 'B2', unit_price_cents: 1200, line_total_cents: 3600 } as any,
      ],
      subtotalCents: 33120,
      outOfStock: [],
    })
    vi.unstubAllEnvs()
    const { text } = (sendMail.mock.calls.at(-1) as unknown as [Mail])[0]
    expect(text).toContain('47 × F1 — Bow - 1/pk 12bx/cs: 36 @ $6.00 case price + 11 @ $7.20 = $295.20')
    expect(text).toContain('5 × B2 — Box @ $7.20 = $36.00')
    expect(text).not.toContain('$12.00')
  })

  it('a buyer who saw prices: total in the subject, replies go to the customer', async () => {
    const m = await alert()
    expect(m.subject).toBe('New order request ORD-2026-0003 — Jane Co ($5.00)')
    expect(m.replyTo).toBe('jane@example.com')
    expect(m.text).toContain('Reply to this email to reach the customer directly.')
    expect(m.text).not.toContain('WITHOUT seeing prices')
  })

  it("a buyer who saw no prices: reps still see prices, but a reply can't reach the customer", async () => {
    const m = await alert(false)
    expect(m.subject).toBe('New order request ORD-2026-0003 — Jane Co (customer saw no prices)')
    expect(m.subject).not.toContain('$')
    expect(m.replyTo).toBeUndefined()
    expect(m.text).toContain("This customer checked out WITHOUT seeing prices. Don't reply to or forward this email to them")
    expect(m.text).toContain('Write to jane@example.com in a new email.')
    expect(m.text).toContain('@ $2.50 = $5.00')
    expect(m.text).toContain('Replies to this email go to sales, not the customer.')
    expect(m.text).not.toContain('Reply to this email to reach the customer directly.')
  })
})

describe('notifyCustomer', () => {
  it('tells the customer shipping is billed separately, after the subtotal', async () => {
    await notifyCustomer({
      referenceCode: 'ORD-2026-0001',
      accessToken: 'tok',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      contact: { name: 'Jane', email: 'jane@example.com' } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lineItems: [{ qty: 2, name: 'Widget', sku: 'W1', unit_price_cents: 250, line_total_cents: 500 }] as any,
      subtotalCents: 500,
    })
    const { text } = (sendMail.mock.calls[0] as unknown as [{ text: string }])[0]
    expect(text).toContain(`Subtotal: $5.00\n${SHIPPING_NOTE}\n`)
  })

  it('has no prices for a buyer who may not see them (migration 0093)', async () => {
    await notifyCustomer({
      referenceCode: 'ORD-2026-0002',
      accessToken: 'tok',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      contact: { name: 'Jane', email: 'jane@example.com' } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lineItems: [{ qty: 2, name: 'Widget', sku: 'W1', unit_price_cents: 250, line_total_cents: 500 }] as any,
      subtotalCents: 500,
      tax: { tax_state: 'CA', tax_rate_percent: 7.25, tax_estimate_cents: 36, tax_exempt_reason: null },
      hidePrices: true,
    })
    const { text } = (sendMail.mock.calls[0] as unknown as [{ text: string }])[0]
    expect(text).toContain('  2 × Widget (W1)\n')
    expect(text).toContain('Pricing is confirmed by our team')
    expect(text).not.toMatch(/\$\d/)
    expect(text).not.toContain('Subtotal')
  })

  it('says "on backorder" normally, and not while stock is hidden from customers', async () => {
    const base = {
      referenceCode: 'ORD-2026-0003',
      accessToken: 'tok',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      contact: { name: 'Jane', email: 'jane@example.com' } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lineItems: [{ qty: 8, name: 'Widget', sku: 'W1', unit_price_cents: 250, line_total_cents: 2000, backorder_qty: 3 }] as any,
      subtotalCents: 2000,
    }
    await notifyCustomer(base)
    await notifyCustomer({ ...base, hideBackorders: true })
    const [shown, hidden] = sendMail.mock.calls.map((c) => (c as unknown as [{ text: string }])[0].text)
    expect(shown).toContain('(3 on backorder)')
    expect(hidden).not.toContain('backorder')
    expect(hidden).toContain('8 × Widget (W1)')
  })
})
