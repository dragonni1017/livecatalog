'use client'

import { useTierRule } from '@/lib/use-tier-discount'
import { caseBreakEligible, tierApplies, tierUnitPriceCents, type VolumeTier } from '@/lib/order-rules'
import type { PriceTier } from '@/lib/rep-tier-shared'

function formatPrice(cents: number) {
  return `$${(cents / 100).toFixed(2)}`
}

interface Props {
  priceCents: number
  /** products.case_price_cents (migration 0084). */
  caseCents?: number | null
  volumeTiers: VolumeTier[] | null
  tiers: PriceTier[]
  /** Pieces per case when case-break pricing is on (lib/customer-pricing.ts caseBreakSize). */
  caseBreakSize?: number | null
}

/** "Buy a full case of 36: $0.83/pc ($29.88 a case)" when a full case is cheaper. */
function CaseBreakLine({ caseSize, caseCents, pieceCents }: { caseSize?: number | null; caseCents?: number | null; pieceCents: number }) {
  if (!caseSize || !caseCents || caseCents >= pieceCents) return null
  return (
    <p className="mt-1 text-sm font-medium text-emerald-700">
      Buy a full case of {caseSize}: {formatPrice(caseCents)}/pc ({formatPrice(caseCents * caseSize)} a case)
    </p>
  )
}

// Client component for the same reason as ProductCardPrice — reads the
// rep-selected tier client-side so the (ISR-cached) product detail page
// doesn't need a server-side cookie read. See lib/rep-tier.ts.
export default function ProductDetailPrice({ priceCents, caseCents, volumeTiers, tiers, caseBreakSize }: Props) {
  const rule = useTierRule(tiers)
  const active = tierApplies(rule, caseCents)
  // Same function as the order and the cart (each volume break priced like a unit price).
  const price = (cents: number) => tierUnitPriceCents(cents, caseCents, rule)
  const effectiveBaseCents = price(priceCents)
  const caseLine = (
    <CaseBreakLine caseSize={caseBreakEligible(rule) ? caseBreakSize : null} caseCents={caseCents} pieceCents={effectiveBaseCents} />
  )

  if (volumeTiers && volumeTiers.length > 0) {
    return (
      <div>
        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-gray-500">Volume pricing</p>
        <table className="w-full text-sm">
          <tbody>
            <tr className="border-b border-gray-100">
              <td className="py-1.5 text-gray-500">1+ units</td>
              <td className="py-1.5 text-right font-semibold text-gray-900">
                {formatPrice(effectiveBaseCents)}
                {active && effectiveBaseCents < priceCents && (
                  <span className="ml-1.5 text-xs font-normal text-gray-500 line-through">{formatPrice(priceCents)}</span>
                )}
              </td>
            </tr>
            {[...volumeTiers]
              .sort((a, b) => a.min_qty - b.min_qty)
              .map((vt) => {
                const effective = price(vt.price_cents)
                return (
                  <tr key={vt.min_qty} className="border-b border-gray-100 bg-green-50">
                    <td className="py-1.5 font-medium text-green-800">{vt.min_qty}+ units</td>
                    <td className="py-1.5 text-right font-bold text-green-800">
                      {formatPrice(effective)}
                      {active && effective < vt.price_cents && (
                        <span className="ml-1.5 text-xs font-normal text-green-600 line-through">{formatPrice(vt.price_cents)}</span>
                      )}
                    </td>
                  </tr>
                )
              })}
          </tbody>
        </table>
        {caseLine}
      </div>
    )
  }

  return (
    <div>
      <p className="text-3xl font-bold text-gray-900">
        {formatPrice(effectiveBaseCents)}
        {active && effectiveBaseCents < priceCents && (
          <span className="ml-2 text-base font-normal text-gray-500 line-through">{formatPrice(priceCents)}</span>
        )}
      </p>
      {caseLine}
    </div>
  )
}
