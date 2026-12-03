'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

// Run now on /admin/erply-readiness: the weekly check, on demand (1-2 minutes).
export default function RunReadinessButton() {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/erply-readiness', { method: 'POST' })
      const err = await readApiError(res.clone(), 'The check failed.')
      setMsg(err ?? 'Done.')
      router.refresh()
    } catch {
      setMsg('Network error. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="text-right">
      <button type="button" onClick={run} disabled={busy} className="rounded-lg bg-gray-900 px-3 py-1.5 text-sm font-semibold text-white hover:bg-gray-700 disabled:opacity-50">
        {busy ? 'Checking Erply (1–2 min)…' : 'Run now'}
      </button>
      {msg && <p className="mt-1 text-xs text-gray-600">{msg}</p>}
    </div>
  )
}
