'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { readApiError } from '@/lib/admin-fetch'

// "Create draft order" on /admin/reorder: the tables stay server-rendered;
// this reads the ticked boxes (name="pick", value "<productId>:<cases>") from
// the form and makes a draft purchase order (/admin/api/purchase-orders).

export default function CreateDraftOrderButton({ formId }: { formId: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function create() {
    const form = document.getElementById(formId) as HTMLFormElement | null
    const picks = form ? [...form.querySelectorAll<HTMLInputElement>('input[name="pick"]:checked')].map((i) => i.value) : []
    if (picks.length === 0) return setError('Tick at least one product first.')
    const items = picks.map((v) => {
      const at = v.lastIndexOf(':')
      return { productId: v.slice(0, at), cases: Number(v.slice(at + 1)) || 0 }
    })
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/admin/api/purchase-orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) })
      const err = await readApiError(res, 'Could not create the order.')
      if (err) { setBusy(false); return setError(err) }
      const { id } = (await res.json()) as { id: string }
      router.push(`/admin/purchase-orders/${id}`)
      // Success: stay busy while the next page opens.
    } catch {
      setError('Network error. Try again.')
      setBusy(false)
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={create} disabled={busy} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
        {busy ? 'Creating…' : 'Create draft order from ticked'}
      </button>
      {error && <span role="alert" className="text-sm text-red-700">{error}</span>}
    </span>
  )
}
