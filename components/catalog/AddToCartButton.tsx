'use client'

import { useId, useState } from 'react'
import { useCart } from '@/lib/cart-context'
import { useTierRule } from '@/lib/use-tier-discount'
import { useIsRep } from '@/lib/use-is-rep'
import { useStaffStock } from './StaffStock'
import { useGatedPrice } from '@/lib/use-gated-prices'
import { tierUnitPriceCents } from '@/lib/order-rules'
import type { CartItem } from '@/lib/types'
import type { PriceTier } from '@/lib/rep-tier-shared'
import { defaultUnit, formatQty, piecesPer, PIECE_ONLY, unitsOffered, type OrderUnit, type UnitSizes } from '@/lib/order-units'

const UNIT_LABEL: Record<OrderUnit, { short: string; long: (n: number) => string }> = {
  pc: { short: 'Pc', long: () => 'Piece' },
  pack: { short: 'Pack', long: (n) => `Pack of ${n}` },
  case: { short: 'Case', long: (n) => `Case of ${n}` },
}

// Sanity cap on a typed quantity, now that stock no longer caps it.
const MAX_QTY = 9999

interface AddToCartButtonProps {
  // caseCents: products.case_price_cents (migration 0084), for case-priced tiers.
  /** stockQty undefined = stock hidden from customers (lib/stock-visibility.ts): no sold-out / backorder messages. */
  product: Omit<CartItem, 'qty'> & { stockQty?: number; caseCents?: number | null }
  // 'card' is the compact control used inside the ProductCard link; 'detail'
  // is the full-width version on the product page.
  variant?: 'card' | 'detail'
  // Pieces per pack / case from the product's full name (lib/order-units.ts
  // unitSizes). The buyer can count in any unit offered; the cart and the
  // order always get pieces. Omit for piece-only.
  unitSizes?: UnitSizes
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

export default function AddToCartButton({ product, variant = 'card', unitSizes: sizes = PIECE_ONLY, tiers, gated = false }: AddToCartButtonProps) {
  const { addItem } = useCart()
  const { isRep } = useIsRep()
  const tierRule = useTierRule(tiers ?? [])
  const { info: gatedInfo } = useGatedPrice(gated ? product.productId : null)
  const basePriceCents = gated ? (gatedInfo?.price_cents ?? 0) : product.priceCents
  const baseCaseCents = gated ? (gatedInfo?.case_price_cents ?? null) : product.caseCents
  const effectivePriceCents = tierUnitPriceCents(basePriceCents, baseCaseCents, tierRule)
  // qty counts the chosen unit; pieces is what goes in the cart.
  const units = unitsOffered(sizes)
  const [unit, setUnit] = useState<OrderUnit>(defaultUnit(sizes))
  const [qty, setQty] = useState(1)
  const perUnit = piecesPer(unit, sizes)
  const pieces = qty * perUnit
  const groupName = useId()
  const [justAdded, setJustAdded] = useState(false)
  // Sold out or not, it can go on a quote: anything over stock is a backorder
  // (lib/order-submission.ts backorderQty), flagged in the cart and to the
  // rep, who confirms timing. Not capped at stock any more.
  // A rep or admin still gets their stock while it's hidden from customers.
  const staffQty = useStaffStock(product.productId)
  const stockQty = product.stockQty ?? staffQty
  const outOfStock = stockQty !== undefined && stockQty <= 0
  const max = Math.max(1, Math.floor(MAX_QTY / perUnit))
  const overStock = stockQty !== undefined && pieces > Math.max(0, stockQty)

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
        unit,
        unitSize: perUnit,
      },
      pieces,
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
        aria-label={`Quantity of ${product.name}, in ${unit === 'pc' ? 'pieces' : unit === 'pack' ? 'packs' : 'cases'}`}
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

  // Piece / Pack / Case, as radio buttons styled as a segmented control.
  const unitPicker = units.length > 1 && (
    <fieldset className={detail ? 'mb-3' : 'mb-1.5'}>
      <legend className={(detail ? 'mb-1 text-sm' : 'mb-0.5 text-xs') + ' font-medium text-gray-700'}>Order by</legend>
      <div className="inline-flex overflow-hidden rounded-md border border-gray-300">
        {units.map((u) => (
          <label
            key={u}
            className={
              'cursor-pointer border-r border-gray-300 last:border-r-0 text-gray-700 hover:bg-gray-50 ' +
              'has-[:checked]:bg-gray-900 has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-red-500 ' +
              (detail ? 'px-3 py-2 text-sm' : 'px-2 py-1.5 text-xs sm:py-1')
            }
          >
            <input
              type="radio"
              name={groupName}
              value={u}
              checked={unit === u}
              onChange={() => { setUnit(u); setQty(1) }}
              className="sr-only"
            />
            {detail ? UNIT_LABEL[u].long(piecesPer(u, sizes)) : UNIT_LABEL[u].short}
          </label>
        ))}
      </div>
    </fieldset>
  )

  return (
    <div>
      {unitPicker}
      <div className={detail ? 'flex flex-wrap items-center gap-3' : 'flex flex-wrap items-center gap-1.5'}>
        {stepper}
        <button
          type="button"
          onClick={handleAdd}
          aria-label={`${justAdded ? (detail ? 'Added to cart' : 'Added') : outOfStock ? 'Backorder' : detail ? 'Add to Cart' : 'Add'}: ${unit === 'pc' ? qty : formatQty(pieces, unit, perUnit)} × ${product.name}`}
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
      </div>
      {unit !== 'pc' && (
        <p className={(detail ? 'mt-1.5 text-sm' : 'mt-1 text-xs') + ' text-gray-600'} aria-live="polite">
          = {pieces.toLocaleString()} pcs
        </p>
      )}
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
                aria-label={`Custom price for ${product.name}, in dollars`}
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
