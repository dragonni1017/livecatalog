import { cache } from 'react'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import { getAdminClient } from '@/lib/supabase'
import { Product } from '@/lib/types'
import { resolveCdnImage } from '@/lib/image'
import { extractPackSpec, extractUnitsPerCase, stripCsSuffix } from '@/lib/pack'
import { defaultUnit, piecesPer, unitSizes } from '@/lib/order-units'
import SaveToGuideButton from '@/components/catalog/SaveToGuideButton'
import { meaningfulDescription } from '@/lib/product-description'
import { rankAlternatives, rankRelated } from '@/lib/related-products'
import InStockAlternatives from '@/components/catalog/InStockAlternatives'
import RecentlyViewed, { RememberViewed } from '@/components/catalog/RecentlyViewed'
import { DEPARTMENTS, departmentOf, departmentSlug } from '@/lib/category-groups'
import { getDisplaySettings } from '@/lib/display-settings'
import { getActivePriceTiers } from '@/lib/rep-tier'
import StockBadge from '@/components/catalog/StockBadge'
import { shownQty } from '@/lib/stock-display'
import { StaffStockBadge } from '@/components/catalog/StaffStock'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'
import Barcode from '@/components/catalog/Barcode'
import AddToCartButton from '@/components/catalog/AddToCartButton'
import FavoriteButton from '@/components/catalog/FavoriteButton'
import CompareButton from '@/components/catalog/CompareButton'
import { pairedIds } from '@/lib/sales-stats'
import ProductCard from '@/components/catalog/ProductCard'
import ProductDetailPrice from '@/components/catalog/ProductDetailPrice'
import { caseBreakSize } from '@/lib/customer-pricing'
import GatedPrice from '@/components/catalog/GatedPrice'
import TrackView from '@/components/catalog/TrackView'
import BackInStockForm from '@/components/catalog/BackInStockForm'
import ImageGallery from '@/components/catalog/ImageGallery'
import { jsonLdScript, productJsonLd } from '@/lib/product-jsonld'
import { hiddenReason, showAllProducts } from '@/lib/admin-catalog-view'

// Cache the rendered page for 10 minutes (ISR). Product pages don't depend on
// per-request state, so this serves them from cache and only re-queries Supabase
// every 10 min — faster pages, lower DB load. Stock can be up to 10 min stale,
// which is fine for a quote-request catalog.
export const revalidate = 600

// Without generateStaticParams a route with a [param] is rendered on every
// request and `revalidate` is silently ignored (it was, until 2026-12-16).
// An empty list = build no product at deploy (builds stay short), render each
// on its first visit, then serve it from cache for 10 minutes. Admin edits
// clear a product's page at once (lib/product-page-cache.ts); an admin's
// "show all products" view (draft mode) always bypasses the cache.
export async function generateStaticParams() {
  return []
}

function formatPrice(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

// React.cache dedupes the lookup so generateMetadata and the page share one query.
const getProduct = cache(async (id: string, showAll: boolean) => {
  let query = getAdminClient()
    .from('products')
    .select('*, category:categories!products_category_id_fkey(*)')
    .eq('id', id)
  // An admin's "show all products" view opens hidden ones too.
  if (!showAll) query = query.eq('manually_hidden', false)
  const { data } = await query.single()
  return (data as Product) ?? null
})

interface ProductPageProps {
  params: Promise<{ id: string }>
}

export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  const { id } = await params
  const product = await getProduct(id, await showAllProducts())
  if (!product) return { title: 'Product not found' }

  // No price in the description while prices are for approved customers only (0093).
  const gated = (await getDisplaySettings()).prices_require_tier
  const price = gated ? null : formatPrice(product.price_cents)
  const displayName = stripCsSuffix(product.name)
  const description = (stripCsSuffix(meaningfulDescription(product.description, product.name)) || `${displayName}${price ? ` — ${price}` : ''}. Available from L & Y USA. Request a quote.`).slice(0, 200)
  const img = resolveCdnImage(product.image_url, 1200)

  return {
    title: displayName,
    description,
    openGraph: {
      title: displayName,
      description,
      type: 'website',
      images: img ? [{ url: img, alt: displayName }] : undefined,
    },
  }
}

export default async function ProductPage({ params }: ProductPageProps) {
  const { id } = await params
  const product = await getProduct(id, await showAllProducts())

  if (!product) notFound()

  const settings = await getDisplaySettings()
  const unitsPerCase = extractUnitsPerCase(product.name)
  const displayName = stripCsSuffix(product.name)
  // Plain DB read (no cookies()/headers()) — safe under this page's 10-min
  // ISR cache. Which tier (if any) applies is resolved client-side; see
  // ProductDetailPrice/AddToCartButton.
  const tiers = await getActivePriceTiers()
  // "Show prices only to approved customers" (migration 0093): this cached
  // page carries no price; GatedPrice fetches it for a priced visitor.
  const gated = settings.prices_require_tier
  // Stock hidden from customers (lib/stock-visibility.ts): no badge, count,
  // sold-out form or "Try these"; reps and admins get a badge client-side.
  const stockHidden = stockHiddenFromCustomers(settings)

  // "More in this category" — other in-catalog products from the same
  // category, so a product page isn't a dead end. Ranked, not alphabetical:
  // similar names, in stock and with a photo first (lib/related-products.ts).
  // The biggest category has 161 showing, so 200 covers it.
  let related: Product[] = []
  // Sold out: in-stock products close to it, by name or size, next to the
  // back-in-stock form (lib/related-products.ts rankAlternatives). Same
  // candidates; they don't repeat in "More in this category".
  let alternatives: Product[] = []
  if (product.category_id) {
    const { data } = await getAdminClient()
      .from('products')
      .select('*, category:categories!products_category_id_fkey(*)')
      .eq('is_active', true)
      .eq('manually_hidden', false)
      .eq('category_id', product.category_id)
      .neq('id', product.id)
      .order('id')
      .limit(200)
    const candidates = (data ?? []) as Product[]
    if (product.stock_qty <= 0 && !stockHidden) alternatives = rankAlternatives(product, candidates)
    const shown = new Set(alternatives.map((p) => p.id))
    related = rankRelated(product, candidates.filter((p) => !shown.has(p.id)))
  }

  // "Customers also ordered" — products most frequently co-purchased with this one.
  // From QuickBooks invoices first (product_pairs, lib/sales-stats.ts: 3+
  // invoices together, up to 8 so hidden ones can drop out); with no pairs
  // for this product, from website orders as before: two queries against
  // order_items (RLS = service role only) + a JS count.
  let alsoOrdered: Product[] = []
  const db = getAdminClient()
  let topIds = await pairedIds(db, product.id)
  if (topIds.length === 0) {
    const { data: orderRows } = await db
      .from('order_items')
      .select('order_id')
      .eq('product_id', product.id)

    const orderIds = (orderRows ?? []).map((r) => r.order_id)
    if (orderIds.length > 0) {
      const { data: coItems } = await db
        .from('order_items')
        .select('product_id')
        .in('order_id', orderIds)
        .neq('product_id', product.id)
        .not('product_id', 'is', null)

      const counts: Record<string, number> = {}
      for (const row of coItems ?? []) {
        if (row.product_id) counts[row.product_id] = (counts[row.product_id] ?? 0) + 1
      }
      topIds = Object.entries(counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([pid]) => pid)
    }
  }

  if (topIds.length > 0) {
    const { data: coProducts } = await getAdminClient()
      .from('products')
      .select('*, category:categories!products_category_id_fkey(*)')
      .in('id', topIds)
      .eq('is_active', true)
      .eq('manually_hidden', false)
    const byId = new Map((coProducts ?? []).map((p) => [p.id, p]))
    alsoOrdered = topIds
      .map((pid) => byId.get(pid))
      .filter((p): p is NonNullable<typeof p> => !!p)
      .slice(0, 4) as Product[]
  }

  return (
    <div className="mx-auto max-w-4xl">
      {/* schema.org Product for search rich results; mirrors what this page shows. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(productJsonLd(product, settings)) }}
      />
      <TrackView productId={product.id} />
      <RememberViewed item={{ id: product.id, name: displayName, image_url: product.image_url ?? null }} />
      <div className="mb-6">
        <Link
          href="/"
          className="-my-2 inline-flex items-center gap-1.5 py-2 text-sm font-medium text-red-600 hover:text-red-700"
        >
          <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.5 19.5L3 12m0 0l7.5-7.5M3 12h18" />
          </svg>
          Back to catalog
        </Link>
      </div>

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="grid grid-cols-1 md:grid-cols-2">
          {/* Image gallery */}
          <div className="p-4">
            <ImageGallery
              primaryUrl={product.image_url ?? null}
              additionalUrls={product.image_urls ?? []}
              productName={displayName}
            />
          </div>

          {/* Details */}
          <div className="flex flex-col gap-4 p-8">
            {product.category && settings.show_category_detail && (
              <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
                <Link href="/" className="-mx-1 -my-2 px-1 py-2 hover:text-red-600">All Products</Link>
                <span>/</span>
                {/* The category's department (lib/category-groups.ts), when it has more than one category. */}
                {(() => {
                  const deptName = departmentOf(product.category.name)
                  const dept = DEPARTMENTS.find((d) => d.name === deptName)
                  if (!dept || dept.categories.length < 2) return null
                  return (
                    <>
                      <Link href={`/?dept=${departmentSlug(dept.name)}`} className="-mx-1 -my-2 px-1 py-2 hover:text-red-600">
                        {dept.name}
                      </Link>
                      <span>/</span>
                    </>
                  )
                })()}
                <Link
                  href={`/?category=${product.category.slug}`}
                  className="-mx-1 -my-2 px-1 py-2 font-medium text-red-600 hover:text-red-700"
                >
                  {product.category.name}
                </Link>
              </nav>
            )}

            {/* Reachable only in an admin's "show all products" view. */}
            {hiddenReason(product) && (
              <p className="mb-3 rounded-lg border border-gray-300 bg-gray-100 px-3 py-2 text-xs text-gray-700">
                <span className="font-semibold">{hiddenReason(product)}</span>: customers can&apos;t see this product.
                {product.price_cents <= 0 ? ' It has no price yet.' : ''}{' '}
                <Link href={`/admin/products?q=${encodeURIComponent(product.sku)}`} className="underline">
                  Edit in Products &amp; Stock
                </Link>
              </p>
            )}
            <div className="flex items-start justify-between gap-3">
              <h1 className="text-2xl font-bold text-gray-900 leading-snug">{displayName}</h1>
              <FavoriteButton
                variant="detail"
                item={{
                  id: product.id,
                  sku: product.sku,
                  name: displayName,
                  price_cents: gated ? 0 : product.price_cents,
                  image_url: product.image_url,
                  category: product.category?.name ?? '',
                }}
              />
            </div>

            {settings.show_sku_barcode_detail && (
              <>
                <p className="text-xs text-gray-500 font-mono">SKU: {product.sku}</p>
                {product.barcode && <Barcode value={product.barcode} />}
              </>
            )}

            {settings.show_price_detail && (
              gated ? (
                <GatedPrice productId={product.id} tiers={tiers} variant="detail" caseBreakSize={caseBreakSize(product.name)} />
              ) : (
                <ProductDetailPrice priceCents={product.price_cents} caseCents={product.case_price_cents} volumeTiers={product.volume_tiers} tiers={tiers} caseBreakSize={caseBreakSize(product.name)} />
              )
            )}

            {settings.show_stock_detail ? (
              <div>
                <StockBadge qty={product.stock_qty} />
                {/* A placeholder 1000/999 shows "In Stock" with no number (lib/stock-display.ts). */}
                {shownQty(product.stock_qty) != null && (
                  <span className="ml-2 text-xs text-gray-500">{shownQty(product.stock_qty)} units available</span>
                )}
              </div>
            ) : stockHidden && (
              <div><StaffStockBadge productId={product.id} detail /></div>
            )}

            {product.stock_qty <= 0 && !stockHidden && (
              <BackInStockForm productId={product.id} />
            )}
            {alternatives.length > 0 && <InStockAlternatives products={alternatives} />}

            <AddToCartButton
              variant="detail"
              product={{
                productId: product.id,
                sku: product.sku,
                name: displayName,
                priceCents: gated ? 0 : product.price_cents,
                caseCents: gated ? null : product.case_price_cents,
                imageUrl: product.image_url,
                stockQty: stockHidden ? undefined : product.stock_qty,
              }}
              unitSizes={unitSizes(product.name)}
              tiers={tiers}
              gated={gated}
            />
            {/* Order guide (migration 0100): one of the default unit. */}
            <SaveToGuideButton
              items={[{ product_id: product.id, qty: piecesPer(defaultUnit(unitSizes(product.name)), unitSizes(product.name)), unit: defaultUnit(unitSizes(product.name)) }]}
            />
            {/* Side-by-side comparison (/compare, lib/compare.ts). */}
            <CompareButton productId={product.id} />

            <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-800">
              <svg className="mt-0.5 h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z" clipRule="evenodd" />
              </svg>
              <span>Quote request — no payment is taken online. A rep confirms availability and pricing before invoicing.</span>
            </div>

            <div className="border-t border-gray-100" />

            {(() => {
              const packSpec = extractPackSpec(product.name)
              const showPackInfo = settings.show_pack_info_detail && !!packSpec
              const description = stripCsSuffix(meaningfulDescription(product.description, product.name))
              if (!showPackInfo && !description) return null
              return (
                <div>
                  {showPackInfo && (
                    <>
                      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-gray-500">
                        Pack quantity
                      </h2>
                      <p className="text-sm font-semibold text-gray-900">{stripCsSuffix(packSpec)}</p>
                      {unitsPerCase > 0 && (
                        <div className="mt-1">
                          <span className="text-sm text-gray-500">Case size</span>
                          <div className="flex items-baseline gap-2">
                            <span className="text-sm text-gray-900">{unitsPerCase} units</span>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  {description && (
                    <p className="mt-0.5 text-sm leading-relaxed text-gray-600">{description}</p>
                  )}
                </div>
              )
            })()}
          </div>
        </div>
      </div>

      {alsoOrdered.length > 0 && (
        <section className="mt-10">
          <h2 className="mb-4 text-lg font-bold text-gray-900">Customers also ordered</h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {alsoOrdered.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      {related.length > 0 && (
        <section className="mt-10">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-lg font-bold text-gray-900">
              More in {product.category?.name ?? 'this category'}
            </h2>
            {product.category && (
              <Link
                href={`/?category=${product.category.slug}`}
                className="-my-2 py-2 text-sm font-medium text-red-600 hover:text-red-700"
              >
                View all →
              </Link>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            {related.map((p) => (
              <ProductCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}

      <RecentlyViewed excludeId={product.id} />
    </div>
  )
}
