'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCart } from '@/lib/cart-context'
import { TIER_CHANGE_EVENT, TIER_COOKIE } from '@/lib/rep-tier-shared'
import {
  ageLabel, cartLinesFromSaved, LS_RESUME_KEY, payloadFromCart, resumePayload,
  type ResumePayload, type SavedOrderFull, type SavedOrderRole, type SavedOrderSummary,
} from '@/lib/saved-orders'
import { readWorkingOn, writeWorkingOn, type WorkingOn } from '@/components/catalog/SavedOrderControls'

// The list on /saved-orders. Resume fills the cart with the order's items
// (units, custom prices) and leaves its form fields for the cart page to
// restore (LS_RESUME_KEY); for a rep it also brings back the price tier.
// The cart reprices against today's prices as usual.
export default function SavedOrdersList({ initial, role }: { initial: SavedOrderSummary[]; role: SavedOrderRole }) {
  const router = useRouter()
  const { items, clear, addItem, hydrated } = useCart()
  const [orders, setOrders] = useState(initial)
  const [workingOn, setWorkingOn] = useState<WorkingOn | null>(null)
  const [askResume, setAskResume] = useState<SavedOrderSummary | null>(null)
  const [askDelete, setAskDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    // One-time hydration from localStorage.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWorkingOn(readWorkingOn())
  }, [])

  // The cart is "already saved" when it's the order being worked on.
  const cartHasUnsaved = hydrated && items.length > 0

  async function saveCurrentCart(): Promise<boolean> {
    let stored: ResumePayload | null = null
    try {
      const raw = window.localStorage.getItem(LS_RESUME_KEY)
      stored = raw ? (JSON.parse(raw) as ResumePayload) : null
    } catch {
      /* localStorage unavailable */
    }
    const tier = role === 'rep' ? document.cookie.match(new RegExp(`(?:^|; )${TIER_COOKIE}=([^;]*)`))?.[1] ?? null : null
    const current = workingOn && stored?.id === workingOn.id ? stored : null
    const body = payloadFromCart(items, {
      label: current?.label ?? `Cart saved ${new Date().toLocaleString()}`,
      customerEmail: current?.customerEmail ?? '',
      contact: current ? { ...current.contact, notes: current.notes ?? '', poNumber: current.poNumber ?? '' } : {},
      requiredShipDate: current?.requiredShipDate ?? '',
      promoCode: current?.promoCode ?? null,
      tierCode: tier ? decodeURIComponent(tier) : null,
    })
    const res = await fetch(current ? `/api/saved-orders/${current.id}` : '/api/saved-orders', {
      method: current ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (!res?.ok) {
      const data = res ? await res.json().catch(() => ({})) : {}
      setStatus({ ok: false, text: data.error ?? 'Could not save the current cart, so nothing was changed.' })
      return false
    }
    return true
  }

  async function resume(o: SavedOrderSummary, saveFirst: boolean) {
    setBusy(true)
    setStatus(null)
    try {
      if (saveFirst && !(await saveCurrentCart())) return
      const res = await fetch(`/api/saved-orders/${o.id}`)
      const data = await res.json().catch(() => ({}))
      const order = data.order as SavedOrderFull | undefined
      if (!res.ok || !Array.isArray(order?.items)) {
        setStatus({ ok: false, text: data.error ?? 'Could not open that saved order.' })
        return
      }
      clear()
      for (const line of cartLinesFromSaved(order.items)) {
        const { qty, ...rest } = line
        addItem(rest, qty)
      }
      try {
        window.localStorage.setItem(LS_RESUME_KEY, JSON.stringify({ ...resumePayload(order), fresh: true }))
      } catch {
        /* localStorage unavailable */
      }
      writeWorkingOn({ id: order.id, label: order.label, customerEmail: order.customer_email })
      if (role === 'rep' && order.tier_code) {
        document.cookie = `${TIER_COOKIE}=${encodeURIComponent(order.tier_code)}; path=/; max-age=${60 * 60 * 24 * 30}`
        window.dispatchEvent(new Event(TIER_CHANGE_EVENT))
      }
      router.push('/cart')
    } finally {
      setBusy(false)
      setAskResume(null)
    }
  }

  function onResume(o: SavedOrderSummary) {
    // Already the order in the cart: just go back to it.
    if (workingOn?.id === o.id && cartHasUnsaved) {
      router.push('/cart')
      return
    }
    if (cartHasUnsaved) setAskResume(o)
    else resume(o, false)
  }

  async function remove(id: string) {
    setBusy(true)
    setStatus(null)
    const res = await fetch(`/api/saved-orders/${id}`, { method: 'DELETE' }).catch(() => null)
    setBusy(false)
    setAskDelete(null)
    if (!res?.ok && res?.status !== 404) {
      setStatus({ ok: false, text: 'Could not delete it. Please try again.' })
      return
    }
    setOrders((list) => list.filter((o) => o.id !== id))
    if (workingOn?.id === id) {
      writeWorkingOn(null)
      try {
        window.localStorage.removeItem(LS_RESUME_KEY)
      } catch {
        /* localStorage unavailable */
      }
      setWorkingOn(null)
    }
    setStatus({ ok: true, text: 'Deleted.' })
  }

  const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'

  return (
    <div className="mt-6">
      <p role="status" aria-live="polite" className={`mb-3 text-sm ${status?.ok ? 'text-green-700' : 'text-red-700'}`}>
        {status?.text ?? ''}
      </p>

      {askResume && (
        <div role="alertdialog" aria-labelledby="resume-q" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4">
          <p id="resume-q" className="text-sm text-amber-900">
            Your cart has {items.length} item{items.length === 1 ? '' : 's'}. Resuming &quot;{askResume.label}&quot; replaces
            them. Save the current cart first?
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => resume(askResume, true)} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
              Save current cart, then resume
            </button>
            <button type="button" disabled={busy} onClick={() => resume(askResume, false)} className={btn}>
              Replace without saving
            </button>
            <button type="button" disabled={busy} onClick={() => setAskResume(null)} className={btn}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {orders.length === 0 ? (
        <p className="rounded-md bg-gray-50 px-4 py-6 text-center text-sm text-gray-600">
          No saved orders. In the <Link href="/cart" className="underline">cart</Link>, use &quot;Save order&quot; to keep one for later.
        </p>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 grow">
                <p className="font-semibold text-gray-900">
                  {o.label}
                  {workingOn?.id === o.id && (
                    <span className="ml-2 rounded-full bg-blue-100 px-2 py-0.5 text-xs font-medium text-blue-800">In your cart</span>
                  )}
                </p>
                <p className="text-sm text-gray-600">
                  {[role !== 'customer' ? o.company || o.customer_email : null, `${o.item_count} item${o.item_count === 1 ? '' : 's'}`, `edited ${ageLabel(o.updated_at)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {askDelete === o.id ? (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-gray-700">Delete it?</span>
                  <button type="button" disabled={busy} onClick={() => remove(o.id)} className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50">
                    Delete
                  </button>
                  <button type="button" onClick={() => setAskDelete(null)} className={btn}>
                    Keep
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button type="button" disabled={busy} onClick={() => onResume(o)} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50" aria-label={`Resume ${o.label}`}>
                    Resume
                  </button>
                  <button type="button" disabled={busy} onClick={() => setAskDelete(o.id)} className={btn} aria-label={`Delete ${o.label}`}>
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-gray-600">Resumed orders use today&apos;s prices; rep custom prices are kept.</p>
    </div>
  )
}
