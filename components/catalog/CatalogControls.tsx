'use client'

import { useRouter, useSearchParams } from 'next/navigation'
import { CASE_SIZES } from '@/lib/catalog-filters'

interface Props {
  sort: string
  /** This view's starting order (lib/catalog-url.ts defaultSort): left off the URL. */
  defaultSort: string
  inStock: boolean
  perPage: number
  soldBy: string
  caseSize: string
  /** Prices are for approved customers only (migration 0093): no price sort. */
  hidePriceSort?: boolean
  /** Stock hidden from customers (lib/stock-visibility.ts): no "In stock only" box. */
  hideStockFilter?: boolean
}

const SORT_OPTIONS = [
  { value: 'sku', label: 'SKU (A–Z)' },
  { value: 'name', label: 'Name (A–Z)' },
  { value: 'price_asc', label: 'Price (low → high)' },
  { value: 'price_desc', label: 'Price (high → low)' },
  { value: 'newest', label: 'Newest' },
]

const PER_PAGE_OPTIONS = [20, 50, 100]
const DEFAULT_PER_PAGE = 20

// Sort dropdown, "in stock only" toggle, and the Sold by / Case size filters
// for the catalog. Writes the choice to the URL (?sort= / ?instock= /
// ?soldby= / ?case=) and resets to page 1, mirroring SearchInput so the
// server component can read it back and re-query.
export default function CatalogControls({ sort, defaultSort, inStock, perPage, soldBy, caseSize, hidePriceSort = false, hideStockFilter = false }: Props) {
  const router = useRouter()
  const searchParams = useSearchParams()

  function update(mutate: (params: URLSearchParams) => void) {
    const params = new URLSearchParams(searchParams.toString())
    mutate(params)
    params.delete('page') // any control change returns to the first page
    const qs = params.toString()
    router.push(qs ? `/?${qs}` : '/')
    // Query-string-only navigation doesn't trigger Next's scroll-to-top.
    window.scrollTo({ top: 0 })
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      {!hideStockFilter && (
      <label className="flex cursor-pointer items-center gap-1.5 text-sm text-gray-600 select-none">
        <input
          type="checkbox"
          checked={inStock}
          onChange={(e) =>
            update((p) => (e.target.checked ? p.set('instock', '1') : p.delete('instock')))
          }
          className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
        />
        In stock only
      </label>
      )}

      <label className="flex items-center gap-1.5 text-sm text-gray-600">
        <span className="sr-only sm:not-sr-only">Sold by</span>
        <select
          aria-label="Sold by"
          value={soldBy}
          onChange={(e) => update((p) => (e.target.value ? p.set('soldby', e.target.value) : p.delete('soldby')))}
          className="rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        >
          <option value="">Any</option>
          <option value="piece">By the piece</option>
          <option value="pack">By the pack</option>
        </select>
      </label>

      <label className="flex items-center gap-1.5 text-sm text-gray-600">
        <span className="sr-only sm:not-sr-only">Case size</span>
        <select
          aria-label="Case size"
          value={caseSize}
          onChange={(e) => update((p) => (e.target.value ? p.set('case', e.target.value) : p.delete('case')))}
          className="rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        >
          <option value="">Any</option>
          {CASE_SIZES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-1.5 text-sm text-gray-600">
        <span className="sr-only sm:not-sr-only">Sort</span>
        <select
          value={sort}
          onChange={(e) =>
            update((p) => (e.target.value === defaultSort ? p.delete('sort') : p.set('sort', e.target.value)))
          }
          className="rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        >
          {SORT_OPTIONS.filter((o) => !hidePriceSort || !o.value.startsWith('price')).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>

      <label className="flex items-center gap-1.5 text-sm text-gray-600">
        <span className="sr-only sm:not-sr-only">Show</span>
        <select
          value={perPage}
          onChange={(e) =>
            update((p) =>
              Number(e.target.value) === DEFAULT_PER_PAGE ? p.delete('per') : p.set('per', e.target.value),
            )
          }
          className="rounded-md border border-gray-300 bg-white py-1.5 pl-2 pr-7 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        >
          {PER_PAGE_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n} / page
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}
