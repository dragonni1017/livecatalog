'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useGatedPrice } from '@/lib/use-gated-prices'
import type { PriceTier } from '@/lib/rep-tier-shared'
import ProductCardPrice from './ProductCardPrice'
import ProductDetailPrice from './ProductDetailPrice'

// Where a price goes while "Show prices only to approved customers" is on
// (migration 0093): the price for a priced visitor (fetched for their session,
// never in the cached page), else what to do to see one.

export function PriceUnavailable({ audience, size = 'card', linkless = false }: { audience: 'guest' | 'no-tier'; size?: 'card' | 'detail'; linkless?: boolean }) {
  const pathname = usePathname()
  const cls = size === 'detail' ? 'text-base' : 'text-xs'
  // Inside something that is already a link (a favorites card): no nested <a>.
  if (audience === 'guest' && linkless) return <span className={`${cls} font-semibold text-red-700`}>Sign in for pricing</span>
  if (audience === 'guest') {
    return (
      <Link href={`/login?from=${encodeURIComponent(pathname || '/')}`} className={`${cls} relative z-10 font-semibold text-red-700 underline hover:text-red-800`}>
        Sign in for pricing
      </Link>
    )
  }
  return <span className={`${cls} text-gray-600`}>Pricing available once your account is approved — contact us</span>
}

export default function GatedPrice({
  productId,
  tiers,
  variant = 'card',
  linkless = false,
  caseBreakSize,
}: {
  productId: string
  tiers: PriceTier[]
  variant?: 'card' | 'detail'
  linkless?: boolean
  /** Pieces per case when case-break pricing is on (lib/customer-pricing.ts caseBreakSize). */
  caseBreakSize?: number | null
}) {
  const { audience, info } = useGatedPrice(productId)
  if (audience === null) {
    return (
      <span className={`inline-block animate-pulse rounded bg-gray-100 ${variant === 'detail' ? 'h-9 w-32' : 'h-5 w-16'}`} role="status">
        <span className="sr-only">Loading price</span>
      </span>
    )
  }
  if (audience !== 'priced') return <PriceUnavailable audience={audience} size={variant} linkless={linkless} />
  if (!info) return null
  return variant === 'detail' ? (
    <ProductDetailPrice priceCents={info.price_cents} caseCents={info.case_price_cents} volumeTiers={info.volume_tiers} tiers={tiers} caseBreakSize={caseBreakSize} />
  ) : (
    <ProductCardPrice priceCents={info.price_cents} caseCents={info.case_price_cents} tiers={tiers} caseBreakSize={caseBreakSize} />
  )
}
