'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import StockAdjuster from '@/components/admin/StockAdjuster'
import ProductVisibilityToggle from '@/components/admin/ProductVisibilityToggle'
import ProductEditButton from '@/components/admin/ProductEditButton'
import ProductDeleteButton from '@/components/admin/ProductDeleteButton'
import ThresholdCell from './ThresholdCell'
import BulkActionBar from './BulkActionBar'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'

interface VolumeTier { min_qty: number; price_cents: number }

interface Product {
  id: string
  sku: string | null
  barcode: string | null
  name: string
  description: string | null
  image_url: string | null
  image_urls: string[]
  stock_qty: number
  is_active: boolean
  manually_hidden: boolean
  low_stock_threshold: number | null
  volume_tiers: VolumeTier[] | null
  price_cents: number
  unit_type: 'pc' | 'case' | 'box' | 'pack'
  category: { id: string; name: string } | null
  categoryIds: string[]
}

interface Category {
  id: string
  name: string
}

interface Filters {
  q?: string
  category?: string
  visibility?: string
  active?: string
}

interface Props {
  products: Product[]
  categories: Category[]
  // Total matching the current filters across ALL pages, and the filters
  // themselves -- needed so "select all matching filter" can be sent to the
  // server as a filter description rather than requiring every one of
  // potentially thousands of ids to be loaded into the browser first.
  totalCount: number
  filters: Filters
}

export default function BulkStockTable({ products, categories, totalCount, filters }: Props) {
  const router = useRouter()
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectAllMatching, setSelectAllMatching] = useState(false)
  const [mode, setMode] = useState<'adjust' | 'set'>('adjust')
  const [amount, setAmount] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ message: string; ok: boolean } | null>(null)

  const pageAllSelected = products.length > 0 && selected.size === products.length
  const moreBeyondPage = totalCount > products.length

  function toggleAll() {
    setSelectAllMatching(false)
    if (pageAllSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(products.map((p) => p.id)))
    }
  }

  function toggleOne(id: string) {
    setSelectAllMatching(false)
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }

  function clearSelection() {
    setSelected(new Set())
    setSelectAllMatching(false)
    setResult(null)
  }

  async function applyBulk() {
    const adj = parseInt(amount, 10)
    if (!Number.isInteger(adj)) {
      setResult({ message: 'Enter a valid whole number.', ok: false })
      return
    }
    setLoading(true)
    setResult(null)
    try {
      const body = selectAllMatching
        ? { filter: filters, adjustment: adj, mode }
        : { ids: [...selected], adjustment: adj, mode }
      const res = await fetch('/admin/api/stock/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const err = await readApiError(res, 'Update failed.')
      if (err) {
        setResult({ message: err, ok: false })
        return
      }
      const data = await res.json()
      setResult({ message: `${data.updated} product${data.updated === 1 ? '' : 's'} updated.`, ok: true })
      clearSelection()
      router.refresh()
    } catch {
      setResult({ message: TRANSPORT_ERROR, ok: false })
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <div className="rounded-xl bg-white border border-gray-200 overflow-hidden">
        <div className="overflow-auto max-h-[640px]">
          {/* Six wrapping columns instead of eleven side by side, so the table
              fits the page without scrolling sideways (2026-12-10). */}
          <table className="w-full table-fixed text-sm text-left">
            <thead className="sticky top-0 bg-gray-50 border-b border-gray-200">
              <tr>
                <th className="w-12 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={pageAllSelected || selectAllMatching}
                    onChange={toggleAll}
                    className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                    aria-label="Select all on this page"
                  />
                </th>
                <th className="w-20 px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Image</th>
                <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Product</th>
                <th
                  className="w-52 px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide"
                  title="Stock, and the per-product low-stock alert threshold under it. '—' means the default is used (Low-stock email → Settings, above)."
                >
                  Stock &amp; threshold
                </th>
                <th className="w-32 px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Visibility</th>
                <th className="w-40 px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide"><span className="sr-only">Edit or delete</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {products.map((p) => {
                const hasImage = !!p.image_url && p.image_url.trim() !== ''
                const isSelected = selectAllMatching || selected.has(p.id)
                return (
                  <tr
                    key={p.id}
                    className={isSelected ? 'bg-red-50' : 'hover:bg-gray-50'}
                    onClick={() => toggleOne(p.id)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleOne(p.id)}
                        className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                        aria-label={`Select ${p.name}`}
                      />
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      {hasImage ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.image_url as string}
                          alt={p.name}
                          className="h-12 w-12 rounded object-cover bg-gray-100"
                        />
                      ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded bg-gray-100 text-[10px] text-gray-600">
                          No image
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 align-top">
                      <span className="block break-words font-medium text-gray-900">{p.name}</span>
                      <span className="mt-0.5 block font-mono text-xs text-gray-600">
                        {p.sku || '—'} · <span className="text-gray-500" title="Barcode">{p.barcode || 'no barcode'}</span>
                      </span>
                      <span className="mt-0.5 block text-xs text-gray-500">
                        {p.categoryIds.length > 0
                          ? p.categoryIds
                              .map((id) => categories.find((c) => c.id === id)?.name)
                              .filter(Boolean)
                              .join(', ')
                          : 'No category'}
                        {' · '}
                        {p.is_active ? <span className="font-medium text-green-700">Active</span> : <span className="font-medium text-gray-600">Inactive</span>}
                      </span>
                    </td>
                    <td className="px-4 py-3 align-top" onClick={(e) => e.stopPropagation()}>
                      <StockAdjuster id={p.id} name={p.name} stockQty={p.stock_qty} />
                      <div className="mt-2 flex items-center gap-2 text-xs text-gray-600">
                        <span>Alert at</span>
                        <ThresholdCell product={p} onSaved={() => router.refresh()} />
                      </div>
                    </td>
                    <td className="px-4 py-3 align-top" onClick={(e) => e.stopPropagation()}>
                      <ProductVisibilityToggle id={p.id} initialHidden={p.manually_hidden} />
                    </td>
                    <td className="px-4 py-3 align-top" onClick={(e) => e.stopPropagation()}>
                      <div className="flex flex-wrap items-center gap-2">
                        <ProductEditButton
                          id={p.id}
                          sku={p.sku}
                          barcode={p.barcode}
                          name={p.name}
                          description={p.description}
                          imageUrl={p.image_url}
                          imageUrls={p.image_urls}
                          volumeTiers={p.volume_tiers ?? []}
                          priceCents={p.price_cents}
                          unitType={p.unit_type}
                          categoryIds={p.categoryIds}
                          categories={categories}
                        />
                        <ProductDeleteButton id={p.id} name={p.name} />
                      </div>
                    </td>
                  </tr>
                )
              })}
              {products.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-sm text-gray-500">
                    No products found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Offer to expand a full-page selection to every product matching the
          current filters, across all pages -- avoids ever loading every id
          into the browser just to select them. */}
      {pageAllSelected && !selectAllMatching && moreBeyondPage && (
        <div className="mt-2 rounded-lg bg-blue-50 border border-blue-200 px-4 py-2 text-sm text-blue-800 flex items-center justify-between">
          <span>All {products.length} products on this page are selected.</span>
          <button
            type="button"
            onClick={() => setSelectAllMatching(true)}
            className="font-semibold underline hover:text-blue-900"
          >
            Select all {totalCount.toLocaleString()} matching your filters
          </button>
        </div>
      )}

      {/* Sticky bulk action bar */}
      {(selected.size > 0 || selectAllMatching) && (
        <BulkActionBar
          selectedCount={selectAllMatching ? totalCount : selected.size}
          allMatching={selectAllMatching}
          mode={mode}
          amount={amount}
          loading={loading}
          result={result}
          onModeChange={setMode}
          onAmountChange={(v) => { setAmount(v); setResult(null) }}
          onApply={applyBulk}
          onClearSelection={clearSelection}
        />
      )}
    </>
  )
}
