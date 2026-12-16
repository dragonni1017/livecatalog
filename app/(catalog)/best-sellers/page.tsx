import { Suspense } from 'react'
import type { Metadata } from 'next'
import { getAdminClient, supabase } from '@/lib/supabase'
import ProductCard from '@/components/catalog/ProductCard'
import CategoryNav from '@/components/catalog/CategoryNav'
import { loadCategoryCounts } from '@/lib/category-counts'
import { loadLiveCollections } from '@/lib/collections'
import { Product } from '@/lib/types'
import { showAllProducts } from '@/lib/admin-catalog-view'
import { bestSellerIds, BEST_WINDOW_DAYS } from '@/lib/sales-stats'

// Cache the rendered page for 5 minutes (ISR), like the product page. It has
// no per-visitor state; the ranking and stock can be up to 5 min stale.
export const revalidate = 300

export const metadata: Metadata = {
  title: 'Best sellers',
  description: 'What stores reorder most from L & Y USA, ranked by real wholesale sales. Check availability and request a quote.',
  alternates: { canonical: '/best-sellers' },
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}

export default async function BestSellersPage() {
  const showAll = await showAllProducts()
  const thirtyDaysAgo = daysAgoIso(30)
  const db = getAdminClient()

  // Real wholesale sales first (QuickBooks invoice lines, lib/sales-stats.ts):
  // ranked by how many stores ordered it in the last 90 days. Before the first
  // sales summary, the old ranking by page views in the last 30 days.
  const [{ data: categories }, collections, salesIds, { data: viewEvents }] = await Promise.all([
    supabase.from('categories').select('*').order('display_order'),
    loadLiveCollections(db),
    bestSellerIds(db, 200),
    db
      .from('analytics_events')
      .select('product_id')
      .eq('type', 'view')
      .not('product_id', 'is', null)
      .gte('created_at', thirtyDaysAgo)
      .limit(500),
  ])
  const categoryCounts = await loadCategoryCounts(categories ?? [])

  // Aggregate view counts in JS and take the top 40 IDs
  const viewCounts: Record<string, number> = {}
  for (const row of viewEvents ?? []) {
    if (row.product_id) viewCounts[row.product_id] = (viewCounts[row.product_id] ?? 0) + 1
  }
  const bySales = salesIds.length > 0
  // By sales: 200 candidates, since some are out of stock or hidden; 40 shown.
  const topIds = bySales
    ? salesIds
    : Object.entries(viewCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 40)
        .map(([id]) => id)

  let products: Product[] = []
  if (topIds.length > 0) {
    let query = db
      .from('products')
      .select('id, sku, barcode, name, description, price_cents, case_price_cents, category_id, image_url, image_urls, stock_qty, is_active, manually_hidden, volume_tiers, created_at, updated_at, category:categories!products_category_id_fkey(id, name, slug, display_order)')
      .in('id', topIds)
      .gt('stock_qty', 0)
    // An admin's "show all products" view keeps hidden and inactive ones.
    if (!showAll) query = query.eq('is_active', true).eq('manually_hidden', false)
    const { data } = await query
    // Re-sort to match view-count rank order
    const ranked = data ?? []
    products = topIds
      .map(id => ranked.find(p => p.id === id))
      .filter((p): p is typeof ranked[number] => p !== undefined)
      .map(p => ({
        ...p,
        category: (Array.isArray(p.category) ? p.category[0] : p.category) as Product['category'],
      }))
      .slice(0, 40) as Product[]
  }

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
      <aside className="lg:w-48 lg:shrink-0">
        <div className="lg:sticky lg:top-24">
          <p className="mb-3 hidden text-xs font-semibold uppercase tracking-wider text-gray-500 lg:block">
            Categories
          </p>
          <Suspense fallback={
            <>
              <div className="flex gap-2 overflow-x-auto pb-1 lg:hidden">
                {[56, 44, 80, 72, 64, 60, 76].map((w, i) => (
                  <div key={i} className="h-8 shrink-0 rounded-full bg-gray-200 animate-pulse" style={{ width: `${w}px` }} />
                ))}
              </div>
              <div className="hidden lg:flex lg:flex-col lg:gap-1">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="h-9 w-full rounded-md bg-gray-100 animate-pulse" />
                ))}
              </div>
            </>
          }>
            <CategoryNav categories={categories ?? []} collections={collections} counts={categoryCounts} />
          </Suspense>
        </div>
      </aside>

      <div className="flex-1 min-w-0">
        {/* Page heading */}
        <div className="mb-6">
          <h1 className="text-2xl font-bold text-gray-900">Best Sellers</h1>
          <p className="mt-1 text-sm text-gray-500">
            {bySales ? `Ordered by the most stores in the last ${BEST_WINDOW_DAYS} days` : 'Most viewed products in the last 30 days'}
          </p>
        </div>

        {products.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-gray-300 bg-white py-16 text-center">
            <p className="text-sm text-gray-500">No best-seller data yet.</p>
          </div>
        ) : (
          <>
            <div className="mb-4">
              <p className="text-sm text-gray-500">
                {products.length.toLocaleString()}{' '}
                {products.length === 1 ? 'product' : 'products'}
              </p>
            </div>
            <h2 className="sr-only">Products</h2>
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {products.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
