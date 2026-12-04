'use client'

import { useState, useId } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'

// The "SKU & barcode" part of the product edit dialog. Saved on its own
// (app/admin/api/products/identifiers): it writes Erply, the master, before
// the catalog, so it isn't part of the dialog's main Save.
export default function SkuBarcodeEditor({ id, sku, barcode }: { id: string; sku: string | null; barcode: string | null }) {
  const router = useRouter()
  const fid = useId()
  const [newSku, setNewSku] = useState(sku ?? '')
  const [newBarcode, setNewBarcode] = useState(barcode ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const skuChanged = newSku.trim() !== (sku ?? '')
  const barcodeChanged = newBarcode.replace(/\D/g, '') !== (barcode ?? '')

  async function save() {
    if (barcodeChanged && barcode && !window.confirm(`Change the barcode ${barcode} to ${newBarcode.replace(/\D/g, '')}?\n\nIt changes in Erply, the catalog and ly-usa.com. Labels already printed with the old barcode stop scanning to this product.`)) return
    if (skuChanged && !window.confirm(`Change the SKU ${sku} to ${newSku.trim()}?\n\nIt changes in Erply, the catalog and ly-usa.com. QuickBooks is NOT changed: rename the item there too.`)) return
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      const res = await fetch('/admin/api/products/identifiers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...(skuChanged ? { sku: newSku } : {}), ...(barcodeChanged ? { barcode: newBarcode } : {}) }),
      })
      const err = await readApiError(res, 'Save failed.')
      if (err) return setError(err)
      const json = (await res.json().catch(() => ({}))) as { warning?: string }
      setDone(json.warning ? `Saved. ${json.warning}` : 'Saved in Erply and the catalog.')
      router.refresh()
    } catch {
      setError(TRANSPORT_ERROR)
    } finally {
      setBusy(false)
    }
  }

  const input = 'w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500'
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
      <p className="mb-2 text-xs font-medium text-gray-600">SKU &amp; barcode <span className="font-normal text-gray-500">(saved separately; changes Erply too)</span></p>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor={`${fid}-sku`} className="mb-1 block text-xs text-gray-500">SKU</label>
          <input id={`${fid}-sku`} value={newSku} onChange={(e) => setNewSku(e.target.value)} disabled={busy} className={input} />
        </div>
        <div>
          <label htmlFor={`${fid}-barcode`} className="mb-1 block text-xs text-gray-500">Barcode</label>
          <input id={`${fid}-barcode`} value={newBarcode} onChange={(e) => setNewBarcode(e.target.value)} disabled={busy} inputMode="numeric" placeholder="none" className={input} />
        </div>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={busy || (!skuChanged && !barcodeChanged)}
          className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-700 disabled:opacity-40"
        >
          {busy ? 'Saving…' : 'Save SKU & barcode'}
        </button>
        {error && <span className="text-xs text-red-600">{error}</span>}
        {done && <span className="text-xs text-green-700">{done}</span>}
      </div>
    </div>
  )
}
