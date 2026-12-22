'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

// "Match received containers" on /admin/purchase-orders: re-runs the
// receiving -> purchase order matching (lib/po-receiving.ts). Safe to press
// any time: a container line is never credited twice.

export default function MatchContainersButton() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)

  async function run() {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch('/admin/api/purchase-orders/match', { method: 'POST' })
      const err = await readApiError(res, 'Could not match containers.')
      if (err) return setMessage({ text: err, ok: false })
      const r = (await res.json()) as { shipments: number; receipts: number; pieces: number; orders: string[] }
      setMessage({
        text: r.receipts
          ? `Credited ${r.pieces.toLocaleString('en-US')} pieces to ${r.orders.join(', ')}.`
          : `Nothing new: ${r.shipments} container${r.shipments === 1 ? '' : 's'} checked.`,
        ok: true,
      })
      router.refresh()
    } catch {
      setMessage({ text: 'Network error. Try again.', ok: false })
    } finally {
      setBusy(false)
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={run} disabled={busy} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50">
        {busy ? 'Matching…' : 'Match received containers'}
      </button>
      {message && <span role="status" className={`text-sm ${message.ok ? 'text-green-800' : 'text-red-700'}`}>{message.text}</span>}
    </span>
  )
}
