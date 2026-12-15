'use client'

import { useTierRule } from '@/lib/use-tier-discount'
import { caseBreakEligible, tierApplies, tierUnitPriceCents } from '@/lib/order-rules'
import type { PriceTier } from '@/lib/rep-tier-shared'

function formatPrice(cents: number) {
  return `$${(cents / 100).toFixed(2)}`
}

// Client component so it can read the rep-selected tier (client-side cookie,
// set by TierSwitcher) without the parent ProductCard — rendered on every
// catalog page — needing a server-side cookie read that would force those
// pages out of ISR/static rendering. See lib/rep-tier.ts.
export default function ProductCardPrice({
  priceCents,
  caseCents,
  tiers,
  caseBreakSize,
}: {
  priceCents: number
  /** products.case_price_cents (migration 0084). */
  caseCents?: number | null
  tiers: PriceTier[]
  /** Pieces per case when case-break pricing is on (lib/customer-pricing.ts caseBreakSize). */
  caseBreakSize?: number | null
}) {
  const rule = useTierRule(tiers)
  const effectiveCents = tierUnitPriceCents(priceCents, caseCents, rule)
  // "Case of 12: $6.00/pc" for a buyer who gets the case price on full cases
  // and for whom it's cheaper, like the product page and the cart.
  const showCase = !!caseBreakSize && !!caseCents && caseBreakEligible(rule) && caseCents < effectiveCents

  return (
    <>
      <span className="text-base font-bold text-gray-900">
        {formatPrice(effectiveCents)}
        {tierApplies(rule, caseCents) && effectiveCents < priceCents && (
          <span className="ml-1.5 text-xs font-normal text-gray-500 line-through">{formatPrice(priceCents)}</span>
        )}
      </span>
      {showCase && (
        <span className="block text-xs font-medium text-emerald-700">
          Case of {caseBreakSize}: {formatPrice(caseCents!)}/pc
        </span>
      )}
    </>
  )
}
