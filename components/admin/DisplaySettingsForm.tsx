'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { DisplaySettings } from '@/lib/display-settings'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'

interface Row {
  label: string
  listingField: keyof DisplaySettings
  detailField: keyof DisplaySettings
}

const ROWS: Row[] = [
  { label: 'Price', listingField: 'show_price_listing', detailField: 'show_price_detail' },
  { label: 'Stock badge / quantity', listingField: 'show_stock_listing', detailField: 'show_stock_detail' },
  { label: 'SKU / barcode', listingField: 'show_sku_barcode_listing', detailField: 'show_sku_barcode_detail' },
  { label: 'Category label', listingField: 'show_category_listing', detailField: 'show_category_detail' },
  { label: 'Pack size / case info', listingField: 'show_pack_info_listing', detailField: 'show_pack_info_detail' },
]

interface Props {
  initialSettings: DisplaySettings
}

export default function DisplaySettingsForm({ initialSettings }: Props) {
  const router = useRouter()
  const [settings, setSettings] = useState(initialSettings)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ message: string; ok: boolean } | null>(null)
  // Sent only once changed, so saving the other toggles still works before
  // migration 0093 adds the column.
  const [gateTouched, setGateTouched] = useState(false)

  function toggle(field: keyof DisplaySettings) {
    setSettings((prev) => ({ ...prev, [field]: !prev[field] }))
    setResult(null)
  }

  async function save() {
    setSaving(true)
    setResult(null)
    try {
      const res = await fetch('/admin/api/display-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(gateTouched ? settings : { ...settings, prices_require_tier: undefined }),
      })
      const err = await readApiError(res, 'Save failed.')
      if (err) {
        setResult({ message: err, ok: false })
        return
      }
      setResult({ message: 'Saved.', ok: true })
      router.refresh()
    } catch {
      setResult({ message: TRANSPORT_ERROR, ok: false })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-xl bg-white border border-gray-200 overflow-hidden">
      <table className="w-full text-sm text-left">
        <thead className="bg-gray-50 border-b border-gray-200">
          <tr>
            <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide">Element</th>
            <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide text-center">Main pages</th>
            <th className="px-4 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide text-center">Product pages</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {ROWS.map((row) => (
            <tr key={row.label}>
              <td className="px-4 py-3 text-gray-800">
                {row.label}
                {row.listingField === 'show_stock_listing' && (
                  <span className="mt-0.5 block max-w-xs text-xs text-gray-500">
                    Both off = customers see no stock anywhere (no filter, sold-out or backorder messages). Reps and admins still see it.
                  </span>
                )}
              </td>
              <td className="px-4 py-3 text-center">
                <input
                  type="checkbox"
                  checked={settings[row.listingField]}
                  onChange={() => toggle(row.listingField)}
                  className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                  aria-label={`${row.label} on main pages`}
                />
              </td>
              <td className="px-4 py-3 text-center">
                <input
                  type="checkbox"
                  checked={settings[row.detailField]}
                  onChange={() => toggle(row.detailField)}
                  className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                  aria-label={`${row.label} on product pages`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="border-t border-gray-100 px-4 py-4">
        <div className="flex items-start gap-3 text-sm text-gray-800">
          <input
            id="prices-require-tier"
            type="checkbox"
            checked={settings.prices_require_tier}
            onChange={() => { setGateTouched(true); toggle('prices_require_tier') }}
            className="mt-0.5 h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
            aria-describedby="prices-require-tier-help"
          />
          <div>
            <label htmlFor="prices-require-tier" className="font-medium">Show prices only to approved customers</label>
            <span id="prices-require-tier-help" className="mt-1 block text-xs text-gray-600">
              When on, prices are shown only to signed-in customers whose profile has a price tier (on Customer
              profiles), and to reps and admins. Everyone else sees &ldquo;Sign in for pricing&rdquo; and can still
              send a quote request, without prices in the cart, emails or their order page. Prices also leave the
              page source, the search API and Google&apos;s product data. Takes effect as soon as you save.
              The Price rows above still decide where prices appear at all: tick them too, or approved
              customers won&apos;t see prices on those pages either.
            </span>
            {settings.prices_require_tier && (!settings.show_price_listing || !settings.show_price_detail) && (
              <span className="mt-2 block rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-800" role="status">
                Price is switched off above for {!settings.show_price_listing && !settings.show_price_detail ? 'main and product pages' : !settings.show_price_listing ? 'main pages' : 'product pages'}, so
                approved customers won&apos;t see prices there. Tick Price to show them to approved customers only.
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3 border-t border-gray-100 px-4 py-3">
        {result && (
          <span className={`text-sm ${result.ok ? 'text-green-700' : 'text-red-600'}`}>{result.message}</span>
        )}
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}
