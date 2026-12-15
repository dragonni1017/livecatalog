import { describe, expect, it } from 'vitest'
import { qbLineParts } from '../lib/qb-order-lines'
import { buildSalesOrderAddRq } from '../lib/qbxml'

// Order lines -> QuickBooks sales order lines (app/api/qbwc/route.ts).
const NAME = 'Bow - 1/pk 12bx/cs' // 12 to a case
const sum = (parts: { qty: number; rateCents: number }[]) => parts.reduce((n, p) => n + p.qty * p.rateCents, 0)

describe('qbLineParts', () => {
  it('a line that divides evenly: one line, as before', () => {
    expect(qbLineParts({ name: NAME, qty: 11, line_total_cents: 11 * 720 }, { case_price_cents: 600 })).toEqual([
      { qty: 11, rateCents: 720, note: 'ordered @ $7.20/ea' },
    ])
    // Whole cases only: the case price divides evenly too.
    expect(qbLineParts({ name: NAME, qty: 24, line_total_cents: 24 * 600 }, { case_price_cents: 600 })).toEqual([
      { qty: 24, rateCents: 600, note: 'ordered @ $6.00/ea' },
    ])
  })

  it('3 cases + 11 (ORD-2026-EXC-0053, $295.20): two lines, exact total', () => {
    const parts = qbLineParts({ name: NAME, qty: 47, line_total_cents: 29520 }, { case_price_cents: 600 })
    expect(parts).toEqual([
      { qty: 36, rateCents: 600, note: '3 cases of 12 @ $6.00/ea, case price' },
      { qty: 11, rateCents: 720, note: '11 extra @ $7.20/ea' },
    ])
    expect(sum(parts)).toBe(29520) // was 47 x $6.28 = $295.16
  })

  it('1 case + 2: "1 case"', () => {
    const parts = qbLineParts({ name: NAME, qty: 14, line_total_cents: 12 * 600 + 2 * 720 }, { case_price_cents: 600 })
    expect(parts.map((p) => p.note)).toEqual(['1 case of 12 @ $6.00/ea, case price', '2 extra @ $7.20/ea'])
    expect(sum(parts)).toBe(8640)
  })

  it("falls back to one rounded line when the split doesn't reproduce the total", () => {
    // The case price changed since the order: $5.50 now, $6.00 then.
    expect(qbLineParts({ name: NAME, qty: 47, line_total_cents: 29520 }, { case_price_cents: 550 })).toEqual([
      { qty: 47, rateCents: 628, note: 'ordered @ $6.28/ea' },
    ])
    // No case price, no pack spec, or under a case: as before.
    expect(qbLineParts({ name: NAME, qty: 47, line_total_cents: 29520 }, { case_price_cents: null })).toHaveLength(1)
    expect(qbLineParts({ name: 'Bow', qty: 47, line_total_cents: 29520 }, { case_price_cents: 600 })).toHaveLength(1)
    expect(qbLineParts({ name: NAME, qty: 7, line_total_cents: 2501 }, { case_price_cents: 300 })).toEqual([
      { qty: 7, rateCents: 357, note: 'ordered @ $3.57/ea' },
    ])
    expect(qbLineParts({ name: NAME, qty: 47, line_total_cents: 29520 }, null)).toHaveLength(1)
  })

  it('never splits so the extras cost less than the case price', () => {
    // 36 at $6.00 + 1 at $5.00: the "extra" would cost less than a case
    // piece, so this wasn't the case break; one line.
    expect(qbLineParts({ name: NAME, qty: 37, line_total_cents: 36 * 600 + 500 }, { case_price_cents: 600 })).toHaveLength(1)
  })
})

describe('the SalesOrderAdd for a split line', () => {
  it('two SalesOrderLineAdd for the same item, rates that add up to the quote', () => {
    const parts = qbLineParts({ name: NAME, qty: 47, line_total_cents: 29520 }, { case_price_cents: 600 })
    const xml = buildSalesOrderAddRq({
      qbCustomerListId: 'C1',
      memo: 'ORD-2026-EXC-0053',
      lines: parts.map((p) => ({ qbItemListId: 'I1', desc: `${NAME} (${p.note})`, qty: p.qty, rateCents: p.rateCents })),
    })
    expect(xml.match(/<SalesOrderLineAdd>/g)).toHaveLength(2)
    expect(xml).toContain('<Quantity>36</Quantity>\n      <Rate>6.00</Rate>')
    expect(xml).toContain('<Quantity>11</Quantity>\n      <Rate>7.20</Rate>')
    expect(xml).toContain('<Desc>Bow - 1/pk 12bx/cs (3 cases of 12 @ $6.00/ea, case price)</Desc>')
  })
})
