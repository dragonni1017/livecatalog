'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useCart } from '@/lib/cart-context'
import { TIER_CHANGE_EVENT, TIER_COOKIE } from '@/lib/rep-tier-shared'
import { LS_NOTES_DRAFT_KEY, LS_RESUME_KEY, LS_START_FOR_KEY, type StartForPayload } from '@/lib/saved-orders'
import { saveCartForLater, writeWorkingOn } from '@/components/catalog/SavedOrderControls'
import type { CartItem } from '@/lib/types'

// "Start an order" on /rep/customers/[listId]: an empty cart whose checkout
// form already holds this customer's details (the cart page picks them up from
// LS_START_FOR_KEY), and their website price tier when they have one. A cart
// already holding items can be saved first, the same choice Resume offers on
// /saved-orders. "Save order…" in the cart then names it after the customer.
export default function StartOrderForCustomer({
  customerLabel,
  start,
  tierCode,
  items: startItems,
  buttonLabel,
}: {
  customerLabel: string
  start: StartForPayload
  tierCode: string | null
  /** "Usually buys" (lib/usually-buys.ts): lines the new cart starts with; then it opens the cart. */
  items?: CartItem[]
  buttonLabel?: string
}) {
  const router = useRouter()
  const { items, clear, addItem, hydrated } = useCart()
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function go(saveFirst: boolean) {
    setBusy(true)
    setError(null)
    try {
      if (saveFirst) {
        const r = await saveCartForLater(items, 'rep')
        if (!r.ok) {
          setError(r.error)
          return
        }
      }
      clear()
      for (const { qty, ...line } of startItems ?? []) addItem(line, qty)
      writeWorkingOn(null)
      try {
        window.localStorage.removeItem(LS_RESUME_KEY)
        window.localStorage.removeItem(LS_NOTES_DRAFT_KEY)
        window.localStorage.setItem(LS_START_FOR_KEY, JSON.stringify(start))
      } catch {
        /* localStorage unavailable */
      }
      if (tierCode) {
        document.cookie = `${TIER_COOKIE}=${encodeURIComponent(tierCode)}; path=/; max-age=${60 * 60 * 24 * 30}`
        window.dispatchEvent(new Event(TIER_CHANGE_EVENT))
      }
      router.push(startItems?.length ? '/cart' : '/')
    } finally {
      setBusy(false)
      setAsk(false)
    }
  }

  const btn = 'rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50'
  return (
    <div className="mt-4">
      {ask ? (
        <div role="alertdialog" aria-labelledby="start-q" className="rounded-lg border border-amber-300 bg-amber-50 p-4">
          <p id="start-q" className="text-sm text-amber-900">
            Your cart has {items.length} item{items.length === 1 ? '' : 's'}. Starting an order for {customerLabel} empties
            it. Save the current cart first?
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => go(true)} className="rounded-md bg-green-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-green-800 disabled:opacity-50">
              Save current cart, then start
            </button>
            <button type="button" disabled={busy} onClick={() => go(false)} className={btn}>
              Start without saving
            </button>
            <button type="button" disabled={busy} onClick={() => setAsk(false)} className={btn}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy || !hydrated || (startItems !== undefined && startItems.length === 0)}
          onClick={() => (items.length > 0 ? setAsk(true) : go(false))}
          className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
        >
          {buttonLabel ?? `Start an order for ${customerLabel}`}
        </button>
      )}
      <p role="status" aria-live="polite" className="mt-2 text-sm text-red-700">{error ?? ''}</p>
    </div>
  )
}
