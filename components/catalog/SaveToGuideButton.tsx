'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { hasAuthCookie } from '@/lib/auth-session'

interface Props {
  items: { product_id: string; qty: number; unit?: 'pc' | 'pack' | 'case' }[]
  label?: string
}

// "Save to my order guide" (migration 0100). Product pages are cached and
// can't know who's signed in, so the button only appears for visitors with a
// session cookie (lib/auth-session.ts); the API checks the real session.
export default function SaveToGuideButton({ items, label = 'Save to my order guide' }: Props) {
  const [signedIn, setSignedIn] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'error' | 'unavailable'>('idle')
  const [error, setError] = useState('')

  // Checked after mount: the cookie only exists in the browser.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setSignedIn(hasAuthCookie()) }, [])

  if (!signedIn || state === 'unavailable' || items.length === 0) return null

  async function save() {
    setState('busy'); setError('')
    try {
      const res = await fetch('/api/account/order-guide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }) })
      const json = await res.json().catch(() => ({}))
      if (res.status === 503) return setState('unavailable')
      if (!res.ok) throw new Error(json.error || 'Could not save.')
      setState('saved')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
      setState('error')
    }
  }

  return (
    <div className="mt-2 text-sm">
      {state === 'saved' ? (
        <p role="status" className="text-green-700">
          Saved. <Link href="/account/order-guide" className="font-medium underline">View my order guide</Link>
        </p>
      ) : (
        <button
          type="button"
          onClick={save}
          disabled={state === 'busy'}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          {state === 'busy' ? 'Saving…' : label}
        </button>
      )}
      {state === 'error' && <p role="alert" className="mt-1 text-red-700">{error}</p>}
    </div>
  )
}
