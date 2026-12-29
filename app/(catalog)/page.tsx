import { Suspense } from 'react'
import Link from 'next/link'
import { getAdminClient, supabase } from '@/lib/supabase'
import { loadCollectionStrip, loadLiveCollections } from '@/lib/collections'
import CollectionStrip from '@/components/catalog/CollectionStrip'
import ProductGrid from '@/components/catalog/ProductGrid'
import CategoryNav from '@/components/catalog/CategoryNav'
import { loadCategoryCounts } from '@/lib/category-counts'
import { departmentBySlug, departmentSlug, groupCategories } from '@/lib/category-groups'
import { loadDepartmentPhotos } from '@/lib/department-tiles'
import DepartmentTiles from '@/components/catalog/DepartmentTiles'
import HomeHero from '@/components/catalog/HomeHero'
import RecentlyViewed from '@/components/catalog/RecentlyViewed'
import { catalogHref, defaultSort, filterChips, type CatalogState } from '@/lib/catalog-url'
import CatalogControls from '@/components/catalog/CatalogControls'
import { Product } from '@/lib/types'
import { parseCaseSize, parseSoldBy } from '@/lib/catalog-filters'
import { resolveCategorySlug } from '@/lib/category-slugs'
import { permanentRedirect } from 'next/navigation'
import { appliedSynonyms, searchWords, wordOrFilter, SEARCH_FIELDS } from '@/lib/search-terms'
import { forgiveSearch, type ForgivenSearch } from '@/lib/search-forgive'
import { loadSearchSynonyms } from '@/lib/search-synonyms'
import { loadSearchVocabulary } from '@/lib/search-vocab'
import { showAllProducts } from '@/lib/admin-catalog-view'
import { getDisplaySettings } from '@/lib/display-settings'
import { catalogMetadata } from '@/lib/catalog-metadata'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'
import { loadCategoryList } from '@/lib/category-list'
import type { Metadata } from 'next'

export const dynamic = 'force-dynamic'

// Per-view title, canonical link and robots (lib/catalog-metadata.ts).
export async function generateMetadata({ searchParams }: CatalogPageProps): Promise<Metadata> {
  const { q, category, dept } = await searchParams
  return catalogMetadata({ q, category, dept }, category ? await loadCategoryList() : [])
}

const PER_PAGE_OPTIONS = [20, 50, 100]
const DEFAULT_PER_PAGE = 20

interface CatalogPageProps {
  searchParams: Promise<{ q?: string; exact?: string; category?: string; dept?: string; page?: string; sort?: string; instock?: string; per?: string; minPrice?: string; maxPrice?: string; soldby?: string; case?: string }>
}

export default async function CatalogPage({ searchParams }: CatalogPageProps) {
  const {
    q,
    exact,
    category,
    dept: deptParam,
    page: pageParam,
    sort: sortParam,
    instock,
    per: perParam,
    minPrice: minPriceRaw,
    maxPrice: maxPriceRaw,
    soldby: soldByRaw,
    case: caseRaw,
  } = await searchParams
  // An admin's "show all products" view (lib/admin-catalog-view.ts) drops the
  // two customer-visibility filters below; everyone else keeps them.
  const showAll = await showAllProducts()
  // "Show prices only to approved customers" (migration 0093): no price
  // filter or price sort either, or a guest could narrow prices down with them.
  const displaySettings = await getDisplaySettings()
  const pricesGated = displaySettings.prices_require_tier
  // Stock hidden from customers (lib/stock-visibility.ts): no "In stock only" filter.
  const stockHidden = stockHiddenFromCustomers(displaySettings)

  // Unknown values are ignored rather than echoed (same reasoning as price).
  const soldBy = parseSoldBy(soldByRaw)
  const caseSize = parseCaseSize(caseRaw)

  // Reject non-numeric price params outright rather than letting them fall
  // through to a silently-skipped filter that still gets echoed verbatim in
  // the "Price: $x – $y" label below (e.g. ?maxPrice=abc rendering as "$abc").
  const minPrice = !pricesGated && minPriceRaw !== undefined && Number.isFinite(parseFloat(minPriceRaw)) ? minPriceRaw : undefined
  const maxPrice = !pricesGated && maxPriceRaw !== undefined && Number.isFinite(parseFloat(maxPriceRaw)) ? maxPriceRaw : undefined

  const viewDefaultSort = defaultSort({ q, category, dept: deptParam })
  const sort = pricesGated && sortParam?.startsWith('price') ? viewDefaultSort : (sortParam ?? viewDefaultSort)
  const inStock = !stockHidden && instock === '1'
  const minCents = minPrice ? Math.round(parseFloat(minPrice) * 100) : null
  const maxCents = maxPrice ? Math.round(parseFloat(maxPrice) * 100) : null
  const perRaw = parseInt(perParam ?? '', 10)
  const pageSize = PER_PAGE_OPTIONS.includes(perRaw) ? perRaw : DEFAULT_PER_PAGE
  const currentPage = Math.max(1, parseInt(pageParam ?? '1') || 1)
  const pageStart = (currentPage - 1) * pageSize

  // The collection strip only shows on the plain landing view: no search,
  // category, filter, sort or later page, so it doesn't crowd browsing.
  const isLandingView =
    !q && !category && !deptParam && !sortParam && !instock && !minPrice && !maxPrice && !soldBy && !caseSize && currentPage === 1
  const [categoriesData, collections, stripCards] = await Promise.all([
    loadCategoryList(),
    loadLiveCollections(getAdminClient()),
    isLandingView ? loadCollectionStrip(getAdminClient()) : Promise.resolve([]),
  ])
  const categories = categoriesData
  // Products per category/department for the grouped menu (cached 10 min).
  const categoryCounts = await loadCategoryCounts(categories)
  // Department tiles on the plain landing view only, like the collection strip.
  const departmentPhotosMap = isLandingView ? await loadDepartmentPhotos(categories) : null

  // Build product query
  // An old link to a renamed category (?category=christmas) moves to its
  // current slug, keeping every other filter on the URL.
  if (category) {
    const current = resolveCategorySlug(category, categories.map((c) => c.slug))
    if (current !== category) {
      const params = new URLSearchParams()
      for (const [k, v] of Object.entries(await searchParams)) if (typeof v === 'string') params.set(k, v)
      params.set('category', current)
      permanentRedirect(`/?${params.toString()}`)
    }
  }

  const categoryMatch = category ? categories.find(c => c.slug === category) : undefined
  const categoryNotFound = !!category && !categoryMatch
  let memberIds: string[] | null = null
  if (categoryMatch) {
    // A product can now belong to more than one category (product_categories
    // join table) -- match any product carrying this category, not just
    // whichever one happens to be its "primary" categories.category_id.
    const { data: memberRows } = await supabase
      .from('product_categories')
      .select('product_id')
      .eq('category_id', categoryMatch.id)
    memberIds = (memberRows ?? []).map((r) => r.product_id)
  }

  // A whole department (?dept=, lib/category-groups.ts), when no single
  // category is picked. Filtered on the primary category_id: for every
  // department that matches the product_categories membership count exactly
  // (checked 2026-11-06), and it keeps the request short, where a product-id
  // list for Florals & Gifts would pass 1,000 ids.
  const department = categoryMatch ? null : departmentBySlug(deptParam)
  const deptIds = department ? categories.filter((c) => department.categories.includes(c.name)).map((c) => c.id) : null

  // Multi-word search: each word must appear in name, description, SKU, or
  // barcode, so "blue widget" matches "Widget, Blue" regardless of word
  // order, and scanning/typing a barcode finds the product directly. Each
  // word also matches its singular/plural ("speakers" finds "Speaker"),
  // its synonyms ("journal" finds notebooks) and category names
  // ("stationery" finds the Stationery & Office category); lib/search-terms.ts.
  // Admin synonyms from /admin/zero-results (migration 0099) broaden a word
  // the same way; cached per instance, {} if the table isn't there yet.
  const extraSynonyms = q?.trim() ? await loadSearchSynonyms() : {}


  // Every filter on the page, searching for `searchQ`: the search as typed,
  // or the forgiving fallback below when that finds nothing.
  const runSearch = (searchQ: string | undefined) => {
    let query = getAdminClient()
      .from('products')
      .select('*, category:categories!products_category_id_fkey(*)', { count: 'exact' })
    if (!showAll) query = query.eq('is_active', true).eq('manually_hidden', false)
    if (memberIds) query = query.in('id', memberIds.length > 0 ? memberIds : ['__none__'])
    if (deptIds) query = query.in('category_id', deptIds.length > 0 ? deptIds : ['__none__'])

    if (inStock) query = query.gt('stock_qty', 0)

    if (minCents) query = query.gte('price_cents', minCents)
    if (maxCents) query = query.lte('price_cents', maxCents)

    // Generated columns from the name's pack spec (migration 0054). A product
    // with no pack spec has NULLs and drops out of these filters only.
    if (soldBy) query = query.eq('sold_by', soldBy)
    if (caseSize?.min != null) query = query.gte('case_pieces', caseSize.min)
    if (caseSize?.max != null) query = query.lte('case_pieces', caseSize.max)

    // Sorting. Out-of-stock products go last in every sort (28% of product
    // views landed on them, 2026-11-09): products.in_stock is generated from
    // stock_qty (migration 0076), since PostgREST can't order by an expression.
    query = query.order('in_stock', { ascending: false })
    switch (sort) {
      case 'price_asc':
        query = query.order('price_cents', { ascending: true })
        break
      case 'price_desc':
        query = query.order('price_cents', { ascending: false })
        break
      case 'newest':
        // Most recently received first (arrived_at, set from /admin/receiving;
        // migration 0055). Products with no recorded arrival follow, in import
        // order: created_at is only the date a row reached Supabase.
        query = query
          .order('arrived_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false })
        break
      case 'name':
        query = query.order('name', { ascending: true })
        break
      default:
        query = query.order('sku', { ascending: true })
    }


    for (const word of searchWords(searchQ)) {
      query = query.or(wordOrFilter(word, SEARCH_FIELDS, categories, extraSynonyms))
    }
    return query.range(pageStart, pageStart + pageSize - 1)
  }

  let { data: productsData, count } = await runSearch(q)
  // Nothing found: show results for a corrected or relaxed search instead
  // (lib/search-forgive.ts), with a note and a way back. ?exact=1 skips it.
  let forgiven: ForgivenSearch | null = null
  if (!count && q?.trim() && exact !== '1') {
    const vocab = await loadSearchVocabulary()
    const finds = async (candidate: string) => {
      let check = getAdminClient().from('products').select('id')
      if (!showAll) check = check.eq('is_active', true).eq('manually_hidden', false)
      for (const word of searchWords(candidate)) check = check.or(wordOrFilter(word, SEARCH_FIELDS, categories, extraSynonyms))
      const { data: hit } = await check.limit(1)
      return !!hit?.length
    }
    // How many each option finds, so the narrowest one wins. Not a HEAD count (CLAUDE.md).
    const counts = async (candidate: string) => {
      let check = getAdminClient().from('products').select('id', { count: 'exact' })
      if (!showAll) check = check.eq('is_active', true).eq('manually_hidden', false)
      for (const word of searchWords(candidate)) check = check.or(wordOrFilter(word, SEARCH_FIELDS, categories, extraSynonyms))
      const { count: n } = await check.limit(1)
      return n ?? 0
    }
    const alt = await forgiveSearch(q, vocab, extraSynonyms, finds, counts)
    if (alt) {
      const r = await runSearch(alt.q)
      if (r.count) {
        forgiven = alt
        productsData = r.data
        count = r.count
      }
    }
  }
  const pagedProducts = (productsData ?? []) as Product[]
  const totalProducts = count ?? 0
  const totalPages = Math.ceil(totalProducts / pageSize)

  // Every catalog link keeps the same filters (lib/catalog-url.ts).
  const urlState: CatalogState = {
    q,
    category: categoryMatch?.slug,
    dept: department ? departmentSlug(department.name) : undefined,
    sort,
    inStock,
    soldBy: soldBy ?? undefined,
    caseSize: caseSize?.value,
    per: pageSize,
    minPrice,
    maxPrice,
  }
  function pageUrl(p: number) {
    return catalogHref({ ...urlState, page: p })
  }

  // "Showing results for …": the search as typed found nothing (above). The
  // link back keeps every filter and asks for the exact words.
  let searchedInstead: { q: string; dropped: string[]; exactHref: string } | null = null
  if (forgiven && q) {
    const params = new URLSearchParams(pageUrl(1).split('?')[1] ?? '')
    params.set('exact', '1')
    searchedInstead = { q: forgiven.q, dropped: forgiven.dropped, exactHref: `/?${params.toString()}` }
  }
  let synonymNote: string | null = null
  const used = appliedSynonyms(q, extraSynonyms)
  if (used.length && totalProducts > 0 && !forgiven) {
    let plain = getAdminClient().from('products').select('id')
    if (!showAll) plain = plain.eq('is_active', true).eq('manually_hidden', false)
    for (const word of searchWords(q)) plain = plain.or(wordOrFilter(word, SEARCH_FIELDS, categories))
    const { data: plainHit, error: plainErr } = await plain.limit(1)
    if (!plainErr && !plainHit?.length) synonymNote = used.map((u) => u.expandsTo.join(', ')).join('; ')
  }

  const chips = filterChips(urlState, { category: categoryMatch?.name, dept: department?.name })

  const activeCategory = categoryMatch?.slug

  return (
    <div className="flex flex-col gap-6 lg:flex-row lg:gap-8">
      <aside className="lg:w-48 lg:shrink-0">
        <div className="lg:sticky lg:top-24 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto lg:pb-8">
          <p className="mb-3 hidden pt-2 text-xs font-semibold uppercase tracking-wider text-gray-500 lg:block">
            Categories
          </p>
          <Suspense fallback={
            <>
              {/* Mobile: pill strip skeleton */}
              <div className="flex gap-2 overflow-x-auto pb-1 lg:hidden">
                {[56, 44, 80, 72, 64, 60, 76].map((w, i) => (
                  <div key={i} className="h-8 shrink-0 rounded-full bg-gray-200 animate-pulse" style={{ width: `${w}px` }} />
                ))}
              </div>
              {/* Desktop: sidebar list skeleton */}
              <div className="hidden lg:flex lg:flex-col lg:gap-1">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="h-9 w-full rounded-md bg-gray-100 animate-pulse" />
                ))}
              </div>
            </>
          }>
            <CategoryNav categories={categories} activeSlug={activeCategory} activeDept={department ? departmentSlug(department.name) : undefined} collections={collections} counts={categoryCounts} />
          </Suspense>
        </div>
      </aside>

      <div className="flex-1 min-w-0">
        <h1 className="sr-only">
          {q?.trim() ? `Search results for “${q.trim()}”` : categoryMatch ? categoryMatch.name : department ? department.name : 'L&Y USA wholesale catalog'}
        </h1>
        {isLandingView && <HomeHero productCount={totalProducts} />}
        {isLandingView && <DepartmentTiles departments={groupCategories(categories, categoryCounts)} photos={departmentPhotosMap} />}
        <CollectionStrip cards={stripCards} />
        {isLandingView && <RecentlyViewed />}

        {/* Price range filter form */}
        {!pricesGated && (
        <form method="get" className="mb-3 flex flex-wrap items-center gap-3">
          {q && <input type="hidden" name="q" value={q} />}
          {category && <input type="hidden" name="category" value={category} />}
          {department && !category && <input type="hidden" name="dept" value={departmentSlug(department.name)} />}
          {sort !== viewDefaultSort && <input type="hidden" name="sort" value={sort} />}
          {inStock && <input type="hidden" name="instock" value="1" />}
          {soldBy && <input type="hidden" name="soldby" value={soldBy} />}
          {caseSize && <input type="hidden" name="case" value={caseSize.value} />}
          {pageSize !== DEFAULT_PER_PAGE && <input type="hidden" name="per" value={String(pageSize)} />}
          <span className="text-sm text-gray-500 font-medium">Price</span>
          <div className="flex items-center gap-2">
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
              <input
                type="number"
                name="minPrice"
                aria-label="Minimum price"
                defaultValue={minPrice ?? ''}
                placeholder="Min"
                min="0"
                step="0.01"
                className="w-24 pl-6 pr-2 py-1.5 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
              />
            </div>
            <span className="text-gray-500 text-sm">–</span>
            <div className="relative">
              <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-500 text-sm">$</span>
              <input
                type="number"
                name="maxPrice"
                aria-label="Maximum price"
                defaultValue={maxPrice ?? ''}
                placeholder="Max"
                min="0"
                step="0.01"
                className="w-24 pl-6 pr-2 py-1.5 rounded-lg border border-gray-300 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Apply
            </button>
          </div>
        </form>
        )}

        {/* What's applied, each removable in one click */}
        {chips.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
            {chips.map((chip) => (
              <Link
                key={chip.label}
                href={chip.href}
                className="inline-flex items-center gap-1.5 rounded-full border border-red-200 bg-red-50 px-3 py-1.5 text-red-700 hover:border-red-400 md:py-1"
                aria-label={`Remove ${chip.label}`}
              >
                {chip.label}
                <span aria-hidden="true" className="text-red-400">✕</span>
              </Link>
            ))}
            {chips.length > 1 && (
              <Link href={catalogHref({ sort: sortParam, per: pageSize })} className="-my-2 py-2 text-xs text-gray-500 underline hover:text-gray-700">
                Clear all
              </Link>
            )}
          </div>
        )}

        {categoryNotFound && (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-700">
            We couldn&apos;t find that category — showing all products instead.
          </p>
        )}

        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-gray-500">
            {totalProducts} {totalProducts === 1 ? 'product' : 'products'}
            {q && (
              <span>
                {' '}for &ldquo;<span className="font-medium text-gray-900">{searchedInstead ? searchedInstead.q : q}</span>&rdquo;
              </span>
            )}
            {searchedInstead && (
              <span className="block text-gray-600">
                {searchedInstead.dropped.length
                  ? <>No products match all of &ldquo;{q}&rdquo;, so these leave out &ldquo;{searchedInstead.dropped.join(' ')}&rdquo;. </>
                  : <>Nothing found for &ldquo;{q}&rdquo;. </>}
                <Link href={searchedInstead.exactHref} className="text-red-600 underline hover:text-red-700">
                  Search exactly for &ldquo;{q}&rdquo;
                </Link>
              </span>
            )}
            {synonymNote && (
              <span className="block text-gray-600">
                Showing results for <span className="font-medium text-gray-900">{synonymNote}</span>
              </span>
            )}
            {totalPages > 1 && (
              <span className="ml-2 text-gray-500">
                · page {currentPage} of {totalPages}
              </span>
            )}
          </p>
          <Suspense fallback={
            <div className="flex items-center gap-3">
              <div className="h-4 w-24 rounded bg-gray-200 animate-pulse" />
              <div className="h-8 w-36 rounded-md bg-gray-200 animate-pulse" />
              <div className="h-8 w-28 rounded-md bg-gray-200 animate-pulse" />
            </div>
          }>
            <CatalogControls sort={sort} defaultSort={viewDefaultSort} hideStockFilter={stockHidden} inStock={inStock} perPage={pageSize} soldBy={soldBy ?? ''} caseSize={caseSize?.value ?? ''} hidePriceSort={pricesGated} />
          </Suspense>
        </div>

        <ProductGrid products={pagedProducts} />

        {/* Pagination controls */}
        {totalPages > 1 && (
          <div className="mt-8 flex items-center justify-center gap-1 sm:gap-2">
            {/* Prev */}
            {currentPage > 1 ? (
              <Link
                href={pageUrl(currentPage - 1)}
                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                ← Prev
              </Link>
            ) : (
              <button type="button" disabled className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm font-medium text-gray-300 cursor-not-allowed">
                ← Prev
              </button>
            )}

            {/* Page numbers */}
            <div className="flex items-center gap-1">
              {Array.from({ length: totalPages }, (_, i) => i + 1)
                .filter(p => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
                .reduce<(number | 'ellipsis')[]>((acc, p, idx, arr) => {
                  if (idx > 0 && p - (arr[idx - 1] as number) > 1) acc.push('ellipsis')
                  acc.push(p)
                  return acc
                }, [])
                .map((item, idx) =>
                  item === 'ellipsis' ? (
                    <span key={`ellipsis-${idx}`} className="px-1 text-gray-500">…</span>
                  ) : (
                    <Link
                      key={item}
                      href={pageUrl(item as number)}
                      className={`min-w-9 rounded-md px-3 py-2 text-center text-sm font-medium transition-colors sm:min-w-10 ${
                        item === currentPage
                          ? 'bg-red-600 text-white'
                          : 'border border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                      }`}
                    >
                      {item}
                    </Link>
                  )
                )}
            </div>

            {/* Next */}
            {currentPage < totalPages ? (
              <Link
                href={pageUrl(currentPage + 1)}
                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors"
              >
                Next →
              </Link>
            ) : (
              <button type="button" disabled className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-sm font-medium text-gray-300 cursor-not-allowed">
                Next →
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
