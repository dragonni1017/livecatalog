'use client'

import { useEffect, useId, useState } from 'react'
import Link from 'next/link'
import { hasAuthCookie } from '@/lib/auth-session'
import { TIER_COOKIE } from '@/lib/rep-tier-shared'
import {
  LS_RESUME_KEY, LS_WORKING_ON_KEY, payloadFromCart, SAVED_ORDER_LABEL_MAX, type ResumePayload, type SavedOrderRole,
} from '@/lib/saved-orders'
import type { CartItem, CheckoutContact } from '@/lib/types'

// "Save order" on the cart (migration 0102, lib/saved-orders.ts): parks the
// cart plus the whole checkout form on the server so it can be resumed later
// from /saved-orders, on any device. Signed-in only.
//
// mode tells the cart which controls to show:
//   'checking'    still asking the server
//   'server'      saved orders work: this component is the save UI
//   'guest'       not signed in: a "Sign in to save" hint; browser drafts stay
//   'unavailable' migration 0102 not applied (503) or the call failed: the
//                 cart keeps its old browser-only drafts, exactly as before
export type SavedMode = 'checking' | 'server' | 'guest' | 'unavailable'
export interface WorkingOn { id: string; label: string; customerEmail?: string | null }

const LS_DRAFTS_KEY = 'lyu_drafts'
const LS_DRAFTS_OFFER_KEY = 'lyu_drafts_move_offered'

function readTierCookie(): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${TIER_COOKIE}=([^;]*)`))
  return m ? decodeURIComponent(m[1]) : null
}

export function readWorkingOn(): WorkingOn | null {
  try {
    const raw = window.localStorage.getItem(LS_WORKING_ON_KEY)
    const w = raw ? (JSON.parse(raw) as WorkingOn) : null
    return w && typeof w.id === 'string' && typeof w.label === 'string' ? w : null
  } catch {
    return null
  }
}
export function writeWorkingOn(w: WorkingOn | null) {
  try {
    if (w) window.localStorage.setItem(LS_WORKING_ON_KEY, JSON.stringify(w))
    else window.localStorage.removeItem(LS_WORKING_ON_KEY)
  } catch {
    /* localStorage unavailable */
  }
}

/**
 * Saves the cart as it stands before something replaces it (Resume on
 * /saved-orders, a rep's "Start an order"): updates the saved order being
 * worked on, or saves a new one named after the time.
 */
export async function saveCartForLater(items: CartItem[], role: SavedOrderRole): Promise<{ ok: true } | { ok: false; error: string }> {
  let stored: ResumePayload | null = null
  try {
    const raw = window.localStorage.getItem(LS_RESUME_KEY)
    stored = raw ? (JSON.parse(raw) as ResumePayload) : null
  } catch {
    /* localStorage unavailable */
  }
  const workingOn = readWorkingOn()
  const current = workingOn && stored?.id === workingOn.id ? stored : null
  const body = payloadFromCart(items, {
    label: current?.label ?? `Cart saved ${new Date().toLocaleString()}`,
    customerEmail: current?.customerEmail ?? '',
    contact: current ? { ...current.contact, notes: current.notes ?? '', poNumber: current.poNumber ?? '' } : {},
    requiredShipDate: current?.requiredShipDate ?? '',
    promoCode: current?.promoCode ?? null,
    tierCode: role === 'rep' ? readTierCookie() : null,
  })
  const res = await fetch(current ? `/api/saved-orders/${current.id}` : '/api/saved-orders', {
    method: current ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (res?.ok) return { ok: true }
  const data = res ? await res.json().catch(() => ({})) : {}
  return { ok: false, error: data.error ?? 'Could not save the current cart, so nothing was changed.' }
}

export default function SavedOrderControls({
  items,
  form,
  workingOn,
  onWorkingOn,
  mode,
  onMode,
  onDraftsMoved,
  onRole,
}: {
  items: CartItem[]
  /** The checkout form as it stands, read when saving. */
  form: () => { contact: CheckoutContact; requiredShipDate: string; promoCode: string | null }
  workingOn: WorkingOn | null
  onWorkingOn: (w: WorkingOn | null) => void
  mode: SavedMode
  onMode: (m: SavedMode) => void
  onDraftsMoved: () => void
  /** Who is signed in, once known (the cart shows the rep-only fields to reps and admin). */
  onRole?: (r: SavedOrderRole) => void
}) {
  const ids = useId()
  const [role, setRole] = useState<SavedOrderRole>('customer')
  const [openCount, setOpenCount] = useState(0)
  const [editing, setEditing] = useState(false)
  const [label, setLabel] = useState('')
  const [customerEmail, setCustomerEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [draftCount, setDraftCount] = useState(0)

  useEffect(() => {
    if (!hasAuthCookie()) {
      onMode('guest')
      return
    }
    let cancelled = false
    fetch('/api/saved-orders')
      .then(async (res) => {
        if (cancelled) return
        if (res.status === 401) return onMode('guest')
        if (!res.ok) return onMode('unavailable')
        const data = (await res.json()) as { orders: unknown[]; role: SavedOrderRole }
        if (cancelled) return
        setRole(data.role)
        onRole?.(data.role)
        setOpenCount(data.orders.length)
        onMode('server')
        try {
          if (!window.localStorage.getItem(LS_DRAFTS_OFFER_KEY)) {
            const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
            setDraftCount(raw ? Object.keys(JSON.parse(raw) as object).length : 0)
          }
        } catch {
          /* localStorage unavailable */
        }
      })
      .catch(() => !cancelled && onMode('unavailable'))
    return () => {
      cancelled = true
    }
  }, [onMode, onRole])

  if (mode === 'checking' || mode === 'unavailable') return null

  if (mode === 'guest') {
    if (items.length === 0) return null
    return (
      <p className="text-sm text-gray-600">
        <Link href="/login?from=/cart" className="font-medium text-red-700 underline hover:text-red-800">
          Sign in to save this order
        </Link>{' '}
        and finish it later on any device.
      </p>
    )
  }

  function startSave() {
    const { contact } = form()
    const who = contact.company?.trim() || contact.name?.trim() || ''
    setLabel(`${who ? who + ' ' : ''}${new Date().toLocaleDateString()}`.slice(0, SAVED_ORDER_LABEL_MAX))
    setCustomerEmail(role === 'customer' ? '' : contact.email?.trim() ?? '')
    setStatus(null)
    setEditing(true)
  }

  async function send(method: 'POST' | 'PUT', name: string, forEmail: string) {
    const f = form()
    const body = payloadFromCart(items, {
      label: name,
      customerEmail: forEmail,
      contact: f.contact,
      requiredShipDate: f.requiredShipDate,
      promoCode: f.promoCode,
      tierCode: role === 'rep' ? readTierCookie() : null,
    })
    setBusy(true)
    setStatus(null)
    try {
      const res = await fetch(method === 'POST' ? '/api/saved-orders' : `/api/saved-orders/${workingOn!.id}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (method === 'PUT' && res.status === 404) onWorkingOn(null)
        setStatus({ ok: false, text: data.error ?? 'Could not save the order.' })
        return
      }
      if (method === 'POST') setOpenCount((n) => n + 1)
      onWorkingOn({ id: data.id, label: name, customerEmail: forEmail || null })
      setEditing(false)
      setStatus({ ok: true, text: method === 'POST' ? `Saved "${name}".` : `Updated "${name}".` })
    } catch {
      setStatus({ ok: false, text: 'Could not reach the server. Please try again.' })
    } finally {
      setBusy(false)
    }
  }

  async function moveDrafts() {
    setBusy(true)
    setStatus(null)
    let moved = 0
    let failed = 0
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      const drafts: Record<string, CartItem[]> = raw ? JSON.parse(raw) : {}
      for (const [name, lines] of Object.entries(drafts)) {
        const res = await fetch('/api/saved-orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payloadFromCart(lines, { label: name.slice(0, SAVED_ORDER_LABEL_MAX), contact: {} })),
        }).catch(() => null)
        if (res?.ok) {
          moved++
          delete drafts[name]
        } else failed++
      }
      window.localStorage.setItem(LS_DRAFTS_KEY, JSON.stringify(drafts))
      window.localStorage.setItem(LS_DRAFTS_OFFER_KEY, '1')
    } catch {
      /* localStorage unavailable */
    }
    setOpenCount((n) => n + moved)
    setDraftCount(0)
    onDraftsMoved()
    setBusy(false)
    setStatus({
      ok: failed === 0,
      text: failed ? `Moved ${moved} drafts; ${failed} could not be moved and stay in this browser.` : `Moved ${moved} drafts to your saved orders.`,
    })
  }

  function dismissDrafts() {
    try {
      window.localStorage.setItem(LS_DRAFTS_OFFER_KEY, '1')
    } catch {
      /* localStorage unavailable */
    }
    setDraftCount(0)
  }

  const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'

  return (
    <div className="flex flex-col items-end gap-2">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {workingOn && (
          <span className="text-sm text-gray-700">
            Working on: <span className="font-semibold">{workingOn.label}</span>
          </span>
        )}
        {workingOn && items.length > 0 && (
          <button type="button" className={btn} disabled={busy} onClick={() => send('PUT', workingOn.label, workingOn.customerEmail ?? form().contact.email ?? '')}>
            Update saved order
          </button>
        )}
        {items.length > 0 && !editing && (
          <button type="button" className={btn} disabled={busy} onClick={startSave}>
            {workingOn ? 'Save as new…' : 'Save order…'}
          </button>
        )}
        {workingOn && (
          <button
            type="button"
            className="text-sm text-gray-600 underline hover:text-gray-800"
            onClick={() => {
              onWorkingOn(null)
              setStatus(null)
            }}
          >
            Stop working on it
          </button>
        )}
        <Link href="/saved-orders" className="text-sm text-gray-700 underline hover:text-gray-900">
          Saved orders{openCount ? ` (${openCount})` : ''}
        </Link>
      </div>

      {editing && (
        <form
          className="flex w-full max-w-md flex-col gap-2 rounded-lg border border-gray-200 bg-white p-3 text-left"
          onSubmit={(e) => {
            e.preventDefault()
            if (label.trim()) send('POST', label.trim(), customerEmail.trim())
          }}
        >
          <label htmlFor={`${ids}-label`} className="text-xs font-medium text-gray-700">
            Name this order
          </label>
          <input
            id={`${ids}-label`}
            value={label}
            maxLength={SAVED_ORDER_LABEL_MAX}
            required
            onChange={(e) => setLabel(e.target.value)}
            className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
          />
          {role !== 'customer' && (
            <>
              <label htmlFor={`${ids}-for`} className="text-xs font-medium text-gray-700">
                Customer email (who it&apos;s for, optional)
              </label>
              <input
                id={`${ids}-for`}
                type="email"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                className="rounded-md border border-gray-300 px-2 py-1.5 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
              />
            </>
          )}
          <p className="text-xs text-gray-600">Keeps the items, quantities and everything typed in the form below.</p>
          <div className="flex gap-2">
            <button type="submit" disabled={busy || !label.trim()} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button type="button" className={btn} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {draftCount > 0 && (
        <div className="flex flex-wrap items-center justify-end gap-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <span>
            You have {draftCount} draft{draftCount === 1 ? '' : 's'} saved only in this browser.
          </span>
          <button type="button" className={btn} disabled={busy} onClick={moveDrafts}>
            Move to saved orders
          </button>
          <button type="button" className="text-sm underline hover:text-amber-950" onClick={dismissDrafts}>
            Not now
          </button>
        </div>
      )}

      <p role="status" aria-live="polite" className={`text-sm ${status?.ok ? 'text-green-700' : 'text-red-700'}`}>
        {status?.text ?? ''}
      </p>
    </div>
  )
}
