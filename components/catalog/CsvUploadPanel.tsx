'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { parseQuickOrderCsv, resolveQuickOrderLine } from '@/lib/quick-order'
import type { OrderUnit } from '@/lib/order-units'

interface LookupProduct {
  id: string
  sku: string
  name: string
  /** null while prices are for approved customers only (migration 0093). */
  price_cents: number | null
  image_url: string | null
  /** Absent while stock is hidden from customers: the row is added like any other. */
  stock_qty?: number
}

type CsvRow = {
  sku: string
  /** How many of `unit` the row asked for. */
  qty: number
  unit: OrderUnit
  status: 'pending' | 'valid' | 'invalid' | 'outOfStock' | 'unit'
  productName?: string
  /** "2 cases (240 pcs)" once the product is known. */
  label?: string
  /** Why the row can't be added (unknown unit, or a unit the product isn't sold by). */
  message?: string
}

interface AddItemFn {
  (item: { productId: string; sku: string; name: string; priceCents: number; imageUrl: string | null; unit?: OrderUnit; unitSize?: number }, qty: number): void
}

interface CsvUploadPanelProps {
  addItem: AddItemFn
}

export default function CsvUploadPanel({ addItem }: CsvUploadPanelProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [csvRows, setCsvRows] = useState<CsvRow[]>([])
  const [csvChecking, setCsvChecking] = useState(false)
  const [csvBusy, setCsvBusy] = useState(false)
  const [dragOver, setDragOver] = useState(false)

  async function processCsvFile(file: File) {
    const text = await file.text()
    // "SKU, Qty[, Unit]" (lib/quick-order.ts); the unit can also be glued to the qty.
    const parsed = parseQuickOrderCsv(text).slice(0, 50) // cap at 50 rows
    if (parsed.length === 0) return

    const rows: CsvRow[] = parsed.map((p) => ({ sku: p.sku, qty: p.qty, unit: p.unit, status: 'pending' }))
    setCsvRows(rows)
    setCsvChecking(true)

    try {
      const skus = [...new Set(parsed.map((p) => p.sku))]
      const res = await fetch('/api/products/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skus }),
      })
      const data = await res.json()
      const bySku = new Map<string, LookupProduct>((data.products ?? []).map((p: LookupProduct) => [p.sku, p]))

      setCsvRows(
        parsed.map((p): CsvRow => {
          const row: CsvRow = { sku: p.sku, qty: p.qty, unit: p.unit, status: 'pending' }
          if (p.error) return { ...row, status: 'unit', message: p.error }
          const match = bySku.get(p.sku)
          if (!match) return { ...row, status: 'invalid' }
          // A unit the product isn't sold by is refused, never guessed.
          const line = resolveQuickOrderLine(match.sku, match.name, p.qty, p.unit)
          if ('error' in line) return { ...row, status: 'unit', productName: match.name, message: line.error }
          // Same threshold as AddToCartButton — never add what the normal
          // per-product flow would block.
          if (match.stock_qty !== undefined && match.stock_qty <= 0) return { ...row, status: 'outOfStock', productName: match.name, label: line.label }
          return { ...row, status: 'valid', productName: match.name, label: line.label }
        }),
      )
    } catch {
      setCsvRows(parsed.map((p) => ({ sku: p.sku, qty: p.qty, unit: p.unit, status: 'invalid' })))
    } finally {
      setCsvChecking(false)
    }
  }

  function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (file) processCsvFile(file)
    e.target.value = ''
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files?.[0]
    if (file) processCsvFile(file)
  }

  async function addCsvToCart() {
    const validRows = csvRows.filter((r) => r.status === 'valid')
    if (validRows.length === 0) return
    setCsvBusy(true)
    try {
      const skus = [...new Set(validRows.map((r) => r.sku))]
      const res = await fetch('/api/products/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skus }),
      })
      const data = await res.json()
      const bySku = new Map<string, LookupProduct>((data.products ?? []).map((p: LookupProduct) => [p.sku, p]))
      for (const { sku, qty, unit } of validRows) {
        const p = bySku.get(sku)
        if (!p) continue
        const line = resolveQuickOrderLine(p.sku, p.name, qty, unit)
        if ('error' in line) continue
        // Pieces + the unit, exactly like AddToCartButton.
        addItem(
          { productId: p.id, sku: p.sku, name: p.name, priceCents: p.price_cents ?? 0, imageUrl: p.image_url, unit: line.unit, unitSize: line.unitSize },
          line.pieces,
        )
      }
    } finally {
      setCsvBusy(false)
    }
  }

  const validCount = csvRows.filter((r) => r.status === 'valid').length
  const invalidCount = csvRows.filter((r) => r.status === 'invalid').length
  const outOfStockCount = csvRows.filter((r) => r.status === 'outOfStock').length
  const unitCount = csvRows.filter((r) => r.status === 'unit').length

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 className="mb-3 text-sm font-semibold text-gray-700">Upload CSV</h2>

      <div
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            fileInputRef.current?.click()
          }
        }}
        onDrop={handleDrop}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
        onDragLeave={() => setDragOver(false)}
        onClick={() => fileInputRef.current?.click()}
        className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500 ${
          dragOver ? 'border-red-400 bg-red-50' : 'border-gray-300 hover:border-red-400'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv"
          className="hidden"
          onChange={handleFile}
        />
        <p className="text-sm text-gray-500">
          Drop a CSV file here or{' '}
          <span className="text-red-600 underline">browse</span>
        </p>
        <p className="text-xs text-gray-500 mt-1">Format: SKU, Qty, Unit (one per row, max 50). Unit is optional: pc, pk or cs (or with the qty, e.g. 2cs).</p>
      </div>

      {csvChecking && (
        <p className="mt-3 text-sm text-gray-500 animate-pulse">Checking SKUs…</p>
      )}

      {csvRows.length > 0 && !csvChecking && (
        <div className="mt-4">
          <div className="overflow-x-auto rounded-lg border border-gray-200">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">SKU</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Qty</th>
                  <th className="px-3 py-2 text-left font-medium text-gray-600">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 bg-white">
                {csvRows.map((row, i) => (
                  <tr key={i}>
                    <td className="px-3 py-2 font-mono text-gray-900">{row.sku}</td>
                    <td className="px-3 py-2 text-gray-700">{row.label ?? (row.unit === 'pc' ? row.qty : `${row.qty} ${row.unit}`)}</td>
                    <td className="px-3 py-2">
                      {row.status === 'valid' ? (
                        <span className="text-green-700">{row.productName}</span>
                      ) : row.status === 'outOfStock' ? (
                        <span className="text-amber-600">Out of stock — {row.productName}</span>
                      ) : row.status === 'unit' ? (
                        <span className="text-red-600">Not added: {row.message}</span>
                      ) : row.status === 'invalid' ? (
                        <span className="text-red-600">Not found</span>
                      ) : (
                        <span className="text-gray-500">Pending</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={addCsvToCart}
              disabled={csvBusy || validCount === 0}
              className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {csvBusy
                ? 'Adding…'
                : `Add ${validCount} valid item${validCount === 1 ? '' : 's'} to cart`}
            </button>
            {validCount > 0 && !csvBusy && (
              <Link href="/cart" className="text-sm font-medium text-red-600 hover:text-red-700">
                View cart →
              </Link>
            )}
            {invalidCount > 0 && (
              <span className="text-sm text-red-600">
                {invalidCount} SKU{invalidCount === 1 ? '' : 's'} not found
              </span>
            )}
            {unitCount > 0 && (
              <span className="text-sm text-red-600">
                {unitCount} with a unit it isn&apos;t sold by, not added
              </span>
            )}
            {outOfStockCount > 0 && (
              <span className="text-sm text-amber-600">
                {outOfStockCount} out of stock, not added
              </span>
            )}
            <button
              type="button"
              onClick={() => setCsvRows([])}
              className="ml-auto text-sm text-gray-500 hover:text-gray-600 underline"
            >
              Clear
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
