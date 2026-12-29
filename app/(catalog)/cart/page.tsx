'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useCart, formatPrice } from '@/lib/cart-context'
import { resolveCdnImage } from '@/lib/image'
import { applyOrderWholesale, caseBreakLineCents, meetsOrderMinimum, MIN_ORDER_SUBTOTAL_CENTS, SHIPPING_NOTE } from '@/lib/order-rules'
import { track } from '@/lib/track'
import { blockedFieldReason, type QuoteBlockReason } from '@/lib/quote-form-events'
import { addressSummary, sameAddress, type AddressInput, type CustomerAddress } from '@/lib/customer-addresses'
import { normalizeUsState } from '@/lib/us-states'
import { TAX_ESTIMATE_NOTE, type TaxEstimate } from '@/lib/sales-tax'
import StateSelect from '@/components/catalog/StateSelect'
import Field from '@/components/catalog/CheckoutField'
import { suggestEmailFix } from '@/lib/email-typo'
import { hasAuthCookie } from '@/lib/auth-session'
import { piecesPer, unitsOffered, type OrderUnit, type UnitSizes } from '@/lib/order-units'

const UNIT_WORD: Record<OrderUnit, [string, string]> = { pc: ['pc', 'pcs'], pack: ['pack', 'packs'], case: ['case', 'cases'] }

/** The step a cart line moves by: its unit's size when the pieces divide by it, else 1. */
function lineStep(item: { qty: number; unit?: OrderUnit; unitSize?: number }): number {
  return (item.unit === 'pack' || item.unit === 'case') && item.unitSize && item.unitSize > 1 && item.qty % item.unitSize === 0 ? item.unitSize : 1
}
/**
 * Under a case: "Add 1 more for the case price ($0.83/pc)" once the line is
 * at least half a case. A case or more: what the case price covers.
 */
function CaseBreakNote({ item, cb, pieceCents }: { item: CartItem; cb?: { caseSize: number; caseCents: number }; pieceCents: number }) {
  if (!cb) return null
  const cases = Math.floor(item.qty / cb.caseSize)
  const extra = item.qty - cases * cb.caseSize
  if (cases === 0) {
    if (item.qty * 2 < cb.caseSize) return null
    return (
      <p className="text-xs font-medium text-emerald-700">
        Add {cb.caseSize - item.qty} more for the case price ({formatPrice(cb.caseCents)}/pc)
      </p>
    )
  }
  return (
    <p className="text-xs font-medium text-emerald-700">
      {cases} {cases === 1 ? 'case' : 'cases'} at the case price ({formatPrice(cb.caseCents)}/pc)
      {extra > 0 && <> + {extra} pcs at {formatPrice(pieceCents)}. Add {cb.caseSize - extra} more for another case.</>}
    </p>
  )
}
import { usePricesGated } from '@/lib/price-gate-context'
import { usePriceAudience } from '@/lib/use-gated-prices'
import type { CartItem, CheckoutContact } from '@/lib/types'
import SavedOrderControls, { readWorkingOn, writeWorkingOn, type SavedMode, type WorkingOn } from '@/components/catalog/SavedOrderControls'
import { LS_NOTES_DRAFT_KEY, LS_RESUME_KEY, LS_START_FOR_KEY, isStaff, type ResumePayload, type SavedOrderRole, type StartForPayload } from '@/lib/saved-orders'

interface SavedContact {
  name: string
  email: string
  phone: string
  company: string
  po_number: string
  ship_address1: string
  ship_address2: string
  ship_city: string
  ship_state: string
  ship_zip: string
}

const LS_CONTACT_KEY = 'lyu_contact'
const LS_DRAFTS_KEY = 'lyu_drafts'
// Separate from LS_CONTACT_KEY (which only stores reusable contact/shipping
// fields, written at submit time): this is a live draft of the order-specific
// notes + ship-by date, saved on every keystroke so they survive the customer
// navigating away to keep shopping and coming back before submitting.
// LS_NOTES_DRAFT_KEY lives in lib/saved-orders (a rep's "Start an order" clears it).

export default function CartPage() {
  const { items, count, setQty, setUnit, removeItem, clear, addItem, updatePrices, hydrated } = useCart()
  // "Show prices only to approved customers" (migration 0093): anyone else
  // sees items and quantities only (also while it's still being checked).
  const gated = usePricesGated()
  const audience = usePriceAudience(gated)
  const hidePrices = gated && audience !== 'priced'
  const [contact, setContact] = useState<CheckoutContact>({ name: '', email: '' })
  // "Did you mean gmail.com?" (lib/email-typo.ts). Shown once the customer
  // leaves the email field, never while typing; "Keep mine" hides it for
  // that exact address. Only a suggestion: nothing is blocked or changed.
  const [emailBlurred, setEmailBlurred] = useState(false)
  const [keptEmail, setKeptEmail] = useState<string | null>(null)
  const emailFix = emailBlurred && contact.email.trim() !== keptEmail ? suggestEmailFix(contact.email) : null
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState<{ referenceCode: string } | null>(null)
  const [preFilled, setPreFilled] = useState(false)
  const [draftNames, setDraftNames] = useState<string[]>([])
  const [draftSaved, setDraftSaved] = useState(false)
  const [requiredShipDate, setRequiredShipDate] = useState('')
  const [reps, setReps] = useState<string[]>([])
  const [notesHydrated, setNotesHydrated] = useState(false)
  // Saved orders (migration 0102, components/catalog/SavedOrderControls.tsx).
  // Until the server answers, and whenever it can't (guest, migration not
  // applied), the browser-only drafts below work exactly as before.
  const [savedMode, setSavedMode] = useState<SavedMode>('checking')
  // Reps and admin see "Placed by (rep)" and "CC sales rep" (role from SavedOrderControls).
  const [staff, setStaff] = useState(false)
  const onRole = useCallback((r: SavedOrderRole) => setStaff(isStaff(r)), [])
  const [workingOn, setWorkingOnState] = useState<WorkingOn | null>(null)
  const [resumedNote, setResumedNote] = useState<string | null>(null)
  const [signedIn, setSignedIn] = useState(false)
  // Set when a saved order was just resumed, so the saved-address default
  // below doesn't overwrite the ship-to it brought back.
  const resumedRef = useRef(false)
  // A rep started this order from one of their customers (LS_START_FOR_KEY).
  const [startingFor, setStartingFor] = useState(false)
  const setWorkingOn = useCallback((w: WorkingOn | null) => {
    writeWorkingOn(w)
    setWorkingOnState(w)
    if (w) {
      // Saved: from here the saved order carries the form (LS_RESUME_KEY).
      try {
        window.localStorage.removeItem(LS_START_FOR_KEY)
      } catch {
        /* localStorage unavailable */
      }
      setStartingFor(false)
    } else {
      try {
        window.localStorage.removeItem(LS_RESUME_KEY)
      } catch {
        /* localStorage unavailable */
      }
    }
  }, [])
  useEffect(() => {
    // One-time hydration from localStorage / the session cookie.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setWorkingOnState(readWorkingOn())
    setSignedIn(hasAuthCookie())
  }, [])

  // Load draft names from localStorage on mount. One-time hydration from an
  // external store (can't read on the server), not a reactive setState loop.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      const drafts: Record<string, CartItem[]> = raw ? JSON.parse(raw) : {}
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDraftNames(Object.keys(drafts))
    } catch {
      /* localStorage unavailable */
    }
  }, [])

  // Funnel step "opened cart": once per browser session, and only with
  // something in it, since an empty cart isn't a step toward a quote. Sent
  // once the audience is known (priced / no tier yet / guest), so the funnel
  // can tell whether hidden prices are where quotes are lost (2026-12-29).
  const cartViewTracked = useRef(false)
  useEffect(() => {
    if (!hydrated || items.length === 0 || cartViewTracked.current || audience === null) return
    cartViewTracked.current = true
    try {
      if (sessionStorage.getItem('tracked_cart_view')) return
      sessionStorage.setItem('tracked_cart_view', '1')
    } catch {
      // sessionStorage unavailable — still track, just without dedupe.
    }
    track({ type: 'cart_view', audience: audience === 'no-tier' ? 'no_tier' : audience })
  }, [hydrated, items.length, audience])

  // Funnel steps inside the quote form (lib/quote-form-events.ts): the first
  // click into it (once per browser session, like cart_view), and each time
  // Submit is refused, with why. The browser's own required-field check stops
  // a submit before handleSubmit runs, so its 'invalid' events are caught here
  // too; only the first refused field of one attempt is recorded.
  const blockedReported = useRef(false)
  const reportBlocked = useCallback((source: QuoteBlockReason) => {
    if (blockedReported.current) return
    blockedReported.current = true
    setTimeout(() => {
      blockedReported.current = false
    }, 0)
    track({ type: 'quote_submit_blocked', source })
  }, [])
  const quoteFormRef = useCallback(
    (form: HTMLFormElement | null) => {
      if (!form) return
      const onFocus = () => {
        form.removeEventListener('focusin', onFocus)
        try {
          if (sessionStorage.getItem('tracked_quote_form')) return
          sessionStorage.setItem('tracked_quote_form', '1')
        } catch {
          // sessionStorage unavailable: still track, just without dedupe.
        }
        track({ type: 'quote_form_started' })
      }
      const onInvalid = (e: Event) => {
        const el = e.target as HTMLInputElement | HTMLSelectElement
        const label = el.labels?.[0]?.textContent ?? el.closest('div')?.querySelector('label')?.textContent ?? el.id
        reportBlocked(blockedFieldReason(label ?? '', 'validity' in el && el.validity.typeMismatch))
      }
      form.addEventListener('focusin', onFocus)
      form.addEventListener('invalid', onInvalid, true)
      return () => {
        form.removeEventListener('focusin', onFocus)
        form.removeEventListener('invalid', onInvalid, true)
      }
    },
    [reportBlocked],
  )

  // Restore any in-progress notes / ship-by date from a previous visit this
  // order, same one-time-hydration pattern as the cart itself (lib/cart-context).
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(LS_NOTES_DRAFT_KEY)
      const draft: { notes?: string; requiredShipDate?: string } = raw ? JSON.parse(raw) : {}
      if (draft.notes) {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setContact((c) => ({ ...c, notes: draft.notes }))
      }
      if (draft.requiredShipDate) {
        setRequiredShipDate(draft.requiredShipDate)
      }
    } catch {
      /* localStorage unavailable */
    } finally {
      setNotesHydrated(true)
    }
  }, [])

  // Save the notes/ship-by draft on every change, once hydration above has
  // run (otherwise the initial empty state would overwrite a saved draft
  // before it's had a chance to load).
  useEffect(() => {
    if (!notesHydrated) return
    try {
      if (contact.notes || requiredShipDate) {
        window.localStorage.setItem(
          LS_NOTES_DRAFT_KEY,
          JSON.stringify({ notes: contact.notes ?? '', requiredShipDate }),
        )
      } else {
        window.localStorage.removeItem(LS_NOTES_DRAFT_KEY)
      }
    } catch {
      /* localStorage unavailable */
    }
  }, [contact.notes, requiredShipDate, notesHydrated])

  function handleSaveDraft() {
    if (items.length === 0) return
    const name = window.prompt('Name this draft:', 'Draft ' + new Date().toLocaleDateString())
    if (!name) return
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      const drafts: Record<string, CartItem[]> = raw ? JSON.parse(raw) : {}
      drafts[name] = items
      window.localStorage.setItem(LS_DRAFTS_KEY, JSON.stringify(drafts))
      setDraftNames(Object.keys(drafts))
      setDraftSaved(true)
      setTimeout(() => setDraftSaved(false), 2000)
    } catch {
      /* localStorage unavailable */
    }
  }

  function handleLoadDraft(e: React.ChangeEvent<HTMLSelectElement>) {
    const name = e.target.value
    if (!name) return
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      const drafts: Record<string, CartItem[]> = raw ? JSON.parse(raw) : {}
      const draftItems = drafts[name]
      if (!draftItems) return
      setWorkingOn(null)
      clear()
      for (const item of draftItems) {
        const { qty, ...rest } = item
        addItem(rest, qty)
      }
    } catch {
      /* localStorage unavailable */
    }
    // Reset select back to placeholder
    e.target.value = ''
  }

  function reloadDraftNames() {
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      setDraftNames(Object.keys(raw ? (JSON.parse(raw) as object) : {}))
    } catch {
      /* localStorage unavailable */
    }
  }

  function handleDeleteDraft(name: string) {
    try {
      const raw = window.localStorage.getItem(LS_DRAFTS_KEY)
      const drafts: Record<string, CartItem[]> = raw ? JSON.parse(raw) : {}
      delete drafts[name]
      window.localStorage.setItem(LS_DRAFTS_KEY, JSON.stringify(drafts))
      setDraftNames(Object.keys(drafts))
    } catch {
      /* localStorage unavailable */
    }
  }

  // Re-syncs displayed prices against the current session on cart mount and
  // on pageshow (fires on bfcache restores too, e.g. pressing Back after
  // signing out) — priceCents is frozen at add-time (see lib/cart-context),
  // so without this, an item added at a rep's tier discount kept showing
  // that discounted price in the cart indefinitely, even after logout. Uses
  // a ref so the effect (mount + pageshow only) always reads the latest
  // items without re-firing every time the cart itself changes.
  const itemsRef = useRef(items)
  useEffect(() => {
    itemsRef.current = items
  }, [items])

  // Lines the server can no longer sell (deactivated, hidden, or no price).
  // The order drops them silently, so the cart says so instead.
  const [unavailable, setUnavailable] = useState<Set<string>>(new Set())
  // Units per line over stock (from the same reprice call). Still on the
  // request; the rep confirms timing.
  const [backorders, setBackorders] = useState<Record<string, number>>({})
  // Piece / pack / case sizes per product, from the reprice call (the server
  // reads them off each product's name; lines from a reorder or CSV upload
  // don't carry them).
  const [unitsById, setUnitsById] = useState<Record<string, UnitSizes>>({})
  // Case break (lib/order-rules.ts caseBreakLineCents): products where a full
  // case gets the case price. Empty unless the server has it switched on.
  const [caseBreaks, setCaseBreaks] = useState<Record<string, { caseSize: number; caseCents: number }>>({})
  // Wholesale on big orders (lib/order-rules.ts applyOrderWholesale): the
  // threshold and Wholesale prices. Null unless the server has it switched on.
  const [orderWholesale, setOrderWholesale] = useState<{
    minCents: number
    prices: Record<string, number>
    caseBreaks: Record<string, { caseSize: number; caseCents: number }>
  } | null>(null)
  // Re-ask when a quantity changes, so the Backorder badge (and any volume
  // price break) follows the new qty, not just the qty at page load.
  const qtyKey = items.map((i) => `${i.productId}:${i.qty}`).join(',')

  useEffect(() => {
    function reprice() {
      const current = itemsRef.current
      if (current.length === 0) return
      // Rep custom-priced lines are asked about too, so an unavailable one is
      // flagged, but their returned price is discarded below: a hand price
      // is never overwritten.
      const custom = new Set(current.filter((i) => i.isCustomPrice).map((i) => i.productId))
      fetch('/api/cart/reprice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: current.map((i) => ({ productId: i.productId, qty: i.qty })) }),
      })
        .then((res) => res.json())
        .then((data) => {
          if (data.prices && !data.pricesHidden) {
            const prices = Object.fromEntries(
              Object.entries(data.prices as Record<string, number>).filter(([id]) => !custom.has(id)),
            )
            updatePrices(prices)
          }
          if (Array.isArray(data.unavailable)) setUnavailable(new Set(data.unavailable as string[]))
          if (data.backorders && typeof data.backorders === 'object') setBackorders(data.backorders as Record<string, number>)
          if (data.units && typeof data.units === 'object') setUnitsById(data.units as Record<string, UnitSizes>)
          setCaseBreaks(data.caseBreaks && typeof data.caseBreaks === 'object' && !data.pricesHidden ? data.caseBreaks : {})
          setOrderWholesale(data.orderWholesale && typeof data.orderWholesale === 'object' && !data.pricesHidden ? data.orderWholesale : null)
        })
        .catch(() => {})
    }
    // Debounced so tapping + several times asks once.
    const timer = hydrated ? window.setTimeout(reprice, 400) : undefined
    window.addEventListener('pageshow', reprice)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pageshow', reprice)
    }
  }, [hydrated, updatePrices, qtyKey])

  // "Placed by (rep)" is a dropdown of real rep accounts, not free text.
  // It and "CC sales rep" are shown to reps and admin only (2026-12-08): a
  // customer doesn't pick a rep. A ?rep= link still credits the rep (stashed
  // below, sent with the order); the server only ever CCs real, active reps
  // (lib/reps.ts withRepOnlyCc), and a signed-in rep's own session decides
  // "placed by". /api/reps answers reps and admin only.
  //
  // A ?rep= link (or a saved value from a prior order) only pre-selects the
  // dropdown if it exactly matches a real, currently active rep — otherwise
  // it's cleared rather than silently submitting an unlisted value. Done in
  // the fetch callback (it always resolves after the mount-time prefill below
  // has run), not in an effect keyed on `reps`, which would set state
  // synchronously inside an effect.
  useEffect(() => {
    if (!staff) return
    fetch('/api/reps')
      .then((res) => res.json())
      .then((data) => {
        const list: string[] = Array.isArray(data.reps) ? data.reps : []
        setReps(list)
        if (list.length === 0) return
        setContact((c) =>
          c.placedByRep && !list.includes(c.placedByRep) ? { ...c, placedByRep: '' } : c,
        )
      })
      .catch(() => {})
  }, [staff])

  // Prefill the rep from a per-rep link: a ?rep= visit is stashed in
  // localStorage by RepCapture, so it survives navigation to the cart.
  // Also prefill contact fields from the last submitted order.
  useEffect(() => {
    try {
      const rep = window.localStorage.getItem('livecatalog_rep')
      const savedRaw = window.localStorage.getItem(LS_CONTACT_KEY)
      const saved: Partial<SavedContact> = savedRaw ? JSON.parse(savedRaw) : {}
      let didPrefill = false
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setContact((c) => {
        const next = { ...c }
        if (rep) next.placedByRep = rep
        if (saved.name) { next.name = saved.name; didPrefill = true }
        if (saved.email) { next.email = saved.email; didPrefill = true }
        if (saved.phone) { next.phone = saved.phone; didPrefill = true }
        if (saved.company) { next.company = saved.company; didPrefill = true }
        if (saved.po_number) { next.poNumber = saved.po_number; didPrefill = true }
        if (saved.ship_address1) { next.shipAddress1 = saved.ship_address1; didPrefill = true }
        if (saved.ship_address2) { next.shipAddress2 = saved.ship_address2; didPrefill = true }
        if (saved.ship_city) { next.shipCity = saved.ship_city; didPrefill = true }
        // Older saved contacts may hold free text ("Texas"); keep the code.
        if (saved.ship_state) { next.shipState = normalizeUsState(saved.ship_state) ?? saved.ship_state; didPrefill = true }
        if (saved.ship_zip) { next.shipZip = saved.ship_zip; didPrefill = true }
        return next
      })
      if (didPrefill) setPreFilled(true)
    } catch {
      /* localStorage unavailable */
    }
  }, [])

  // Signed-in buyers' saved ship-to addresses (migration 0058). null = guest
  // or not loaded, so the picker and "save" checkbox don't show. Guests (no
  // session cookie) skip the request; a 401 would be the same answer, just
  // logged as a console error on every signed-out cart visit.
  const [savedAddresses, setSavedAddresses] = useState<CustomerAddress[] | null>(null)
  const [saveToBook, setSaveToBook] = useState(false)
  // Set from a rep's "Start an order" (StartForPayload.addresses).
  const [customerAddresses, setCustomerAddresses] = useState<CustomerAddress[] | null>(null)
  useEffect(() => {
    if (!hasAuthCookie()) return
    let cancelled = false
    fetch('/api/account/addresses')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { addresses: CustomerAddress[] } | null) => {
        if (cancelled || !data) return
        setSavedAddresses(data.addresses)
        // The saved default wins over the last-order address from localStorage.
        const def = data.addresses.find((a) => a.is_default)
        if (def && !resumedRef.current) {
          setContact((c) => ({
            ...c,
            shipAddress1: def.address1,
            shipAddress2: def.address2 ?? '',
            shipCity: def.city,
            shipState: def.state,
            shipZip: def.zip,
          }))
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const typedAddress: AddressInput = {
    label: null,
    address1: contact.shipAddress1 ?? '',
    address2: contact.shipAddress2 || null,
    city: contact.shipCity ?? '',
    state: contact.shipState ?? '',
    zip: contact.shipZip ?? '',
  }
  // A rep's order for one of their customers picks from that customer's
  // addresses (saved + past orders, lib/customer-ship-to.ts), never the rep's
  // own book, and never offers to save into the rep's book.
  const pickList = customerAddresses ?? savedAddresses
  // Which saved address the fields currently hold, if any. Derived rather than
  // stored, so typing over a picked address simply un-selects it.
  const matchedAddressId = pickList?.find((a) => sameAddress(a, typedAddress))?.id ?? ''
  const addressComplete = !!(typedAddress.address1.trim() && typedAddress.city.trim() && typedAddress.state.trim() && typedAddress.zip.trim())
  const canSaveAddress = !customerAddresses && savedAddresses !== null && addressComplete && !matchedAddressId

  function pickSavedAddress(id: string) {
    const a = pickList?.find((x) => x.id === id)
    if (!a) return
    setContact({ ...contact, shipAddress1: a.address1, shipAddress2: a.address2 ?? '', shipCity: a.city, shipState: a.state, shipZip: a.zip })
  }

  // ── Promo code (lib/promotions.ts) ─────────────────────────────────────────
  // Checked with its own reprice call that includes hand-priced rep lines
  // (flagged), reading only the promo result so item prices stay untouched.
  // The order route re-checks and recomputes everything server-side.
  const [promoInput, setPromoInput] = useState('')
  const [promoCode, setPromoCode] = useState<string | null>(null)
  const [promo, setPromo] = useState<{ code: string; applied: boolean; discountCents: number; percentOff?: number; reason?: string } | null>(null)
  const promoKey = items.map((i) => `${i.productId}:${i.qty}:${i.isCustomPrice ? 1 : 0}`).join('|')
  useEffect(() => {
    if (!promoCode || !hydrated) return
    let cancelled = false
    fetch('/api/cart/reprice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        promoCode,
        items: items.map((i) => ({ productId: i.productId, qty: i.qty, customPrice: !!i.isCustomPrice })),
      }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.promo) setPromo(data.promo)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- promoKey captures the items that matter
  }, [promoCode, promoKey, hydrated])

  // ── Resuming a saved order (/saved-orders put the items in the cart) ──────
  // The order's form fields wait in LS_RESUME_KEY for the order being worked
  // on; they're applied after the last-order prefill above (declared later,
  // so this runs later) and kept up to date below, so going back to the
  // catalog to add something doesn't lose them.
  const [formRestored, setFormRestored] = useState(false)
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(LS_RESUME_KEY)
      const r = raw ? (JSON.parse(raw) as ResumePayload & { fresh?: boolean }) : null
      const w = readWorkingOn()
      if (r && w && r.id === w.id) {
        resumedRef.current = true
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setContact({ name: '', email: '', ...r.contact, notes: r.notes ?? '', poNumber: r.poNumber ?? '' })
        setRequiredShipDate(r.requiredShipDate ?? '')
        if (r.promoCode) {
          setPromoInput(r.promoCode)
          setPromoCode(r.promoCode)
        }
        if (r.fresh) {
          setResumedNote(
            `Resumed "${r.label}". Prices are today's prices.` +
              (r.skipped ? ` ${r.skipped} item${r.skipped === 1 ? ' is' : 's are'} no longer available and ${r.skipped === 1 ? 'was' : 'were'} left out.` : ''),
          )
        }
      } else {
        if (r) window.localStorage.removeItem(LS_RESUME_KEY)
        // A rep's "Start an order" for one of their customers: that
        // customer's details replace the last-order prefill (and the rep's own
        // saved address below).
        const s = window.localStorage.getItem(LS_START_FOR_KEY)
        const start = s ? (JSON.parse(s) as StartForPayload) : null
        if (start?.contact) {
          resumedRef.current = true
          setStartingFor(true)
          setContact((c) => ({ ...c, ...start.contact, name: start.contact.name ?? '', email: start.contact.email ?? '' }))
          if (Array.isArray(start.addresses) && start.addresses.length) setCustomerAddresses(start.addresses)
        }
      }
    } catch {
      /* localStorage unavailable */
    } finally {
      setFormRestored(true)
    }
  }, [])
  // Keep the started order's form as edited, until it's saved or placed.
  useEffect(() => {
    if (!formRestored || !startingFor || workingOn) return
    try {
      window.localStorage.setItem(LS_START_FOR_KEY, JSON.stringify({ contact, ...(customerAddresses ? { addresses: customerAddresses } : {}) } satisfies StartForPayload))
    } catch {
      /* localStorage unavailable */
    }
  }, [formRestored, startingFor, workingOn, contact, customerAddresses])
  useEffect(() => {
    if (!formRestored || !workingOn) return
    try {
      const keep: ResumePayload = {
        id: workingOn.id,
        label: workingOn.label,
        customerEmail: workingOn.customerEmail ?? null,
        contact,
        notes: contact.notes ?? null,
        poNumber: contact.poNumber ?? null,
        requiredShipDate: requiredShipDate || null,
        promoCode,
        skipped: 0,
      }
      window.localStorage.setItem(LS_RESUME_KEY, JSON.stringify(keep))
    } catch {
      /* localStorage unavailable */
    }
  }, [formRestored, workingOn, contact, requiredShipDate, promoCode])
  const savedForm = useCallback(() => ({ contact, requiredShipDate, promoCode }), [contact, requiredShipDate, promoCode])

  const promoDiscount = promo?.applied ? promo.discountCents : 0
  // Unavailable lines won't be on the order, so they count toward nothing:
  // not the subtotal, the promo, the tax estimate or the order minimum.
  // A line's total at the buyer's own prices: full cases at the case price
  // when the case break applies (never a rep's hand price), else price x qty.
  const ownLineCents = (i: CartItem) => {
    const cb = i.isCustomPrice ? undefined : caseBreaks[i.productId]
    return (cb && caseBreakLineCents(i.priceCents, i.qty, cb.caseSize, cb.caseCents)) ?? i.priceCents * i.qty
  }
  // The same line at Wholesale, for Wholesale on big orders.
  const wholesalePiece = (i: CartItem) => (i.isCustomPrice ? undefined : orderWholesale?.prices[i.productId])
  const wholesaleLineCents = (i: CartItem) => {
    if (i.isCustomPrice || !orderWholesale) return ownLineCents(i)
    const piece = wholesalePiece(i) ?? i.priceCents
    const cb = orderWholesale.caseBreaks[i.productId]
    return (cb && caseBreakLineCents(piece, i.qty, cb.caseSize, cb.caseCents)) ?? piece * i.qty
  }
  // Unavailable lines won't be on the order, so they count toward nothing.
  // Then lib/order-rules.ts applyOrderWholesale, as the order route does.
  const available = items.filter((i) => !unavailable.has(i.productId))
  const ownTotals = available.map(ownLineCents)
  const wholesaleResult = orderWholesale
    ? applyOrderWholesale(ownTotals, available.map(wholesaleLineCents), orderWholesale.minCents)
    : null
  const finalTotals = new Map(available.map((i, n) => [i.productId, wholesaleResult ? wholesaleResult.totals[n] : ownTotals[n]]))
  const lineTotalCents = (i: CartItem) => finalTotals.get(i.productId) ?? ownLineCents(i)
  /** Lines priced at Wholesale because the order is big enough. */
  const atWholesale = (i: CartItem) => !!wholesaleResult?.reached && finalTotals.get(i.productId) !== ownLineCents(i)
  const orderSubtotal = [...finalTotals.values()].reduce((a, b) => a + b, 0)
  // How far from Wholesale on everything, when it would save something.
  const ownSubtotal = ownTotals.reduce((a, b) => a + b, 0)
  const wholesaleWouldSave = !!orderWholesale && available.some((i) => wholesaleLineCents(i) < ownLineCents(i))
  const unavailableItems = items.filter((i) => unavailable.has(i.productId))
  const estimatedTotal = orderSubtotal - promoDiscount

  // ── Estimated sales tax (lib/sales-tax.ts) ─────────────────────────────────
  // Shown once a ship-to state is picked. Display only: the order route
  // recomputes and saves its own estimate, and QuickBooks charges the real
  // tax. Nothing shows for a state where tax isn't collected.
  // Each result is kept with the inputs it was computed for and only shown
  // while those still match, so a stale estimate never sits under a new total.
  const [taxResult, setTaxResult] = useState<{ key: string; tax: TaxEstimate | null } | null>(null)
  const taxState = contact.shipState?.trim() ?? ''
  const taxEmail = contact.email.trim()
  const taxKey = `${taxState}|${estimatedTotal}|${taxEmail.toLowerCase()}`
  useEffect(() => {
    if (!hydrated || hidePrices || !taxState || estimatedTotal <= 0) return
    let cancelled = false
    const t = setTimeout(() => {
      fetch('/api/cart/tax-estimate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shipState: taxState, subtotalCents: estimatedTotal, email: taxEmail || undefined }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (!cancelled) setTaxResult({ key: taxKey, tax: data?.tax ?? null })
        })
        .catch(() => {})
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
  }, [hydrated, hidePrices, taxState, taxEmail, estimatedTotal, taxKey])
  const tax = !hidePrices && taxState && estimatedTotal > 0 && taxResult?.key === taxKey ? taxResult.tax : null
  const taxCents = tax && !tax.exemptReason ? tax.taxCents : 0
  const showTax = !!tax && tax.exemptReason !== 'not_collected'

  // Not applied when prices are hidden: the team prices those requests.
  const belowMinimum = !hidePrices && !meetsOrderMinimum(estimatedTotal)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!contact.name.trim() || !contact.email.trim()) {
      setError('Name and email are required.')
      reportBlocked(!contact.name.trim() ? 'missing_name' : 'missing_email')
      return
    }
    if (!contact.shipAddress1?.trim() || !contact.shipCity?.trim() || !contact.shipState?.trim() || !contact.shipZip?.trim()) {
      setError('A shipping address (street, city, state, ZIP) is required.')
      reportBlocked(
        !contact.shipAddress1?.trim() ? 'missing_street' : !contact.shipCity?.trim() ? 'missing_city' : !contact.shipState?.trim() ? 'missing_state' : 'missing_zip',
      )
      return
    }
    if (items.length === 0) {
      setError('Your cart is empty.')
      reportBlocked('empty_cart')
      return
    }
    if (belowMinimum) {
      setError(`Minimum order is ${formatPrice(MIN_ORDER_SUBTOTAL_CENTS)}. Add more items to submit.`)
      reportBlocked('below_minimum')
      return
    }
    setSubmitting(true)
    try {
      const dateNote = requiredShipDate ? `[Ship by ${requiredShipDate}]\n` : ''
      const finalNotes = dateNote + (contact.notes?.trim() ?? '')
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.map((i) => ({
            productId: i.productId,
            qty: i.qty,
            // How the buyer counted it; the server re-checks it against the
            // product's own name and stores pieces either way.
            unit: i.unit ?? 'pc',
            ...(i.isCustomPrice ? { unitPriceOverrideCents: i.priceCents } : {}),
          })),
          contact: { ...contact, notes: finalNotes || undefined },
          // Only a code that applies is sent; one that saves nothing is left off.
          ...(promo?.applied ? { promoCode: promo.code } : {}),
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.')
      if (canSaveAddress && saveToBook) {
        // Best-effort: the order is already in, so a failure here only means
        // the address isn't saved for next time.
        fetch('/api/account/addresses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(typedAddress),
          keepalive: true,
        }).catch(() => {})
      }
      try {
        localStorage.setItem(LS_CONTACT_KEY, JSON.stringify({
          name: contact.name,
          email: contact.email,
          phone: contact.phone ?? '',
          company: contact.company ?? '',
          po_number: contact.poNumber ?? '',
          ship_address1: contact.shipAddress1 ?? '',
          ship_address2: contact.shipAddress2 ?? '',
          ship_city: contact.shipCity ?? '',
          ship_state: contact.shipState ?? '',
          ship_zip: contact.shipZip ?? '',
        } satisfies SavedContact))
      } catch {
        /* localStorage unavailable */
      }
      try {
        localStorage.removeItem(LS_NOTES_DRAFT_KEY)
        localStorage.removeItem(LS_START_FOR_KEY)
      } catch {
        /* localStorage unavailable */
      }
      setStartingFor(false)
      if (workingOn) {
        // The order is already in. This only stamps the saved order as
        // placed (hidden from the list); a failure is ignored and leaves it
        // listed, it can never undo or block the order.
        try {
          fetch(`/api/saved-orders/${workingOn.id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ submittedReference: data.referenceCode }),
            keepalive: true,
          }).catch(() => {})
        } catch {
          /* best-effort */
        }
        setWorkingOn(null)
      }
      clear()
      setPromoCode(null)
      setPromo(null)
      setPromoInput('')
      setConfirmed({ referenceCode: data.referenceCode })
      track({ type: 'quote_submitted' })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
      reportBlocked('submit_failed')
    } finally {
      setSubmitting(false)
    }
  }

  // ── Confirmation screen ───────────────────────────────────────────────────
  if (confirmed) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-green-100">
          <svg className="h-6 w-6 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.5 12.75l6 6 9-13.5" />
          </svg>
        </div>
        <h1 className="text-xl font-bold text-gray-900">Request received</h1>
        <p className="mt-2 text-sm text-gray-600">
          A sales rep will follow up with you shortly. Your reference number is:
        </p>
        <p className="mt-3 font-mono text-lg font-bold text-red-600">{confirmed.referenceCode}</p>
        <Link
          href="/"
          className="mt-6 inline-block rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
        >
          Continue browsing
        </Link>
      </div>
    )
  }

  // ── Empty cart ────────────────────────────────────────────────────────────
  if (hydrated && count === 0) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-bold text-gray-900">Your cart is empty</h1>
        <p className="mt-2 text-sm text-gray-600">Browse the catalog and add items to request a quote.</p>
        <Link
          href="/"
          className="mt-6 inline-block rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700"
        >
          Browse products
        </Link>
        {signedIn && (
          <p className="mt-4 text-sm">
            <Link href="/saved-orders" className="text-gray-700 underline hover:text-gray-900">
              Your saved orders
            </Link>
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900">Your Order Request</h1>
        <SavedOrderControls
          items={items}
          form={savedForm}
          workingOn={workingOn}
          onWorkingOn={setWorkingOn}
          mode={savedMode}
          onMode={setSavedMode}
          onRole={onRole}
          onDraftsMoved={reloadDraftNames}
        />
        {/* Browser-only drafts: saving one is replaced by Save order once
            saved orders work for this visitor; loading old ones still works. */}
        {((savedMode !== 'server' && items.length > 0) || draftNames.length > 0) && (
          <div className="flex flex-wrap items-center gap-3">
            {savedMode !== 'server' && items.length > 0 && (
              <button
                type="button"
                onClick={handleSaveDraft}
                className="text-sm text-gray-500 hover:text-gray-700 underline"
              >
                {draftSaved ? 'Saved!' : 'Save as draft'}
              </button>
            )}
            {draftNames.length > 0 && (
              <div className="flex items-center gap-1">
                <select
                  aria-label="Load a saved draft"
                  onChange={handleLoadDraft}
                  defaultValue=""
                  className="text-sm border border-gray-300 rounded-lg px-3 py-1.5 bg-white text-gray-700 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                >
                  <option value="" disabled>Load draft…</option>
                  {draftNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
                {draftNames.map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-label={`Delete draft "${name}"`}
                    onClick={() => handleDeleteDraft(name)}
                    className="ml-0.5 text-xs text-gray-500 hover:text-red-600"
                    title={`Delete draft: ${name}`}
                  >
                    ✕
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      {resumedNote && (
        <p role="status" className="mb-4 rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-900">
          {resumedNote}
        </p>
      )}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
        {/* Line items */}
        <div className="lg:col-span-2">
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
            {items.map((item) => {
              const gone = unavailable.has(item.productId)
              const step = lineStep(item)
              const lineUnit: OrderUnit = step > 1 ? item.unit! : 'pc'
              const count = item.qty / step
              const sizes = unitsById[item.productId]
              const choices = sizes ? unitsOffered(sizes) : [lineUnit]
              return (
              <li key={item.productId} className={`flex flex-wrap items-center gap-x-4 gap-y-3 p-4 sm:flex-nowrap ${gone ? 'bg-gray-50' : ''}`}>
                <div className={`h-16 w-16 shrink-0 overflow-hidden rounded-md bg-gray-100 ${gone ? 'opacity-40' : ''}`}>
                  {item.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={resolveCdnImage(item.imageUrl, 150) ?? undefined} alt={item.name} className="h-full w-full object-contain" />
                  )}
                </div>
                <div className="min-w-0 grow basis-[calc(100%-5rem)] sm:basis-0">
                  <p className="truncate text-sm font-semibold text-gray-900">{item.name}</p>
                  <p className="font-mono text-xs text-gray-500">{item.sku}</p>
                  {gone ? (
                    <p className="text-sm font-medium text-red-700">No longer available. It won&apos;t be included in your request.</p>
                  ) : (
                  <p className="text-sm text-gray-700">
                    {hidePrices ? null : <>{formatPrice(atWholesale(item) ? wholesalePiece(item) ?? item.priceCents : item.priceCents)} each</>}
                    {!hidePrices && atWholesale(item) && (
                      <span className="ml-1.5 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800">Wholesale</span>
                    )}
                    {item.isCustomPrice && (
                      <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                        Custom price
                      </span>
                    )}
                    {backorders[item.productId] > 0 && (
                      <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                        {backorders[item.productId] >= item.qty ? 'Backorder' : `${backorders[item.productId]} on backorder`}
                      </span>
                    )}
                  </p>
                  )}
                  {!gone && !hidePrices && <CaseBreakNote
                    item={item}
                    cb={item.isCustomPrice ? undefined : atWholesale(item) ? orderWholesale?.caseBreaks[item.productId] : caseBreaks[item.productId]}
                    pieceCents={atWholesale(item) ? wholesalePiece(item) ?? item.priceCents : item.priceCents}
                  />}
                </div>
                {/* On phones this wraps to a second row, indented under the
                    name (image w-16 + gap-4 = ml-20). */}
                <div className="ml-20 flex flex-wrap items-center gap-2 sm:ml-0">
                  <button
                    type="button"
                    aria-label={`Decrease quantity of ${item.sku}`}
                    onClick={() => setQty(item.productId, item.qty - step)}
                    className="h-9 w-9 rounded border border-gray-300 text-gray-600 hover:bg-gray-50 sm:h-7 sm:w-7"
                  >
                    −
                  </button>
                  <span className="min-w-8 text-center text-sm font-medium" aria-live="polite">{count}</span>
                  <button
                    type="button"
                    aria-label={`Increase quantity of ${item.sku}`}
                    onClick={() => setQty(item.productId, item.qty + step)}
                    className="h-9 w-9 rounded border border-gray-300 text-gray-600 hover:bg-gray-50 sm:h-7 sm:w-7"
                  >
                    +
                  </button>
                  {choices.length > 1 ? (
                    <select
                      aria-label={`Unit for ${item.sku}`}
                      value={lineUnit}
                      onChange={(e) => { const u = e.target.value as OrderUnit; setUnit(item.productId, u, piecesPer(u, sizes)) }}
                      className="rounded border border-gray-300 bg-white px-1.5 py-1 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                    >
                      {choices.map((u) => (
                        <option key={u} value={u}>{UNIT_WORD[u][count === 1 ? 0 : 1]}</option>
                      ))}
                    </select>
                  ) : (
                    <span className="text-sm text-gray-700">{UNIT_WORD[lineUnit][count === 1 ? 0 : 1]}</span>
                  )}
                  {step > 1 && <span className="text-xs text-gray-600">= {item.qty.toLocaleString()} pcs</span>}
                </div>
                <div className={`ml-auto text-right text-sm font-bold sm:ml-0 sm:w-20 ${gone ? 'text-gray-500 line-through' : 'text-gray-900'}`}>
                  {hidePrices ? null : formatPrice(lineTotalCents(item))}
                </div>
                <button
                  type="button"
                  aria-label={`Remove ${item.name}`}
                  onClick={() => removeItem(item.productId)}
                  className="text-gray-500 hover:text-red-600"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </li>
              )
            })}
          </ul>
          {unavailableItems.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
              <span>
                {unavailableItems.length === 1
                  ? '1 item is no longer available and won’t be included.'
                  : `${unavailableItems.length} items are no longer available and won’t be included.`}
              </span>
              <button
                type="button"
                onClick={() => unavailableItems.forEach((i) => removeItem(i.productId))}
                className="font-semibold underline hover:text-red-800"
              >
                Remove {unavailableItems.length === 1 ? 'it' : 'them'}
              </button>
            </div>
          )}
        </div>

        {/* Checkout form + summary */}
        <div className="lg:col-span-1">
          <form ref={quoteFormRef} onSubmit={handleSubmit} className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            {hidePrices ? (
              <p className="mb-3 text-sm text-gray-700">Pricing is confirmed by our team after you send this request.</p>
            ) : (
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm text-gray-600">Subtotal</span>
              <span className={promoDiscount || showTax ? 'text-sm text-gray-700' : 'text-lg font-bold text-gray-900'}>{formatPrice(orderSubtotal)}</span>
            </div>
            )}
            {!hidePrices && orderWholesale && wholesaleResult?.applied && (
              <p className="mb-2 rounded-md bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
                Wholesale pricing on your order ({formatPrice(orderWholesale.minCents)}+). You save {formatPrice(wholesaleResult.savingsCents)}.
              </p>
            )}
            {!hidePrices && orderWholesale && !wholesaleResult?.reached && wholesaleWouldSave && (
              <p className="mb-2 rounded-md bg-gray-50 px-3 py-2 text-sm text-gray-700">
                Add {formatPrice(orderWholesale.minCents - ownSubtotal)} more to get wholesale pricing on everything.
              </p>
            )}
            {!hidePrices && promoDiscount > 0 && promo && (
              <div className="mb-1 flex items-center justify-between text-sm text-green-700">
                <span>
                  Promo {promo.code}
                  {promo.percentOff ? ` (${promo.percentOff}% off eligible items)` : ''}
                </span>
                <span className="ml-2 whitespace-nowrap">−{formatPrice(promoDiscount)}</span>
              </div>
            )}
            {showTax && tax && (
              <div className="mb-1 text-sm text-gray-700">
                <div className="flex items-center justify-between">
                  <span>
                    {tax.exemptReason === 'resale_certificate'
                      ? `Sales tax: exempt (resale certificate, ${tax.state})`
                      : `Estimated sales tax (${tax.state} ${tax.ratePercent}%)`}
                  </span>
                  <span className="ml-2 whitespace-nowrap">{formatPrice(taxCents)}</span>
                </div>
                {tax.certificatePending && (
                  <p className="mt-0.5 text-xs text-amber-700">
                    Your resale certificate is pending review. Tax comes off once it&apos;s verified.
                  </p>
                )}
              </div>
            )}
            {!hidePrices && (promoDiscount > 0 || showTax) && (
              <div className="mb-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-gray-600">Estimated total</span>
                  <span className="text-lg font-bold text-gray-900">{formatPrice(estimatedTotal + taxCents)}</span>
                </div>
                {showTax && <p className="text-xs text-gray-500">{TAX_ESTIMATE_NOTE}</p>}
              </div>
            )}
            <div className="mb-4">
              {promoCode ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className={promo?.applied ? 'text-green-700' : 'text-amber-700'}>
                    {promo ? (promo.applied ? `${promo.code} applied` : promo.reason ?? `${promo.code} doesn't apply`) : `Checking ${promoCode}…`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setPromoCode(null)
                      setPromo(null)
                      setPromoInput('')
                    }}
                    className="text-gray-500 underline hover:text-gray-700"
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <input
                    value={promoInput}
                    onChange={(e) => setPromoInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        if (promoInput.trim()) setPromoCode(promoInput.trim().toUpperCase())
                      }
                    }}
                    placeholder="Promo code"
                    maxLength={32}
                    aria-label="Promo code"
                    className="min-w-0 flex-1 rounded-md border border-gray-300 px-3 py-1.5 text-sm uppercase placeholder:normal-case"
                  />
                  <button
                    type="button"
                    disabled={!promoInput.trim()}
                    onClick={() => setPromoCode(promoInput.trim().toUpperCase())}
                    className="rounded-md border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-700 hover:border-gray-400 disabled:opacity-50"
                  >
                    Apply
                  </button>
                </div>
              )}
            </div>
            <div className="mb-4 flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-800">
              <svg className="mt-0.5 h-4 w-4 shrink-0" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z" clipRule="evenodd" />
              </svg>
              <span>
                Quote request — no payment is taken. A rep confirms pricing and follows up.
                <strong className="mt-1 block font-semibold">{SHIPPING_NOTE}</strong>
              </span>
            </div>

            <div className="space-y-3">
              <Field label="Name *" autoComplete="name" value={contact.name} onChange={(v) => setContact({ ...contact, name: v })} required />
              <Field
                label="Email *"
                type="email"
                autoComplete="email"
                value={contact.email}
                onChange={(v) => {
                  setEmailBlurred(false)
                  setContact({ ...contact, email: v })
                }}
                onBlur={() => {
                  setEmailBlurred(true)
                  const email = contact.email.trim()
                  if (!email || !email.includes('@') || items.length === 0) return
                  fetch('/api/cart-session', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      email,
                      name: contact.name.trim() || undefined,
                      items: items.map((i) => ({ sku: i.sku, name: i.name, qty: i.qty, priceCents: i.priceCents })),
                    }),
                  }).catch(() => {})
                }}
                required
              />
              {emailFix && (
                <div role="status" className="-mt-1 flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  <span>
                    Did you mean <strong>{emailFix}</strong>?
                  </span>
                  <button
                    type="button"
                    onClick={() => setContact({ ...contact, email: emailFix })}
                    className="rounded-md bg-amber-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-800"
                  >
                    Use it
                  </button>
                  <button
                    type="button"
                    onClick={() => setKeptEmail(contact.email.trim())}
                    className="rounded-md px-2 py-1 text-xs font-medium text-amber-800 hover:underline"
                  >
                    Keep mine
                  </button>
                </div>
              )}
              <Field label="Phone" type="tel" autoComplete="tel" value={contact.phone ?? ''} onChange={(v) => setContact({ ...contact, phone: v })} />
              <Field label="Company" autoComplete="organization" value={contact.company ?? ''} onChange={(v) => setContact({ ...contact, company: v })} />
              {staff && (<>
              <div>
                <label htmlFor="placedByRep" className="mb-1 block text-xs font-medium text-gray-600">Placed by (rep)</label>
                <select
                  id="placedByRep"
                  value={contact.placedByRep ?? ''}
                  onChange={(e) => setContact({ ...contact, placedByRep: e.target.value })}
                  className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                >
                  <option value="">— None —</option>
                  {reps.map((rep) => (
                    <option key={rep} value={rep}>{rep}</option>
                  ))}
                </select>
              </div>
              <Field label="CC sales rep (email)" type="email" value={contact.ccEmail ?? ''} onChange={(v) => setContact({ ...contact, ccEmail: v })} />
              </>)}
              <Field label="PO number" value={contact.poNumber ?? ''} onChange={(v) => setContact({ ...contact, poNumber: v })} />
              {pickList && pickList.length > 0 && (
                <div>
                  <label htmlFor="savedAddress" className="mb-1 block text-xs font-medium text-gray-600">
                    {customerAddresses ? `Ship to one of ${contact.company || contact.name || 'this customer'}'s addresses` : 'Ship to a saved address'}
                  </label>
                  <select
                    id="savedAddress"
                    value={matchedAddressId}
                    onChange={(e) => pickSavedAddress(e.target.value)}
                    className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                  >
                    <option value="" disabled>
                      {addressComplete ? 'A different address (typed below)' : 'Choose an address…'}
                    </option>
                    {pickList.map((a) => (
                      <option key={a.id} value={a.id}>
                        {addressSummary(a)}
                        {a.is_default ? ' (default)' : ''}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-gray-500">
                    {customerAddresses ? (
                      'Their saved addresses, then ones used on past orders.'
                    ) : (
                      <>Manage addresses on <Link href="/account" className="underline hover:text-gray-600">your account</Link>.</>
                    )}
                  </p>
                </div>
              )}
              <Field
                label="Ship to — address *"
                autoComplete="shipping address-line1"
                value={contact.shipAddress1 ?? ''}
                onChange={(v) => setContact({ ...contact, shipAddress1: v })}
                required
              />
              <Field
                label="Address line 2"
                autoComplete="shipping address-line2"
                value={contact.shipAddress2 ?? ''}
                onChange={(v) => setContact({ ...contact, shipAddress2: v })}
              />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <Field label="City *" autoComplete="shipping address-level2" value={contact.shipCity ?? ''} onChange={(v) => setContact({ ...contact, shipCity: v })} required />
                <div>
                  <label htmlFor="shipState" className="mb-1 block text-xs font-medium text-gray-600">State *</label>
                  <StateSelect id="shipState" value={contact.shipState ?? ''} onChange={(v) => setContact({ ...contact, shipState: v })} required />
                </div>
                <Field label="ZIP *" autoComplete="shipping postal-code" value={contact.shipZip ?? ''} onChange={(v) => setContact({ ...contact, shipZip: v })} required />
              </div>
              {canSaveAddress && (
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={saveToBook}
                    onChange={(e) => setSaveToBook(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-300 text-red-600 focus:ring-red-500"
                  />
                  Save this address to my address book
                </label>
              )}
              <div>
                <label htmlFor="orderNotes" className="mb-1 block text-xs font-medium text-gray-600">Notes</label>
                <textarea
                  id="orderNotes"
                  value={contact.notes ?? ''}
                  onChange={(e) => setContact({ ...contact, notes: e.target.value })}
                  rows={3}
                  className="block w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                />
              </div>
              <div>
                <label htmlFor="requiredShipDate" className="mb-1 block text-xs font-medium text-gray-600">
                  Ship by date <span className="text-gray-500">(Needed by a specific date?)</span>
                </label>
                <input
                  type="date"
                  id="requiredShipDate"
                  value={requiredShipDate}
                  onChange={(e) => setRequiredShipDate(e.target.value)}
                  min={new Date().toISOString().split('T')[0]}
                  className="block rounded-lg border border-gray-300 px-2 py-1.5 text-sm focus:border-red-500 focus:outline-none focus:ring-1 focus:ring-red-500"
                />
              </div>
            </div>

            {preFilled && (
              <p className="mt-3 text-xs text-gray-500">
                Fields pre-filled from your last order.{' '}
                <button
                  type="button"
                  onClick={() => {
                    try { localStorage.removeItem(LS_CONTACT_KEY) } catch {}
                    setContact({
                      name: '', email: '', phone: '', company: '', poNumber: '',
                      shipAddress1: '', shipAddress2: '', shipCity: '', shipState: '', shipZip: '',
                      placedByRep: contact.placedByRep,
                    })
                    setPreFilled(false)
                  }}
                  className="underline hover:text-gray-600"
                >
                  Clear
                </button>
              </p>
            )}

            {belowMinimum && (
              <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-700">
                Minimum order is {formatPrice(MIN_ORDER_SUBTOTAL_CENTS)}. Add{' '}
                {formatPrice(MIN_ORDER_SUBTOTAL_CENTS - estimatedTotal)} more to submit.
              </p>
            )}

            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

            <button
              type="submit"
              disabled={submitting || belowMinimum}
              className="mt-4 w-full rounded-md bg-red-600 px-4 py-3 text-sm font-semibold text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {submitting ? 'Submitting…' : 'Submit Order Request'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}
