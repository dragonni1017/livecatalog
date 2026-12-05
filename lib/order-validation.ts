import { meetsOrderMinimum, MIN_ORDER_SUBTOTAL_CENTS, formatPriceCents } from '@/lib/order-rules'
import type { CheckoutContact } from '@/lib/types'
import { normalizeUsState } from '@/lib/us-states'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Free-text checkout fields with a length cap (notes 2000, the rest 200). */
const CONTACT_TEXT_FIELDS = ['name', 'email', 'phone', 'company', 'notes', 'placedByRep', 'poNumber', 'ccEmail', 'shipAddress1', 'shipAddress2', 'shipCity', 'shipState', 'shipZip'] as const

export interface IncomingItem {
  productId: string
  qty: number
  // Rep-only one-off price override for this line, this order only (see
  // AddToCartButton's "Custom price for this order"). Only ever honored in
  // app/api/orders/route.ts when the session is independently re-verified
  // as a rep -- never trusted here, this is just shape validation.
  unitPriceOverrideCents?: number
  // How the buyer counted qty (lib/order-units.ts). qty is pieces regardless;
  // buildLineItems re-checks this against the product's own name.
  unit?: 'pc' | 'pack' | 'case'
}

type Valid = { ok: true; contact: CheckoutContact; items: IncomingItem[] }
type Invalid = { ok: false; error: string; status: number }
export type OrderInputResult = Valid | Invalid

// Django form-validation pattern: validate and clean all input before touching the DB.
// Returns typed clean data on success, or a structured error on failure.
export function validateOrderInput(body: unknown): OrderInputResult {
  const b = (body ?? {}) as Record<string, unknown>
  const contact = (b.contact ?? {}) as CheckoutContact
  const rawItems = Array.isArray(b.items) ? (b.items as IncomingItem[]) : []

  if (!contact.name?.trim() || !contact.email?.trim()) {
    return { ok: false, error: 'Name and email are required.', status: 400 }
  }
  // Generous caps for real input; stop megabyte-long fields reaching the DB and the rep email.
  const tooLong = CONTACT_TEXT_FIELDS.find((k) => {
    const v = (contact as unknown as Record<string, unknown>)[k]
    return typeof v === 'string' && v.length > (k === 'notes' ? 2000 : 200)
  })
  if (tooLong) {
    return { ok: false, error: `The ${tooLong} field is too long.`, status: 400 }
  }
  if (!EMAIL_RE.test(contact.email.trim())) {
    return { ok: false, error: 'Please enter a valid email address.', status: 400 }
  }
  if (
    !contact.shipAddress1?.trim() ||
    !contact.shipCity?.trim() ||
    !contact.shipState?.trim() ||
    !contact.shipZip?.trim()
  ) {
    return { ok: false, error: 'A shipping address (street, city, state, ZIP) is required.', status: 400 }
  }
  // Store the two-letter code ("Texas", "tx" → "TX") so orders, QuickBooks
  // ship-to and any future tax rule agree. Lenient on purpose: an unknown
  // value is kept as typed rather than blocking the quote.
  const state = normalizeUsState(contact.shipState)
  if (state) contact.shipState = state

  const items = rawItems
    .filter((i) => i?.productId && Number.isFinite(i.qty) && i.qty > 0)
    .map((i) => {
      const override = i.unitPriceOverrideCents
      // Above $0 only: nothing is sold at $0 (see lib/visibility-guard.ts), so a
      // $0 custom price falls back to the line's normal price.
      const validOverride = typeof override === 'number' && Number.isFinite(override) && override > 0
      const unit = i.unit === 'pc' || i.unit === 'pack' || i.unit === 'case' ? i.unit : undefined
      const clean: IncomingItem = { productId: i.productId, qty: i.qty }
      if (validOverride) clean.unitPriceOverrideCents = override
      if (unit) clean.unit = unit
      return clean
    })
  if (items.length === 0) {
    return { ok: false, error: 'Your cart is empty.', status: 400 }
  }

  return { ok: true, contact, items }
}

export function validateOrderMinimum(subtotalCents: number): Invalid | null {
  if (!meetsOrderMinimum(subtotalCents)) {
    return {
      ok: false,
      error: `Minimum order is ${formatPriceCents(MIN_ORDER_SUBTOTAL_CENTS)}. Add more items to submit.`,
      status: 400,
    }
  }
  return null
}
