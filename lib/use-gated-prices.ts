'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { hasAuthCookie } from '@/lib/auth-session'
import type { VolumeTier } from '@/lib/order-rules'
import type { PriceAudience } from '@/lib/price-access'

// Client side of "Show prices only to approved customers" (migration 0093).
// Catalog pages are cached and carry no prices while the gate is on; this
// fetches them from /api/prices for the visitor's own session, ONE request per
// page tick for every price component that mounted in it. Only used when the
// gate is on (the server passes `gated`), so with the gate off nothing here
// runs and pages behave exactly as before.
//
// No sign-in cookie = a guest: answered without any request.

export interface GatedPriceInfo {
  price_cents: number
  case_price_cents: number | null
  volume_tiers: VolumeTier[] | null
}

interface Snapshot {
  audience: PriceAudience | null // null while loading
  prices: ReadonlyMap<string, GatedPriceInfo | null>
}

let snap: Snapshot = { audience: null, prices: new Map() }
let signedIn: boolean | null = null
const pending = new Set<string>()
let audienceRequested = false
let scheduled = false
const listeners = new Set<() => void>()

function emit(next: Snapshot) {
  snap = next
  for (const l of listeners) l()
}

// Sign-in / sign-out changes who may see prices: start over.
function resetIfSessionChanged() {
  const now = hasAuthCookie()
  if (signedIn === now) return
  signedIn = now
  pending.clear()
  audienceRequested = false
  emit({ audience: now ? null : 'guest', prices: new Map() })
}

async function flush() {
  scheduled = false
  const ids = [...pending]
  pending.clear()
  try {
    const res = await fetch('/api/prices', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    })
    const json = (await res.json()) as { audience?: PriceAudience; prices?: Record<string, GatedPriceInfo> }
    const prices = new Map(snap.prices)
    for (const id of ids) prices.set(id, json.prices?.[id] ?? null)
    emit({ audience: json.audience ?? 'guest', prices })
  } catch {
    // Network trouble: show the sign-in text rather than a spinner forever.
    emit({ audience: snap.audience ?? 'guest', prices: snap.prices })
  }
}

function request(id: string | null) {
  resetIfSessionChanged()
  if (!signedIn) return
  if (id === null) {
    if (audienceRequested) return
  } else if (snap.prices.has(id) || pending.has(id)) {
    return
  } else {
    pending.add(id)
  }
  audienceRequested = true
  if (!scheduled) {
    scheduled = true
    setTimeout(flush, 0)
  }
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => listeners.delete(l)
}
const getSnapshot = () => snap
const serverSnapshot: Snapshot = { audience: null, prices: new Map() }
const getServerSnapshot = () => serverSnapshot

/**
 * Who may see prices, plus this product's price when they may. Loading =
 * audience null. productId null = not gated: does nothing, no request.
 */
export function useGatedPrice(productId: string | null): { audience: PriceAudience | null; info: GatedPriceInfo | null } {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  useEffect(() => {
    if (productId !== null) request(productId)
  }, [productId])
  return { audience: s.audience, info: productId ? (s.prices.get(productId) ?? null) : null }
}

/** Just the audience (e.g. the cart). Pass enabled=false when the gate is off: no request. */
export function usePriceAudience(enabled: boolean): PriceAudience | null {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
  useEffect(() => {
    if (enabled) request(null)
  }, [enabled])
  return enabled ? s.audience : 'priced'
}
