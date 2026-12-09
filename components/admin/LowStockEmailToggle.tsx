'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError, TRANSPORT_ERROR } from '@/lib/admin-fetch'

// Low-stock reorder email on /admin/products (lib/alert-settings.ts): on/off
// (saves on click), and under "Settings" the default threshold and who gets
// it (migration 0114). Empty fields fall back to the env vars
// (REORDER_THRESHOLD, REORDER_ALERT_TO). Per-product thresholds stay in the
// table's Threshold column and win over the default.
export interface LowStockPanelSettings {
  enabled: boolean
  threshold: number
  thresholdFromAdmin: boolean
  recipients: string[]
  recipientsFromAdmin: boolean
  editable: boolean
}

export default function LowStockEmailToggle({ settings, smtpSet = true }: { settings: LowStockPanelSettings; smtpSet?: boolean }) {
  const router = useRouter()
  const [enabled, setEnabled] = useState(settings.enabled)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [threshold, setThreshold] = useState(settings.thresholdFromAdmin ? String(settings.threshold) : '')
  const [recipients, setRecipients] = useState(settings.recipientsFromAdmin ? settings.recipients.join(', ') : '')
  const [saved, setSaved] = useState<string | null>(null)

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const res = await fetch('/admin/api/alert-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const err = await readApiError(res, 'Save failed.')
      if (err) {
        setError(err)
        return false
      }
      router.refresh()
      return true
    } catch {
      setError(TRANSPORT_ERROR)
      return false
    } finally {
      setSaving(false)
    }
  }

  async function toggle() {
    const next = !enabled
    if (await patch({ low_stock_email_enabled: next })) setEnabled(next)
  }

  async function saveDefaults(e: React.FormEvent) {
    e.preventDefault()
    if (await patch({ low_stock_threshold: threshold.trim() === '' ? null : threshold.trim(), low_stock_recipients: recipients.trim() || null })) {
      setSaved('Saved.')
    }
  }

  const nobody = settings.recipients.length === 0
  return (
    <span className="inline-flex flex-col gap-2 rounded-lg bg-white border border-gray-200 px-4 py-2 text-gray-700">
      <span className="inline-flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={enabled}
            disabled={saving}
            onChange={toggle}
            className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
          />
          Low-stock email {enabled ? 'on' : 'off'}
        </label>
        <span className="text-xs text-gray-600">
          at {settings.threshold} or fewer{!settings.thresholdFromAdmin ? ' (default)' : ''}
          {nobody ? '' : ` → ${settings.recipients.join(', ')}`}
        </span>
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="text-xs text-red-700 underline">
          Settings
        </button>
      </span>
      {!smtpSet ? (
        <span className="text-xs text-amber-700">(email sending isn&apos;t set up in Vercel, so nothing is sent)</span>
      ) : nobody ? (
        <span className="text-xs text-amber-700">(nobody to send to: add an address under Settings)</span>
      ) : (
        !enabled && <span className="text-xs text-gray-500">(low stock still shows here)</span>
      )}
      {open && (
        <form onSubmit={saveDefaults} className="mt-1 grid gap-2 border-t border-gray-100 pt-2 text-sm sm:grid-cols-[auto_1fr] sm:items-center">
          {!settings.editable ? (
            <p className="text-xs text-amber-700 sm:col-span-2">Run migration 0114_low_stock_settings.sql in the Supabase SQL editor to change these here.</p>
          ) : (
            <>
              <label htmlFor="ls-threshold" className="text-xs font-medium text-gray-600">Default threshold</label>
              <input
                id="ls-threshold"
                type="number"
                min={0}
                max={100000}
                inputMode="numeric"
                value={threshold}
                onChange={(e) => setThreshold(e.target.value)}
                placeholder={`${settings.thresholdFromAdmin ? '' : settings.threshold} (from Vercel)`}
                className="w-40 rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-900"
              />
              <label htmlFor="ls-recipients" className="text-xs font-medium text-gray-600">Send to</label>
              <input
                id="ls-recipients"
                type="text"
                value={recipients}
                onChange={(e) => setRecipients(e.target.value)}
                placeholder={settings.recipientsFromAdmin || nobody ? 'name@ly-usa.com, other@ly-usa.com' : `${settings.recipients.join(', ')} (from Vercel)`}
                className="w-full min-w-64 rounded-md border border-gray-300 px-2 py-1 text-sm text-gray-900"
              />
              <p className="text-xs text-gray-600 sm:col-span-2">
                Leave a field empty to use the Vercel setting. A product&apos;s own threshold (Threshold column) wins over the default. Up to 5 addresses.
              </p>
              <div className="sm:col-span-2">
                <button type="submit" disabled={saving} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <span role="status" aria-live="polite" className="ml-2 text-xs text-green-700">{saved ?? ''}</span>
              </div>
            </>
          )}
        </form>
      )}
      {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
    </span>
  )
}
