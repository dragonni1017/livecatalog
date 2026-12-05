/**
 * Shared order-build/insert core, used by both the public order path
 * (app/api/orders/route.ts) and the rep order path (app/rep/api/orders/route.ts)
 * so the two never independently drift on how a price/discount gets computed
 * and persisted — this is a security-sensitive path (discount math).
 */
import { getAdminClient } from '@/lib/supabase'
import { getEffectivePrice, type VolumeTier } from '@/lib/order-rules'
import type { IncomingItem } from '@/lib/order-validation'
import type { CheckoutContact } from '@/lib/types'
import { resolveOrderUnit } from './order-units'

type Db = ReturnType<typeof getAdminClient>

export interface LineItem {
  product_id: string
  sku: string
  name: string
  unit_price_cents: number
  qty: number
  line_total_cents: number
  // Units over stock when built (0 = fully in stock). Quotes may exceed stock;
  // the rep confirms timing. Saved to order_items.backorder_qty by
  // saveBackorders() -- submit_order() ignores this key.
  backorder_qty: number
  // products.case_price_cents, for case-price tiers (lib/order-rules.ts
  // tierUnitPriceCents). submit_order() ignores this key too.
  case_price_cents?: number | null
  // How the buyer counted qty (lib/order-units.ts), checked against the
  // product's name: 'pack' / 'case' + pieces in one, or absent for pieces.
  // qty stays pieces. Saved by saveOrderUnits(); submit_order() ignores it.
  order_unit?: 'pack' | 'case'
  unit_size?: number
}

/** Units of a line not covered by stock (negative stock counts as none). */
export function backorderQty(qty: number, stockQty: number | null): number {
  return Math.max(0, qty - Math.max(0, stockQty ?? 0))
}

// ── 1. Re-fetch authoritative product data and build line items ────────────
// Never trust client-submitted prices. Volume-tier pricing (per-SKU qty
// breaks) is applied here; any further discount (customer file % or rep
// tier %) is layered on top by the caller.
export async function buildLineItems(
  db: Db,
  items: IncomingItem[],
): Promise<{ lineItems: LineItem[]; outOfStock: string[]; error?: undefined } | { error: string }> {
  const { data: products, error: prodErr } = await db
    .from('products')
    .select('id, sku, name, price_cents, case_price_cents, stock_qty, is_active, manually_hidden, volume_tiers')
    .in('id', items.map((i) => i.productId))

  if (prodErr) {
    console.error('[order-submission] product lookup failed:', prodErr.message)
    return { error: 'Could not validate cart. Please try again.' }
  }

  const byId = new Map((products ?? []).map((p) => [p.id, p]))
  const lineItems: LineItem[] = []
  const outOfStock: string[] = []

  for (const item of items) {
    const p = byId.get(item.productId)
    if (!p || !p.is_active || p.manually_hidden) continue
    // Never sell at $0. Every unhide path refuses an unpriced product and the
    // sync hides one whose price is cleared, but this is where a free line
    // would actually land on an order, so it is checked here too, on the
    // effective price (a volume tier can be 0 as well as the base). Dropped
    // like a hidden product: the cart's reprice and the order both omit it.
    const unitPrice = getEffectivePrice(p.price_cents, item.qty, p.volume_tiers as VolumeTier[] | null)
    if (!(p.price_cents > 0) || !(unitPrice > 0)) {
      console.warn(`[order-submission] dropped ${p.sku}: no price (base ${p.price_cents}, effective ${unitPrice})`)
      continue
    }
    const backorder = backorderQty(item.qty, p.stock_qty)
    if (backorder > 0) {
      outOfStock.push(`${p.sku} (${p.name}) — ${backorder} backordered (${Math.max(0, p.stock_qty)} in stock, ${item.qty} requested)`)
    }
    // The client's unit is a display choice only: re-derived from this
    // product's own name, and dropped if qty isn't a whole number of it.
    const u = resolveOrderUnit(p.name, item.unit, item.qty)
    lineItems.push({
      product_id: p.id, sku: p.sku, name: p.name,
      unit_price_cents: unitPrice, qty: item.qty,
      line_total_cents: unitPrice * item.qty,
      backorder_qty: backorder,
      case_price_cents: p.case_price_cents ?? null,
      ...(u.unit === 'pc' ? {} : { order_unit: u.unit, unit_size: u.size }),
    })
  }

  return { lineItems, outOfStock }
}

// ── 2. Reference code ────────────────────────────────────────────────────
// ORD-<year>[-<TIER>]-<4-digit sequence>. Sequence derived from this year's
// order count — the `like` filter only anchors the `ORD-<year>-` prefix, so
// it still counts correctly regardless of any tier infix. The
// reference_code unique constraint guards against concurrent collisions;
// the caller retries with the next number on a 23505 violation. A rep order
// gets its tier inserted as a 3-letter abbreviation (e.g. ORD-2026-WHO-0011,
// distribution_chain -> DIS) so the tier is visible anywhere the reference
// code alone is shown (emails, admin list, order-status page) without
// needing to look up applied_tier_code.
export async function nextReferenceCode(db: Db, attempt: number, tierCode?: string | null): Promise<string> {
  const year = new Date().getFullYear()
  const { count } = await db
    .from('order_requests')
    .select('id', { count: 'exact', head: true })
    .like('reference_code', `ORD-${year}-%`)
  const seq = (count ?? 0) + 1 + attempt
  const seqStr = String(seq).padStart(4, '0')
  if (!tierCode) return `ORD-${year}-${seqStr}`
  const abbrev = tierCode.slice(0, 3).toUpperCase()
  return `ORD-${year}-${abbrev}-${seqStr}`
}

// ── 3. Atomically insert order + items via the submit_order() RPC ──────────
export interface InsertOrderArgs {
  db: Db
  contact: CheckoutContact
  lineItems: LineItem[]
  subtotalCents: number
  repUserId?: string | null
  appliedTierCode?: string | null
  appliedTierDiscountPercent?: number | null
}

export type InsertOrderResult =
  | { ok: true; orderId: string; referenceCode: string }
  | { ok: false; error: string; status: number }

export async function insertOrder(args: InsertOrderArgs): Promise<InsertOrderResult> {
  const { db, contact, lineItems, subtotalCents, repUserId, appliedTierCode, appliedTierDiscountPercent } = args

  let orderId: string | null = null
  let referenceCode = ''
  for (let attempt = 0; attempt < 3 && !orderId; attempt++) {
    referenceCode = await nextReferenceCode(db, attempt, appliedTierCode)
    const { data, error } = await db.rpc('submit_order', {
      p_reference_code:                referenceCode,
      p_customer_name:                 contact.name.trim(),
      p_customer_email:                contact.email.trim().toLowerCase(),
      p_customer_phone:                contact.phone?.trim() || null,
      p_customer_company:              contact.company?.trim() || null,
      p_notes:                         contact.notes?.trim() || null,
      p_subtotal_cents:                subtotalCents,
      p_placed_by_rep:                 contact.placedByRep?.trim() || null,
      p_po_number:                     contact.poNumber?.trim() || null,
      p_items:                         lineItems,
      p_rep_user_id:                   repUserId ?? null,
      p_applied_tier_code:             appliedTierCode ?? null,
      p_applied_tier_discount_percent: appliedTierDiscountPercent ?? null,
      p_ship_address1:                 contact.shipAddress1?.trim() || null,
      p_ship_address2:                 contact.shipAddress2?.trim() || null,
      p_ship_city:                     contact.shipCity?.trim() || null,
      p_ship_state:                    contact.shipState?.trim() || null,
      p_ship_zip:                      contact.shipZip?.trim() || null,
    })
    if (!error) {
      orderId = data as string
    } else if (error.code === '23505') {
      continue // duplicate reference_code — retry with next number
    } else {
      console.error('[order-submission] submit_order rpc failed:', error.message)
      return { ok: false, error: 'Could not submit your request. Please try again.', status: 500 }
    }
  }

  if (!orderId) {
    return { ok: false, error: 'Could not generate an order reference. Please try again.', status: 500 }
  }

  return { ok: true, orderId, referenceCode }
}

// ── 4b. Record the unit each line was ordered in ─────────────────────────
// Same pattern as saveBackorders below: one UPDATE per pack/case line, after
// submit_order(). Best-effort: before migration 0094 the columns don't exist,
// the update fails and is only logged, and the order (in pieces) stands.
export async function saveOrderUnits(db: Db, orderId: string, lineItems: LineItem[]): Promise<void> {
  for (const li of lineItems) {
    if (!li.order_unit || !li.unit_size) continue
    const { error } = await db
      .from('order_items')
      .update({ order_unit: li.order_unit, unit_size: li.unit_size })
      .eq('order_id', orderId)
      .eq('product_id', li.product_id)
    if (error) {
      console.error(`[order-submission] could not save the order unit for ${li.sku}:`, error.message)
      return // the same error for every line (e.g. columns not there yet)
    }
  }
}

// ── 4. Record backorders on the saved lines ────────────────────────────────
// After submit_order() (its signature stays as is): one UPDATE per
// backordered line, usually none. Best-effort, like the promo/tax columns:
// the order already stands, and the rep email lists backorders either way.
export async function saveBackorders(db: Db, orderId: string, lineItems: LineItem[]): Promise<void> {
  for (const li of lineItems) {
    if (li.backorder_qty <= 0) continue
    const { error } = await db
      .from('order_items')
      .update({ backorder_qty: li.backorder_qty })
      .eq('order_id', orderId)
      .eq('product_id', li.product_id)
    if (error) console.error(`[order-submission] could not save backorder for ${li.sku}:`, error.message)
  }
}
