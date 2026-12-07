// Customer order guides (migration 0100): one saved "usual items" list per
// customer email. Pure rules shared by the customer, admin and rep routes and
// the editor. qty is always PIECES; unit/unitSize only say how it's counted,
// and the unit sizes come from the product's own name (lib/order-units.ts),
// never from the client.
import { piecesPer, unitSizes, unitsOffered, type OrderUnit } from '@/lib/order-units'

export const ORDER_GUIDE_MAX_ITEMS = 200
export const ORDER_GUIDE_NOTE_MAX = 200

export interface GuideItemInput {
  product_id: string
  qty: number
  unit?: OrderUnit
  note?: string | null
}

export interface GuideItemRow {
  product_id: string
  qty: number
  unit: OrderUnit
  unit_size: number | null
  position: number
  note: string | null
}

/** The product as the guide needs it. Prices only when the viewer may see them. */
export interface GuideProduct {
  id: string
  sku: string
  name: string
  image_url: string | null
  stock_qty: number | null
  is_active: boolean
  manually_hidden: boolean
  price_cents: number | null
  case_price_cents: number | null
}

export interface GuideItemView extends GuideItemRow {
  product: GuideProduct | null
  /** Hidden, inactive or deleted: shown as "no longer available", skipped by Add all. */
  available: boolean
}

export const isAvailable = (p: GuideProduct | null | undefined): boolean => !!p && p.is_active && !p.manually_hidden

/**
 * Validates a list of items against the products they name. Returns rows in
 * the given order (position = index) or a readable error. Units the product
 * doesn't offer fall back to pieces; a qty that isn't a whole number of the
 * unit is kept in pieces (same rule as the cart, lib/order-units.ts mergeUnits).
 */
export function validateGuideItems(
  input: unknown,
  products: Map<string, Pick<GuideProduct, 'id' | 'name'>>,
): { ok: true; rows: GuideItemRow[] } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'Items must be a list.' }
  if (input.length > ORDER_GUIDE_MAX_ITEMS) return { ok: false, error: `An order guide holds at most ${ORDER_GUIDE_MAX_ITEMS} items.` }
  const seen = new Set<string>()
  const rows: GuideItemRow[] = []
  for (const raw of input as unknown[]) {
    const r = (raw ?? {}) as Record<string, unknown>
    const id = typeof r.product_id === 'string' ? r.product_id : ''
    const p = products.get(id)
    if (!p) return { ok: false, error: 'One of the products no longer exists.' }
    if (seen.has(id)) continue // same product twice: keep the first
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
    const note = typeof r.note === 'string' ? r.note.trim().slice(0, ORDER_GUIDE_NOTE_MAX) || null : null
    rows.push({ product_id: id, qty, unit, unit_size: unit === 'pc' ? null : size, position: rows.length, note })
  }
  return { ok: true, rows }
}

/** Adds items to an existing list: same product -> pieces add up, unit kept if it still divides. */
export function mergeGuideItems(existing: GuideItemRow[], added: GuideItemRow[]): GuideItemRow[] {
  const out = existing.map((r) => ({ ...r }))
  for (const a of added) {
    const cur = out.find((r) => r.product_id === a.product_id)
    if (!cur) { out.push({ ...a, position: out.length }); continue }
    const qty = cur.qty + a.qty
    const divides = (r: GuideItemRow) => r.unit !== 'pc' && !!r.unit_size && qty % r.unit_size === 0
    const pick = divides(cur) ? cur : divides(a) ? a : null
    cur.qty = qty
    cur.unit = pick ? pick.unit : 'pc'
    cur.unit_size = pick ? pick.unit_size : null
  }
  return out.slice(0, ORDER_GUIDE_MAX_ITEMS).map((r, i) => ({ ...r, position: i }))
}

/** What "Add all to cart" adds: available lines only, pieces + unit like the Add button. */
export function cartLinesFromGuide(items: GuideItemView[]): {
  productId: string; sku: string; name: string; priceCents: number; imageUrl: string | null; qty: number
  unit?: 'pack' | 'case'; unitSize?: number
}[] {
  return items
    .filter((i) => i.available && i.product)
    .map((i) => ({
      productId: i.product!.id,
      sku: i.product!.sku,
      name: i.product!.name,
      // The cart reprices against the session (/api/cart/reprice); 0 when the
      // viewer may not see prices (lib/price-access.ts).
      priceCents: i.product!.price_cents ?? 0,
      imageUrl: i.product!.image_url,
      qty: i.qty,
      ...(i.unit !== 'pc' && i.unit_size ? { unit: i.unit, unitSize: i.unit_size } : {}),
    }))
}
