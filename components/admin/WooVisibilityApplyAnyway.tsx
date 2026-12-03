'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

// "Apply anyway" on a refused WordPress show/hide run (/admin/sync). The caps
// refuse a big change on purpose; this is the owner saying the numbers are
// expected (e.g. after showing a batch on /admin/cleanup). POST
// /admin/api/woo-visibility, which still refuses a plan bigger than these.

export default function WooVisibilityApplyAnyway({ publish, draft }: { publish: number; draft: number }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function apply() {
    const parts = [publish ? `publish ${publish}` : '', draft ? `set ${draft} to draft` : ''].filter(Boolean).join(' and ')
    if (!confirm(`On ly-usa.com, ${parts} products, to match this catalog?`)) return
    setBusy(true)
    setMsg(null)
    try {
      const res = await fetch('/admin/api/woo-visibility', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publish, draft }),
      })
      const data = await res.json().catch(() => ({}))
      if (data.refused) setMsg(`Refused again: ${data.refused}. The store changed since; check the new row.`)
      else if (!res.ok || data.ok === false) setMsg(data.error ?? (data.failures?.length ? `${data.failures.length} failed` : `Failed (${res.status})`))
      else setMsg(data.mode === 'dry' ? 'Dry run only (WOO_VISIBILITY_MODE is not apply).' : `Done: drafted ${data.drafted ?? 0}, published ${data.published ?? 0}.`)
      router.refresh()
    } catch {
      setMsg('Network error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={apply}
        disabled={busy}
        className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-700 disabled:opacity-50"
      >
        {busy ? 'Applying…' : 'Apply anyway'}
      </button>
      {msg && <div className="mt-1 text-xs text-gray-600">{msg}</div>}
    </div>
  )
}
