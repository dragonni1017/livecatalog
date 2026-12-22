'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

// "Start" on /admin/count/plan: opens a normal count (phone screen, review,
// apply) for one planned session's products. Nothing reaches Erply until
// that count is applied.

export default function StartSessionButton({ label, productIds }: { label: string; productIds: string[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function start() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/admin/api/stock-count', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ productIds, label }) })
      const err = await readApiError(res, 'Could not start the count.')
      if (err) { setBusy(false); return setError(err) }
      const { id } = (await res.json()) as { id: string }
      router.push(`/admin/count/${id}`)
      // Success: stay busy while the next page opens.
    } catch {
      setError('Network error. Please try again.')
      setBusy(false)
    }
  }

  return (
    <span className="inline-flex flex-col items-end gap-1">
      <button type="button" onClick={start} disabled={busy} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
        {busy ? 'Starting…' : 'Start'}<span className="sr-only"> {label}</span>
      </button>
      {error && <span role="alert" className="max-w-xs text-right text-xs text-red-700">{error}</span>}
    </span>
  )
}
