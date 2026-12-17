'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useCart } from '@/lib/cart-context'
import { parseQuickOrderText, resolveQuickOrderLine } from '@/lib/quick-order'
import CsvUploadPanel from './CsvUploadPanel'

interface LookupProduct {
  id: string
  sku: string
  name: string
  /** null while prices are for approved customers only (migration 0093). */
  price_cents: number | null
  image_url: string | null
  /** Absent while stock is hidden from customers: nothing is flagged. */
  stock_qty?: number
}

// Each line is "SKU", "SKU 12", "SKU, 12" or "SKU 2cs" / "SKU 3 packs":
// first token is the SKU, then an optional quantity (default 1) and unit
// (default pieces). lib/quick-order.ts reads it; sizes come from the product.
export default function QuickOrder() {
  const { addItem } = useCart()

  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ added: number; lines: number; notFound: string[]; outOfStock: string[]; problems: string[] } | null>(null)

  async function submit() {
    const parsed = parseQuickOrderText(text)
    if (parsed.length === 0) return
    setBusy(true)
    setResult(null)
    try {
      const problems = parsed.filter((p) => p.error).map((p) => `${p.sku}: ${p.error}`)
      const readable = parsed.filter((p) => !p.error)
      const skus = [...new Set(readable.map((p) => p.sku))]
      const res = await fetch('/api/products/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skus }),
      })
      const data = await res.json()
      const bySku = new Map<string, LookupProduct>((data.products ?? []).map((p: LookupProduct) => [p.sku, p]))

      let added = 0
      const notFound: string[] = []
      const outOfStock: string[] = []
      for (const { sku, qty, unit } of readable) {
        const p = bySku.get(sku)
        if (!p) {
          notFound.push(sku)
          continue
        }
        const line = resolveQuickOrderLine(p.sku, p.name, qty, unit)
        if ('error' in line) {
          problems.push(line.error)
          continue
        }
        // Sold out still goes on the quote as a backorder, same as
        // AddToCartButton; listed so the buyer knows. Stock is in pieces.
        if (p.stock_qty !== undefined && p.stock_qty < line.pieces) outOfStock.push(sku)
        addItem(
          { productId: p.id, sku: p.sku, name: p.name, priceCents: p.price_cents ?? 0, imageUrl: p.image_url, unit: line.unit, unitSize: line.unitSize },
          line.pieces,
        )
        added++
      }
      setResult({ added, lines: parsed.length, notFound, outOfStock, problems })
    } catch {
      setResult({ added: 0, lines: parsed.length, notFound: [], outOfStock: [], problems: [] })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* ── CSV Upload ── */}
      <CsvUploadPanel addItem={addItem} />

      {/* ── Manual SKU entry ── */}
      <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <label htmlFor="quick-order-skus" className="mb-1 block text-sm font-medium text-gray-700">SKUs</label>
        <p id="quick-order-skus-help" className="mb-2 text-xs text-gray-500">
          One per line. Add a quantity after the SKU (e.g. <span className="font-mono">ABC-123 24</span>), defaults to 1 piece.
          Order by the pack or case with <span className="font-mono">pk</span> or <span className="font-mono">cs</span>
          {' '}(e.g. <span className="font-mono">ABC-123 2cs</span>).
        </p>
        <textarea
          id="quick-order-skus"
          aria-describedby="quick-order-skus-help"
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={8}
          placeholder={'ABC-123 24\nDEF-456 2cs\nGHI-789 3pk'}
          className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
        />

        <div className="mt-3 flex items-center gap-3">
          <button
            type="button"
            onClick={submit}
            disabled={busy || text.trim().length === 0}
            className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
          >
            {busy ? 'Adding…' : 'Add all to cart'}
          </button>
          {result && result.added > 0 && (
            <Link href="/cart" className="text-sm font-medium text-red-600 hover:text-red-700">
              View cart →
            </Link>
          )}
        </div>

        {result && (
          <div className="mt-4 space-y-2 text-sm" role="status">
            {result.added > 0 ? (
              <p className="rounded-md bg-green-50 px-3 py-2 text-green-700">
                Added {result.added} line{result.added === 1 ? '' : 's'} to your cart.
              </p>
            ) : (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-700">
                Nothing was added — check the lines below.
              </p>
            )}
            {result.problems.length > 0 && (
              <ul className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                {result.problems.map((p) => <li key={p}>Not added: {p}</li>)}
              </ul>
            )}
            {result.notFound.length > 0 && (
              <p className="rounded-md bg-red-50 px-3 py-2 text-red-700">
                Not found ({result.notFound.length}):{' '}
                <span className="font-mono">{result.notFound.join(', ')}</span>
              </p>
            )}
            {result.outOfStock.length > 0 && (
              <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-700">
                Added, but more than we have in stock, so backordered ({result.outOfStock.length}):{' '}
                <span className="font-mono">{result.outOfStock.join(', ')}</span>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
