'use client'

import { useSyncExternalStore, useState } from 'react'
import type { ShareState } from '@/lib/quotes-shared'

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/**
 * /saved-orders, reps and admins: share a saved order with the customer as a
 * quote link (POST /api/saved-orders/[id]/share), and see their answer.
 */
export default function QuoteShare({ id, label, initial }: { id: string; label: string; initial: ShareState | null }) {
  const [state, setState] = useState<ShareState | null>(initial)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  // The live site's address on the server, this site's in the browser (same in production).
  const origin = useSyncExternalStore(() => () => {}, () => window.location.origin, () => 'https://lyusa.app')
  const url = state?.token ? `${origin}/quote/${state.token}` : null

  async function act(action: 'share' | 'stop') {
    setBusy(true)
    setNote(null)
    try {
      const res = await fetch(`/api/saved-orders/${id}/share`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNote({ ok: false, text: data.error ?? 'Couldn’t save. Please try again.' })
        return
      }
      if (action === 'stop') {
        setState((s) => (s ? { ...s, token: null } : s))
        setNote({ ok: true, text: 'Link turned off.' })
      } else {
        const token = String(data.url).split('/').pop() ?? null
        setState({ token, sharedAt: data.sharedAt, response: null, respondedAt: null, message: null })
        setNote({ ok: true, text: state?.token ? 'Prices updated on the same link.' : 'Link ready: copy it and send it to the customer.' })
      }
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    if (!url) return
    try {
      await navigator.clipboard.writeText(url)
      setNote({ ok: true, text: 'Link copied.' })
    } catch {
      setNote({ ok: false, text: 'Couldn’t copy: select the link and copy it.' })
    }
  }

  const btn = 'rounded-md border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50'
  return (
    <div className="w-full rounded-lg bg-gray-50 px-3 py-2 text-sm">
      {state?.response && state.respondedAt && (
        <p className={`mb-1 font-medium ${state.response === 'approved' ? 'text-green-800' : 'text-amber-900'}`}>
          {state.response === 'approved' ? `Customer approved ${day(state.respondedAt)}: Resume and place it.` : `Customer asked for changes ${day(state.respondedAt)}.`}
          {state.message && <span className="block whitespace-pre-line font-normal text-gray-700">&ldquo;{state.message}&rdquo;</span>}
        </p>
      )}
      {url ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-600">Quote link{state?.sharedAt ? ` (prices of ${day(state.sharedAt)})` : ''}:</span>
          <input readOnly value={url} aria-label={`Quote link for ${label}`} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded border border-gray-300 bg-white px-2 py-1 font-mono text-xs text-gray-800" />
          <button type="button" onClick={copy} className={btn}>Copy</button>
          <a href={url} target="_blank" rel="noreferrer" className={btn}>Open</a>
          <button type="button" disabled={busy} onClick={() => act('share')} className={btn}>Update prices</button>
          <button type="button" disabled={busy} onClick={() => act('stop')} className={btn}>Turn off link</button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={() => act('share')} className={btn}>{busy ? 'Pricing…' : 'Share quote with customer'}</button>
          <span className="text-xs text-gray-600">A private link the customer can print and approve; you still place the order.</span>
        </div>
      )}
      {note && <p role="status" className={`mt-1 text-xs ${note.ok ? 'text-green-800' : 'text-red-700'}`}>{note.text}</p>}
    </div>
  )
}
