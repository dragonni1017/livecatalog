// What an order line actually cost per piece, for everything that shows or
// values one: emails, the order page, admin order views and exports, quotes,
// returns.
//
// order_items.unit_price_cents is the catalog (retail) price at order time;
// tier, case and $300-order pricing only change line_total_cents. So "47 @
// $12.00 = $295.20" was what everyone saw. The paid price comes from the line
// total instead, split into case + extras the same way the QuickBooks sales
// order is (lib/qb-order-lines.ts), so every place agrees with QuickBooks.

import { qbLineParts } from './qb-order-lines'
import { formatPriceCents } from './order-rules'
import type { getAdminClient } from './supabase'

export interface PaidPart {
  qty: number
  rateCents: number
  /** The full-case part of a case-break line. */
  isCase: boolean
}

export interface PaidPrice {
  parts: PaidPart[]
  /** The parts add up to the line total exactly (false = a rounded average). */
  exact: boolean
  /** Average paid per piece, rounded: one number for a column or a refund. */
  unitCents: number
  /** "$7.20", "36 @ $6.00 case price + 11 @ $7.20" or "$6.28 avg". */
  label: string
}

export function paidPrice(
  line: { name: string; qty: number; line_total_cents: number },
  casePriceCents: number | null | undefined,
): PaidPrice {
  const raw = qbLineParts(line, { case_price_cents: casePriceCents ?? null })
  const parts = raw.map((p, i) => ({ qty: p.qty, rateCents: p.rateCents, isCase: raw.length === 2 && i === 0 }))
  const exact = parts.reduce((n, p) => n + p.qty * p.rateCents, 0) === line.line_total_cents
  const unitCents = line.qty > 0 ? Math.round(line.line_total_cents / line.qty) : 0
  const label =
    parts.length === 2
      ? parts.map((p) => `${p.qty} @ ${formatPriceCents(p.rateCents)}${p.isCase ? ' case price' : ''}`).join(' + ')
      : `${formatPriceCents(parts[0].rateCents)}${exact ? '' : ' avg'}`
  return { parts, exact, unitCents, label }
}

/** products.case_price_cents by SKU, for paidPrice on stored order lines. */
export async function loadCasePrices(db: ReturnType<typeof getAdminClient>, skus: string[]): Promise<Map<string, number | null>> {
  const unique = [...new Set(skus)]
  if (!unique.length) return new Map()
  const { data } = await db.from('products').select('sku, case_price_cents').in('sku', unique)
  return new Map((data ?? []).map((p) => [p.sku as string, (p.case_price_cents as number | null) ?? null]))
}

/**
 * The price part of an email line: " @ $7.20" for one price, ": 36 @ $6.00
 * case price + 11 @ $7.20" for a case-break line.
 */
export function paidPriceText(p: PaidPrice): string {
  return p.parts.length === 2 ? `: ${p.label}` : ` @ ${p.label}`
}
