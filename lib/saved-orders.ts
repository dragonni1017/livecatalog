// Saved orders (migration 0102): a cart someone started and wants to finish
// later. Pure rules shared by the routes, the cart and the saved-orders page.
// A saved order only ever refills the cart; the normal submit (/api/orders)
// is the one way it becomes an order. qty is PIECES like the cart; unit sizes
// come from the product's own name (lib/order-units.ts), never from the client.
import type { User } from '@supabase/supabase-js'
import { piecesPer, unitSizes, unitsOffered, type OrderUnit } from '@/lib/order-units'
import type { CheckoutContact } from '@/lib/types'
import type { CustomerAddress } from '@/lib/customer-addresses'

export const SAVED_ORDER_MAX_ITEMS = 200
export const SAVED_ORDER_MAX_OPEN = 100
export const SAVED_ORDER_LABEL_MAX = 80
const FIELD_MAX = 200
const NOTES_MAX = 2000

export type SavedOrderRole = 'customer' | 'rep' | 'admin'

export const roleOf = (user: Pick<User, 'app_metadata'> | null | undefined): SavedOrderRole => {
  const r = user?.app_metadata?.role
  return r === 'admin' || r === 'rep' ? r : 'customer'
}
export const isStaff = (role: SavedOrderRole) => role === 'admin' || role === 'rep'

export interface SavedItemRow {
  product_id: string
  qty: number
  unit: OrderUnit
  unit_size: number | null
  custom_price_cents: number | null
  position: number
}

/** Everything but the items, as stored on saved_orders. */
export interface SavedHeader {
  label: string
  customer_email: string | null
  contact: Partial<CheckoutContact>
  notes: string | null
  po_number: string | null
  required_ship_date: string | null
  tier_code: string | null
  promo_code: string | null
}

export interface SavedOrderSummary {
  id: string
  owner_email: string
  owner_role: SavedOrderRole
  label: string
  customer_email: string | null
  company: string | null
  item_count: number
  created_at: string
  updated_at: string
  submitted_at: string | null
  submitted_reference: string | null
}

export interface SavedItemView extends SavedItemRow {
  product: { id: string; sku: string; name: string; image_url: string | null } | null
  /** Hidden, inactive or deleted: skipped when the order is resumed. */
  available: boolean
}

export interface SavedOrderFull extends SavedOrderSummary, SavedHeader {
  items: SavedItemView[]
}

// The checkout form fields a saved order keeps (lib/types.ts CheckoutContact).
// notes and poNumber live in their own columns.
const CONTACT_KEYS = [
  'name', 'email', 'phone', 'company', 'placedByRep', 'ccEmail',
  'shipAddress1', 'shipAddress2', 'shipCity', 'shipState', 'shipZip',
] as const

const text = (v: unknown, max = FIELD_MAX): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Checks the order-level fields. `role` decides what's kept: a customer's
 * order is always for their own email and carries no tier; a rep or admin
 * names the customer and may keep a price tier.
 */
export function validateHeader(
  input: unknown,
  opts: { role: SavedOrderRole; ownerEmail: string },
): { ok: true; header: SavedHeader } | { ok: false; error: string } {
  const b = (input ?? {}) as Record<string, unknown>
  const label = text(b.label, SAVED_ORDER_LABEL_MAX)
  if (!label) return { ok: false, error: 'Give the saved order a name.' }
  const rawContact = (b.contact && typeof b.contact === 'object' ? b.contact : {}) as Record<string, unknown>
  const contact: Partial<CheckoutContact> = {}
  for (const k of CONTACT_KEYS) {
    const v = text(rawContact[k])
    if (v) contact[k] = v
  }
  let customer: string | null
  if (isStaff(opts.role)) {
    customer = text(b.customerEmail)?.toLowerCase() ?? null
    if (customer && !EMAIL.test(customer)) return { ok: false, error: 'Enter a valid customer email, or leave it blank.' }
  } else {
    customer = opts.ownerEmail.trim().toLowerCase()
  }
  const ship = text(b.requiredShipDate, 10)
  const tier = isStaff(opts.role) ? text(b.tierCode, 40) : null
  const promo = text(b.promoCode, 40)
  return {
    ok: true,
    header: {
      label,
      customer_email: customer,
      contact,
      notes: text(b.notes, NOTES_MAX),
      po_number: text(b.poNumber, 100),
      required_ship_date: ship && /^\d{4}-\d{2}-\d{2}$/.test(ship) ? ship : null,
      tier_code: tier && /^[A-Za-z0-9_-]+$/.test(tier) ? tier : null,
      promo_code: promo && /^[A-Za-z0-9_-]+$/.test(promo) ? promo.toUpperCase() : null,
    },
  }
}

/**
 * Validates the items against the products they name (same rules as order
 * guides, lib/order-guide.ts validateGuideItems): units the product doesn't
 * offer, or a qty that isn't a whole number of the unit, fall back to pieces.
 * Custom prices are kept only for a rep or admin (`staff`); a customer's are
 * dropped, never trusted.
 */
export function validateSavedItems(
  input: unknown,
  products: Map<string, { id: string; name: string }>,
  opts: { staff: boolean },
): { ok: true; rows: SavedItemRow[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'Items must be a list.' }
  if (input.length === 0) return { ok: false, error: 'The cart is empty.' }
  if (input.length > SAVED_ORDER_MAX_ITEMS) return { ok: false, error: `A saved order holds at most ${SAVED_ORDER_MAX_ITEMS} items.` }
  const seen = new Set<string>()
  const rows: SavedItemRow[] = []
  for (const raw of input as unknown[]) {
    const r = (raw ?? {}) as Record<string, unknown>
    const id = typeof r.product_id === 'string' ? r.product_id : ''
    const p = products.get(id)
    if (!p) return { ok: false, error: 'One of the products no longer exists.' }
    if (seen.has(id)) continue
    seen.add(id)
    const qty = r.qty
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
      return { ok: false, error: `Enter a whole quantity for ${p.name}.` }
    }
    const sizes = unitSizes(p.name)
    let unit: OrderUnit = r.unit === 'pack' || r.unit === 'case' ? r.unit : 'pc'
    if (!unitsOffered(sizes).includes(unit)) unit = 'pc'
    const size = piecesPer(unit, sizes)
    if (unit !== 'pc' && qty % size !== 0) unit = 'pc'
    const c = r.custom_price_cents
    const custom = opts.staff && typeof c === 'number' && Number.isInteger(c) && c > 0 && c <= 100_000_000 ? c : null
    rows.push({ product_id: id, qty, unit, unit_size: unit === 'pc' ? null : size, custom_price_cents: custom, position: rows.length })
  }
  return { ok: true, rows }
}

/** The cart lines a resumed order adds: available products only, with units and custom prices. */
export function cartLinesFromSaved(items: SavedItemView[]): {
  productId: string; sku: string; name: string; priceCents: number; imageUrl: string | null; qty: number
  isCustomPrice?: boolean; unit?: 'pack' | 'case'; unitSize?: number
}[] {
  return items
    .filter((i) => i.available && i.product)
    .map((i) => ({
      productId: i.product!.id,
      sku: i.product!.sku,
      name: i.product!.name,
      // 0 until the cart reprices against the session (/api/cart/reprice);
      // a custom price is kept as is.
      priceCents: i.custom_price_cents ?? 0,
      imageUrl: i.product!.image_url,
      qty: i.qty,
      ...(i.custom_price_cents ? { isCustomPrice: true } : {}),
      ...(i.unit !== 'pc' && i.unit_size ? { unit: i.unit, unitSize: i.unit_size } : {}),
    }))
}

/** The POST/PUT body for the cart as it stands. The server re-checks all of it. */
export function payloadFromCart(
  items: { productId: string; qty: number; unit?: OrderUnit; isCustomPrice?: boolean; priceCents: number }[],
  form: {
    label: string; customerEmail?: string; contact: Partial<CheckoutContact>
    requiredShipDate?: string; promoCode?: string | null; tierCode?: string | null
  },
) {
  const { notes, poNumber, ...contact } = form.contact
  return {
    label: form.label,
    customerEmail: form.customerEmail ?? '',
    contact,
    notes: notes ?? '',
    poNumber: poNumber ?? '',
    requiredShipDate: form.requiredShipDate ?? '',
    promoCode: form.promoCode ?? '',
    tierCode: form.tierCode ?? '',
    items: items.map((i) => ({
      product_id: i.productId,
      qty: i.qty,
      unit: i.unit ?? 'pc',
      custom_price_cents: i.isCustomPrice ? i.priceCents : null,
    })),
  }
}

// ── Browser handoff between /saved-orders and the cart ──────────────────────
// The saved-orders page fills the cart, then leaves the order's form fields
// here for the cart page to pick up once (it owns the checkout form state).
export const LS_RESUME_KEY = 'lyu_resume_order'
// Which saved order the cart is currently working on ({ id, label }).
export const LS_WORKING_ON_KEY = 'lyu_working_on'
// The cart's live notes / ship-by draft (app/(catalog)/cart/page.tsx).
export const LS_NOTES_DRAFT_KEY = 'lyu_order_notes_draft'
// A rep's "Start an order" on one of their customers (/rep/customers/[listId]):
// the customer's contact details wait here until the cart's checkout form
// takes them. Kept until the order is saved or placed, so leaving the cart to
// keep shopping doesn't lose them.
export const LS_START_FOR_KEY = 'lyu_start_order_for'
export interface StartForPayload {
  contact: Partial<CheckoutContact>
  // The customer's ship-to options (lib/customer-ship-to.ts), shown in the
  // cart's picker instead of the rep's own address book.
  addresses?: CustomerAddress[]
}

/**
 * The checkout form a rep's new order for a customer starts with. Ship-to
 * starts as the customer's first address (saved default, else latest order).
 */
export function startForContact(
  c: { name: string; company: string; email: string; phone: string; rep: string },
  addresses: CustomerAddress[] = [],
): StartForPayload {
  const ship = addresses[0]
  return {
    contact: {
      name: c.name,
      company: c.company,
      email: c.email,
      phone: c.phone,
      placedByRep: c.rep,
      shipAddress1: ship?.address1 ?? '',
      shipAddress2: ship?.address2 ?? '',
      shipCity: ship?.city ?? '',
      shipState: ship?.state ?? '',
      shipZip: ship?.zip ?? '',
      poNumber: '',
      notes: '',
    },
    ...(addresses.length ? { addresses } : {}),
  }
}

export interface ResumePayload {
  id: string
  label: string
  customerEmail: string | null
  contact: Partial<CheckoutContact>
  notes: string | null
  poNumber: string | null
  requiredShipDate: string | null
  promoCode: string | null
  skipped: number
}

export function resumePayload(o: SavedOrderFull): ResumePayload {
  return {
    id: o.id,
    label: o.label,
    customerEmail: o.customer_email,
    contact: o.contact ?? {},
    notes: o.notes,
    poNumber: o.po_number,
    requiredShipDate: o.required_ship_date,
    promoCode: o.promo_code,
    skipped: o.items.filter((i) => !i.available || !i.product).length,
  }
}

/** "3 days ago" style age for the list (kept until deleted, so age matters). */
export function ageLabel(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000))
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.round(mins / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  if (days < 60) return `${days} day${days === 1 ? '' : 's'} ago`
  const months = Math.round(days / 30)
  return `${months} months ago`
}
