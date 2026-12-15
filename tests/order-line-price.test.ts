import { describe, expect, it } from 'vitest'
import { paidPrice, paidPriceText } from '../lib/order-line-price'
import { validateReturnRequest } from '../lib/returns'

// What an order line actually cost per piece (lib/order-line-price.ts), not
// the catalog price stored in order_items.unit_price_cents.
const NAME = 'Bow - 1/pk 12bx/cs' // 12 to a case

describe('paidPrice', () => {
  it('a line that divides evenly: that price', () => {
    const p = paidPrice({ name: NAME, qty: 11, line_total_cents: 11 * 720 }, 600)
    expect(p).toMatchObject({ label: '$7.20', exact: true, unitCents: 720 })
    expect(paidPriceText(p)).toBe(' @ $7.20')
  })

  it('a case-break line: cases + extras, like QuickBooks gets it', () => {
    const p = paidPrice({ name: NAME, qty: 47, line_total_cents: 29520 }, 600)
    expect(p.label).toBe('36 @ $6.00 case price + 11 @ $7.20')
    expect(p.exact).toBe(true)
    expect(p.parts).toEqual([
      { qty: 36, rateCents: 600, isCase: true },
      { qty: 11, rateCents: 720, isCase: false },
    ])
    expect(p.unitCents).toBe(628) // average, for one-number columns and refunds
    expect(paidPriceText(p)).toBe(': 36 @ $6.00 case price + 11 @ $7.20')
  })

  it("can't be split exactly (e.g. the case price changed): the rounded average, marked avg", () => {
    expect(paidPrice({ name: NAME, qty: 47, line_total_cents: 29520 }, 550)).toMatchObject({ label: '$6.28 avg', exact: false, unitCents: 628 })
    expect(paidPrice({ name: 'Box', qty: 3, line_total_cents: 1001 }, null)).toMatchObject({ label: '$3.34 avg', exact: false })
  })

  it('a Wholesale customer on a retail-stored line shows the Wholesale price, not retail', () => {
    // unit_price_cents would say $12.00; the customer paid $7.20.
    expect(paidPrice({ name: NAME, qty: 5, line_total_cents: 3600 }, 600).label).toBe('$7.20')
  })
})

describe('returns are valued at the paid price', () => {
  const ctx = (line_total_cents?: number) => ({
    orderId: '00000000-0000-4000-8000-000000000001',
    orderItems: [{ id: 'i1', sku: 'F1', name: NAME, unit_price_cents: 1200, qty: 10, ...(line_total_cents === undefined ? {} : { line_total_cents }) }],
    remaining: new Map([['i1', 10]]),
  })
  const body = { reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 2 }] }

  it('$7.20 a piece paid -> returned at $7.20, not the $12.00 catalog price', () => {
    const r = validateReturnRequest(body, ctx(7200))
    expect(r.ok && r.value.lines[0].unit_price_cents).toBe(720)
  })

  it('without a line total (older callers): the stored price, as before', () => {
    const r = validateReturnRequest(body, ctx())
    expect(r.ok && r.value.lines[0].unit_price_cents).toBe(1200)
  })
})
