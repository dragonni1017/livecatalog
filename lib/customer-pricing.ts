import type { getAdminClient } from '@/lib/supabase'
import { unitSizes } from '@/lib/order-units'
import { caseBreakEligible, ORDER_WHOLESALE_MIN_CENTS, ORDER_WHOLESALE_TIER_CODE, type TierRule } from '@/lib/order-rules'
import type { OrderWholesale } from '@/lib/promotions'

// A customer's pricing, decided ONE way everywhere it's shown or charged:
// the order charge (app/api/orders), the cart preview (app/api/cart/reprice)
// and priced line cards / price lists (lib/price-scope.ts).
//
// Rule: an assigned price tier that is active wins; otherwise the customer's
// flat discount_percent; otherwise nothing. Never stacked. The discount is
// then applied with tierUnitPriceCents (lib/order-rules.ts): from the case
// price when the tier has a case_multiplier, else the percent off retail.
//
// Before 2026-10-16 the cart preview only looked at the tier, so a customer
// with a flat discount saw full price in the cart and was charged less on
// the order. No customer had a flat discount then, so it never bit.

export interface CustomerPricingRow {
  discount_percent: number | string | null
  price_tier_code: string | null
}

export interface TierRow {
  code: string
  label?: string | null
  discount_percent: number | string
  /** Migration 0084: prices from products.case_price_cents when set. */
  case_multiplier?: number | string | null
  active: boolean
}

export interface CustomerPricing {
  discountPct: number
  /** The tier's case_multiplier (lib/order-rules.ts tierUnitPriceCents); null for a flat discount. */
  caseMultiplier: number | null
  /** The tier that priced it, or null when the flat discount (or nothing) applied. */
  tierCode: string | null
  tierLabel: string | null
}

/**
 * Pieces per case for case-break pricing (lib/order-rules.ts
 * caseBreakLineCents), or null while it's off. Off unless the server has
 * CASE_BREAK_PRICING=1, so it can be tried on a dev server first. The size
 * comes from the product's own name, like the cart's case unit.
 */
export function caseBreakSize(productName: string | null | undefined): number | null {
  if (process.env.CASE_BREAK_PRICING !== '1') return null
  return unitSizes(productName).case
}

/**
 * "Case of 12: $6.00/pc" for a printed price (line card, price list): the
 * case size and case price when this pricing gets the case break and a full
 * case is cheaper than `pieceCents`; else null. Same rule as the cart.
 */
export function caseOffer(
  product: { name: string; case_price_cents?: number | null },
  rule: TierRule,
  pieceCents: number,
): { size: number; caseCents: number } | null {
  const size = caseBreakEligible(rule) ? caseBreakSize(product.name) : null
  const caseCents = Number(product.case_price_cents)
  return size && caseCents > 0 && caseCents < pieceCents ? { size, caseCents } : null
}

/**
 * Wholesale on big orders (lib/order-rules.ts applyOrderWholesale): the
 * threshold and the Wholesale tier's rule, or null while it's off (unless the
 * server has ORDER_WHOLESALE_PRICING=1) or the tier is inactive.
 */
export async function loadOrderWholesale(db: ReturnType<typeof getAdminClient>): Promise<OrderWholesale | null> {
  if (process.env.ORDER_WHOLESALE_PRICING !== '1') return null
  const { data } = await db
    .from('price_tiers')
    .select('code, discount_percent, case_multiplier, active')
    .eq('code', ORDER_WHOLESALE_TIER_CODE)
    .maybeSingle()
  if (!data?.active) return null
  return { minCents: ORDER_WHOLESALE_MIN_CENTS, rule: { discountPct: Number(data.discount_percent), caseMultiplier: caseMultiplierOf(data) } }
}

const NONE: CustomerPricing = { discountPct: 0, caseMultiplier: null, tierCode: null, tierLabel: null }

/** price_tiers.case_multiplier as a number, or null when unset. */
export function caseMultiplierOf(tier: { case_multiplier?: number | string | null } | null | undefined): number | null {
  const m = Number(tier?.case_multiplier)
  return m > 0 ? m : null
}

/** Pure decision, given the customer's row and their assigned tier's row (if any). */
export function pickCustomerPricing(customer: CustomerPricingRow | null, tier: TierRow | null): CustomerPricing {
  if (!customer) return NONE
  if (customer.price_tier_code && tier && tier.active && tier.code === customer.price_tier_code) {
    return { discountPct: Number(tier.discount_percent), caseMultiplier: caseMultiplierOf(tier), tierCode: tier.code, tierLabel: tier.label ?? null }
  }
  const flat = Number(customer.discount_percent ?? 0)
  return { discountPct: Number.isFinite(flat) ? flat : 0, caseMultiplier: null, tierCode: null, tierLabel: null }
}

/** Looks up a customer by email (case-insensitive) and decides their pricing. */
export async function resolveCustomerPricing(
  db: ReturnType<typeof getAdminClient>,
  email: string,
): Promise<CustomerPricing> {
  const { data: customer } = await db
    .from('customers')
    .select('discount_percent, price_tier_code')
    .eq('email', email.trim().toLowerCase())
    .maybeSingle()
  if (!customer) return NONE

  let tier: TierRow | null = null
  if (customer.price_tier_code) {
    const { data } = await db
      .from('price_tiers')
      .select('code, label, discount_percent, case_multiplier, active')
      .eq('code', customer.price_tier_code)
      .maybeSingle()
    tier = (data as TierRow | null) ?? null
  }
  return pickCustomerPricing(customer as CustomerPricingRow, tier)
}
