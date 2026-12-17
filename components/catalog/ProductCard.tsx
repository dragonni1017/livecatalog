import Link from 'next/link'
import { Product } from '@/lib/types'
import { resolveCdnImage } from '@/lib/image'
import { extractPackSpec, stripCsSuffix } from '@/lib/pack'
import { unitSizes } from '@/lib/order-units'
import { getDisplaySettings } from '@/lib/display-settings'
import { getActivePriceTiers } from '@/lib/rep-tier'
import { hiddenReason } from '@/lib/admin-catalog-view'
import { caseBreakSize } from '@/lib/customer-pricing'
import StockBadge from './StockBadge'
import { StaffStockBadge } from './StaffStock'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'
import AddToCartButton from './AddToCartButton'
import FavoriteButton from './FavoriteButton'
import { CompareCheckbox } from './CompareButton'
import ProductCardPrice from './ProductCardPrice'
import GatedPrice from './GatedPrice'

interface ProductCardProps {
  product: Product
  /** On screen at load (the first row or two of a grid): fetch the photo at once, not lazily. */
  priority?: boolean
}

export default async function ProductCard({ product, priority = false }: ProductCardProps) {
  const packSpec = extractPackSpec(product.name)
  // Piece / pack / case sizes from the FULL name (displayName drops "cs.N").
  const sizes = unitSizes(product.name)
  const displayName = stripCsSuffix(product.name)
  const hidden = hiddenReason(product)
  const settings = await getDisplaySettings()
  const stockHidden = stockHiddenFromCustomers(settings)
  // Plain DB read (no cookies()/headers()) — safe under ISR. Which tier (if
  // any) applies is resolved client-side; see ProductCardPrice/AddToCartButton.
  const tiers = await getActivePriceTiers()
  // "Show prices only to approved customers" (migration 0093): no price goes
  // into this cached card at all; GatedPrice fetches it for a priced visitor.
  const gated = settings.prices_require_tier
  // "Case of 12: $6.00/pc" under the price, for buyers who get the case
  // price (null while CASE_BREAK_PRICING is off on the server).
  const caseSize = caseBreakSize(product.name)
  const favoriteItem = {
    id: product.id,
    sku: product.sku,
    name: displayName,
    price_cents: gated ? 0 : product.price_cents,
    image_url: product.image_url,
    category: product.category?.name ?? '',
  }
  return (
    <div className="relative group flex flex-col rounded-lg border border-gray-200 bg-white overflow-hidden hover:shadow-md transition-shadow duration-200 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-red-500">
      {/* Only an admin's "show all products" view ever lists these. */}
      {hidden && (
        <span className="absolute left-2 top-2 z-10 rounded bg-gray-800/85 px-1.5 py-0.5 text-[11px] font-semibold text-white">
          {hidden}
          {product.price_cents <= 0 ? ' · $0' : ''}
        </span>
      )}
      <FavoriteButton item={favoriteItem} />
      <div className="flex flex-col flex-1">
      {/* Image area */}
      {/* overflow-hidden keeps it square: otherwise a tall photo's natural
          height stretches the box past its aspect ratio. */}
      <div className="aspect-square w-full overflow-hidden bg-gray-100 flex items-center justify-center">
        {product.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={resolveCdnImage(product.image_url, 400) ?? undefined}
            alt={product.name}
            className="h-full w-full object-contain p-2"
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : undefined}
          />
        ) : (
          <div className="flex flex-col items-center gap-1 text-gray-500">
            <svg
              className="h-10 w-10"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1}
                d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3 9.75h.008v.008H3V9.75zm.375 0a.375.375 0 11-.75 0 .375.375 0 01.75 0z"
              />
            </svg>
            <span className="text-xs">No Image</span>
          </div>
        )}
      </div>

      {/* Card body */}
      <div className="flex flex-1 flex-col gap-2 p-3 sm:p-4">
        {product.category && settings.show_category_listing && (
          <span className="text-xs font-medium uppercase tracking-wide text-red-600">
            {product.category.name}
          </span>
        )}
        <h3 className="text-sm font-semibold text-gray-900 leading-snug group-hover:text-red-600 transition-colors">
          {/* Stretched over the whole card (after:inset-0), so clicking anywhere opens the product. */}
          <Link href={`/product/${product.id}`} className="focus:outline-none after:absolute after:inset-0 after:content-['']">
            {displayName}
          </Link>
        </h3>
        {settings.show_sku_barcode_listing && (
          <>
            <p className="text-xs text-gray-500 font-mono">{product.sku}</p>
            {product.barcode && (
              <p className="hidden sm:block text-xs text-gray-500 font-mono">{product.barcode}</p>
            )}
          </>
        )}
        {packSpec && settings.show_pack_info_listing && (
          <p className="text-xs font-medium text-gray-600">{stripCsSuffix(packSpec)}</p>
        )}
        <div className="mt-auto flex items-center justify-between pt-2">
          <div>
            {settings.show_price_listing && (
              gated ? (
                <GatedPrice productId={product.id} tiers={tiers} caseBreakSize={caseSize} />
              ) : (
                <ProductCardPrice priceCents={product.price_cents} caseCents={product.case_price_cents} tiers={tiers} caseBreakSize={caseSize} />
              )
            )}
          </div>
          {settings.show_stock_listing ? <StockBadge qty={product.stock_qty} /> : stockHidden && <StaffStockBadge productId={product.id} />}
        </div>
        <div className="relative z-10 pt-1">
          <AddToCartButton
            product={{
              productId: product.id,
              sku: product.sku,
              name: displayName,
              priceCents: gated ? 0 : product.price_cents,
              caseCents: gated ? null : product.case_price_cents,
              imageUrl: product.image_url,
              // Not sent to the browser while stock is hidden from customers.
              stockQty: stockHidden ? undefined : product.stock_qty,
            }}
            unitSizes={sizes}
            tiers={tiers}
            gated={gated}
          />
        </div>
        {/* Side-by-side comparison (/compare); above the card's stretched link. */}
        <div className="relative z-10">
          <CompareCheckbox productId={product.id} name={displayName} />
        </div>
      </div>
      </div>
    </div>
  )
}
