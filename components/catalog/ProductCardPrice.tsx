'use client'

import { useTierRule } from '@/lib/use-tier-discount'
import { tierApplies, tierUnitPriceCents } from '@/lib/order-rules'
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
}: {
  priceCents: number
  /** products.case_price_cents (migration 0084). */
  caseCents?: number | null
  tiers: PriceTier[]
}) {
  const rule = useTierRule(tiers)
  const effectiveCents = tierUnitPriceCents(priceCents, caseCents, rule)

  return (
    <span className="text-base font-bold text-gray-900">
      {formatPrice(effectiveCents)}
      {tierApplies(rule, caseCents) && effectiveCents < priceCents && (
        <span className="ml-1.5 text-xs font-normal text-gray-500 line-through">{formatPrice(priceCents)}</span>
      )}
    </span>
  )
}
