// How one order line goes to QuickBooks as sales order line(s)
// (app/api/qbwc/route.ts). QuickBooks takes a per-unit Rate, but an order
// line only keeps its qty and total. Most totals divide evenly. A line with
// the case break (lib/order-rules.ts caseBreakLineCents, 2026-12-14) doesn't:
// 3 cases of 12 at $6.00 + 11 at $7.20 = $295.20 over 47 pieces is $6.2809
// each, which rounded to $6.28 sent QuickBooks $295.16. Such a line goes as
// two lines instead, the full cases at the case price and the extras at
// their price, so the total matches the quote to the cent.
//
// The split is only used when it reproduces the total exactly with the
// product's case price at sync time; otherwise (the case price changed since
// the order, or the line was priced some other way) it's one line at the
// rounded rate, as before.

import { unitSizes } from './order-units'

export interface QbOrderLinePart {
  qty: number
  rateCents: number
  /** Shown in the QuickBooks line description. */
  note: string
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

export function qbLineParts(
  item: { name: string; qty: number; line_total_cents: number },
  product: { case_price_cents: number | null } | null,
): QbOrderLinePart[] {
  const { qty, line_total_cents: total } = item
  if (qty > 0 && total % qty === 0) {
    return [{ qty, rateCents: total / qty, note: `ordered @ ${dollars(total / qty)}/ea` }]
  }
  const size = unitSizes(item.name).case
  const kase = Number(product?.case_price_cents)
  if (size && size > 1 && kase > 0 && qty > size) {
    const casePieces = Math.floor(qty / size) * size
    const extras = qty - casePieces
    const rest = total - casePieces * kase
    if (extras > 0 && rest > 0 && rest % extras === 0 && rest / extras > kase) {
      const cases = casePieces / size
      return [
        { qty: casePieces, rateCents: kase, note: `${cases} case${cases === 1 ? '' : 's'} of ${size} @ ${dollars(kase)}/ea, case price` },
        { qty: extras, rateCents: rest / extras, note: `${extras} extra @ ${dollars(rest / extras)}/ea` },
      ]
    }
  }
  const rate = Math.round(total / qty)
  return [{ qty, rateCents: rate, note: `ordered @ ${dollars(rate)}/ea` }]
}
