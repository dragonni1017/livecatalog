'use client'

import { useState } from 'react'
import { useCart } from '@/lib/cart-context'
import { useTierRule } from '@/lib/use-tier-discount'
import { useIsRep } from '@/lib/use-is-rep'
import { useGatedPrice } from '@/lib/use-gated-prices'
import { tierUnitPriceCents } from '@/lib/order-rules'
import type { CartItem } from '@/lib/types'
import type { PriceTier } from '@/lib/rep-tier-shared'

// Sanity cap on a typed quantity, now that stock no longer caps it.
const MAX_QTY = 9999

interface AddToCartButtonProps {
  // caseCents: products.case_price_cents (migration 0084), for case-priced tiers.
  product: Omit<CartItem, 'qty'> & { stockQty: number; caseCents?: number | null }
  // 'card' is the compact control used inside the ProductCard link; 'detail'
  // is the full-width version on the product page.
  variant?: 'card' | 'detail'
  // Units in one case, parsed from the product name's pack spec (e.g.
  // "cs.144"). When set and stock covers at least one full case, shows a
  // "+1 case" quick-add shortcut next to the stepper.
  unitsPerCase?: number
  // Active price tiers, when known — if a rep has one selected (via the
  // header TierSwitcher), the tier discount is applied to product.priceCents
  // before it's added to the cart, same as what's shown on the page. Omit
  // entirely on pages with no tier concept — behaves exactly as before.
  tiers?: PriceTier[]
  // "Show prices only to approved customers" is on (migration 0093): the page
  // passed no price, so take it from the visitor's own /api/prices answer (or
  // add at $0 for someone who may not see prices; the cart re-prices and the
  // order is always priced on the server).
  gated?: boolean
}

export default function AddToCartButton({ product, variant = 'card', unitsPerCase, tiers, gated = false }: AddToCartButtonProps) {
  const { addItem } = useCart()
  const { isRep } = useIsRep()
  const tierRule = useTierRule(tiers ?? [])
  const { info: gatedInfo } = useGatedPrice(gated ? product.productId : null)
  const basePriceCents = gated ? (gatedInfo?.price_cents ?? 0) : product.priceCents
  const baseCaseCents = gated ? (gatedInfo?.case_price_cents ?? null) : product.caseCents
  const effectivePriceCents = tierUnitPriceCents(basePriceCents, baseCaseCents, tierRule)
  const [qty, setQty] = useState(1)
  const [justAdded, setJustAdded] = useState(false)
  // Sold out or not, it can go on a quote: anything over stock is a backorder
  // (lib/order-submission.ts backorderQty), flagged in the cart and to the
  // rep, who confirms timing. Not capped at stock any more.
  const outOfStock = product.stockQty <= 0
  const max = MAX_QTY
  const overStock = qty > Math.max(0, product.stockQty)
  const canAddCase = !!unitsPerCase && unitsPerCase > 1

  // Rep-only: override this line's unit price for just this order (see
  // lib/order-submission.ts -- the server only honors this for a verified
  // rep session, same trust boundary as the tier discount above; never
  // trusted from a non-rep client). Blank = use the computed tier price.
  const [showCustomPrice, setShowCustomPrice] = useState(false)
  const [customPrice, setCustomPrice] = useState('')
  const customPriceCents = (() => {
    if (!customPrice.trim()) return null
    const cents = Math.round(parseFloat(customPrice) * 100)
    return Number.isFinite(cents) && cents > 0 ? cents : null
  })()
  // Typed something, but not a price above $0 (the server would ignore it too).
  const customPriceInvalid = customPrice.trim() !== '' && customPriceCents === null
  const finalPriceCents = isRep && customPriceCents !== null ? customPriceCents : effectivePriceCents

  function resetCustomPrice() {
    setShowCustomPrice(false)
    setCustomPrice('')
  }

  // ProductCard wraps the whole card in a <Link>; keep clicks on these controls
  // from navigating to the product page.
  function stop(e: React.SyntheticEvent) {
    e.preventDefault()
    e.stopPropagation()
  }

  function clamp(n: number) {
    if (!Number.isFinite(n)) return 1
    return Math.min(max, Math.max(1, Math.floor(n)))
  }

  function handleAdd(e: React.MouseEvent) {
    stop(e)
    addItem(
      {
        productId: product.productId,
        sku: product.sku,
        name: product.name,
        priceCents: finalPriceCents,
        imageUrl: product.imageUrl,
        isCustomPrice: isRep && customPriceCents !== null,
      },
      qty,
    )
    setJustAdded(true)
    resetCustomPrice()
    window.setTimeout(() => setJustAdded(false), 1500)
  }

  function handleAddCase(e: React.MouseEvent) {
    stop(e)
    if (!canAddCase || !unitsPerCase) return
    addItem(
      {
        productId: product.productId,
        sku: product.sku,
        name: product.name,
        priceCents: finalPriceCents,
        imageUrl: product.imageUrl,
        isCustomPrice: isRep && customPriceCents !== null,
      },
      unitsPerCase,
    )
    setJustAdded(true)
    resetCustomPrice()
    window.setTimeout(() => setJustAdded(false), 1500)
  }

  const detail = variant === 'detail'

  // Shared − [n] + stepper.
  const stepper = (
    <div
      role="presentation"
      className="flex items-center rounded-md border border-gray-300"
      onClick={stop}
    >
      <button
        type="button"
        aria-label="Decrease quantity"
        onClick={(e) => {
          stop(e)
          setQty((q) => clamp(q - 1))
        }}
        className={
          'flex items-center justify-center text-gray-600 hover:bg-gray-50 disabled:opacity-40 ' +
          (detail ? 'h-11 w-11 text-lg' : 'h-9 w-8 text-sm sm:h-7 sm:w-6')
        }
        disabled={qty <= 1}
      >
        −
      </button>
      <input
        type="number"
        min={1}
        max={max}
        value={qty}
        aria-label={`Quantity of ${product.name}`}
        onClick={stop}
        onChange={(e) => {
          stop(e)
          setQty(clamp(parseInt(e.target.value, 10)))
        }}
        className={
          'border-x border-gray-300 text-center text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-500 ' +
          (detail ? 'h-11 w-14 text-sm' : 'h-9 w-9 text-xs sm:h-7')
        }
      />
      <button
        type="button"
        aria-label="Increase quantity"
        onClick={(e) => {
          stop(e)
          setQty((q) => clamp(q + 1))
        }}
        className={
          'flex items-center justify-center text-gray-600 hover:bg-gray-50 disabled:opacity-40 ' +
          (detail ? 'h-11 w-11 text-lg' : 'h-9 w-8 text-sm sm:h-7 sm:w-6')
        }
        disabled={qty >= max}
      >
        +
      </button>
    </div>
  )

  return (
    <div>
      <div className={detail ? 'flex flex-wrap items-center gap-3' : 'flex flex-wrap items-center gap-1.5'}>
        {stepper}
        <button
          type="button"
          onClick={handleAdd}
          aria-label={`${justAdded ? (detail ? 'Added to cart' : 'Added') : outOfStock ? 'Backorder' : detail ? 'Add to Cart' : 'Add'}: ${qty} × ${product.name}`}
          className={
            'rounded-md font-semibold text-white transition-colors ' +
            (outOfStock ? 'bg-amber-700 hover:bg-amber-800 ' : 'bg-red-600 hover:bg-red-700 ') +
            (detail ? 'h-11 flex-1 px-4 text-sm' : 'px-3 py-2 text-xs sm:py-1.5')
          }
        >
          {justAdded
            ? (detail ? 'Added to cart ✓' : 'Added ✓')
            : outOfStock
              ? 'Backorder'
              : detail ? 'Add to Cart' : 'Add'}
        </button>
        {canAddCase && (
          <button
            type="button"
            onClick={handleAddCase}
            aria-label={`Add 1 case (${unitsPerCase} units) of ${product.name} to cart`}
            className={
              'rounded-md border border-red-600 font-semibold text-red-600 transition-colors hover:bg-red-50 ' +
              (detail ? 'h-11 px-4 text-sm' : 'px-2 py-2 text-xs sm:py-1.5')
            }
          >
            + 1 case ({unitsPerCase})
          </button>
        )}
      </div>
      {overStock && (
        <p className={(detail ? 'mt-2 text-sm' : 'mt-1 text-xs') + ' text-amber-700'}>
          {outOfStock ? 'Sold out: added as a backorder. We’ll confirm timing.' : 'More than we have in stock: the rest is backordered.'}
        </p>
      )}

      {/* Rep-only: set a one-off price for this line, this order only --
          never changes the product's real price or the selected tier. */}
      {isRep && (
        <div role="presentation" className={detail ? 'mt-2' : 'mt-1'} onClick={stop}>
          {showCustomPrice ? (
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-gray-500">Custom price $</span>
              <input
                type="number"
                min={0.01}
                step={0.01}
                autoFocus
                value={customPrice}
                onChange={(e) => setCustomPrice(e.target.value)}
                onClick={stop}
                placeholder={(effectivePriceCents / 100).toFixed(2)}
                className="w-20 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs text-gray-900 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
              <button
                type="button"
                onClick={(e) => { stop(e); resetCustomPrice() }}
                className="text-xs text-gray-500 hover:text-gray-600"
                aria-label="Cancel custom price"
              >
                ✕
              </button>
              {customPriceInvalid && <span className="text-xs text-red-600">Must be more than $0</span>}
            </div>
          ) : (
            <button
              type="button"
              onClick={(e) => { stop(e); setShowCustomPrice(true) }}
              className="text-xs text-amber-700 hover:text-amber-900 underline"
            >
              Custom price for this order
            </button>
          )}
        </div>
      )}
    </div>
  )
}
