// Rep quotes (migration 0117): a rep's saved order shared with the customer
// at /quote/<token>. The server prices it like the rep's checkout would (the
// saved price tier, hand prices on their lines) and stores that snapshot, so
// the link shows what was quoted even if prices move later. The customer
// can print it and answer Approve / Ask for changes; the rep then submits
// the saved order as usual. Nothing here creates an order.

import { randomBytes } from 'crypto'
import { buildLineItems } from '@/lib/order-submission'
import { NO_TIER, applyOrderWholesale, caseBreakEligible, caseBreakLineCents, orderWholesaleEligible, tierUnitPriceCents, type TierRule } from '@/lib/order-rules'
import { caseBreakSize, caseMultiplierOf, loadOrderWholesale } from '@/lib/customer-pricing'
import { paidPrice } from '@/lib/order-line-price'
import type { SavedOrderFull } from '@/lib/saved-orders'
import type { getAdminClient } from '@/lib/supabase'
import { QUOTE_MESSAGE_MAX, type QuoteResponse, type ShareState } from '@/lib/quotes-shared'

type Db = ReturnType<typeof getAdminClient>

export interface QuoteLine {
  sku: string
  name: string
  /** Pieces. */
  qty: number
  unit: 'pc' | 'pack' | 'case'
  unit_size: number | null
  unit_price_cents: number
  line_total_cents: number
  /**
   * What the line costs per piece (lib/order-line-price.ts): "$7.20", or
   * "36 @ $6.00 case price + 11 @ $7.20" for a case-break line. Absent on
   * quotes shared before 2026-12-15; the view falls back to unit_price_cents.
   */
  price_label?: string
}

export interface QuoteSnapshot {
  lines: QuoteLine[]
  subtotal_cents: number
  tier_label: string | null
  /** Names of saved lines left out: hidden, inactive or without a price. */
  unavailable: string[]
}

export { QUOTE_MESSAGE_MAX, type QuoteResponse, type ShareState } from '@/lib/quotes-shared'

/** A new link token: 24 random bytes, URL-safe (32 chars). */
export function newShareToken(): string {
  return randomBytes(24).toString('base64url')
}

export function isShareToken(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{32}$/.test(v)
}

/** The customer's answer, checked. */
export function parseResponse(body: unknown): { response: QuoteResponse; message: string | null } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  if (b.response !== 'approved' && b.response !== 'changes') return { error: 'Choose Approve or Ask for changes.' }
  const raw = typeof b.message === 'string' ? b.message.trim() : ''
  if (raw.length > QUOTE_MESSAGE_MAX) return { error: `Please keep the message under ${QUOTE_MESSAGE_MAX} characters.` }
  if (b.response === 'changes' && !raw) return { error: 'Say what you’d like changed.' }
  return { response: b.response, message: raw || null }
}

/**
 * Prices a saved order as the rep's checkout would: base / volume price from
 * the product, the saved tier on top, a line's hand price instead when set.
 * `saved` must carry custom prices (getSaved withPrices: true).
 */
export async function buildQuoteSnapshot(db: Db, saved: SavedOrderFull): Promise<QuoteSnapshot | { error: string }> {
  let rule: TierRule = NO_TIER
  let tierLabel: string | null = null
  if (saved.tier_code) {
    const { data: tier } = await db
      .from('price_tiers')
      .select('label, discount_percent, case_multiplier, active')
      .eq('code', saved.tier_code)
      .maybeSingle()
    if (tier?.active) {
      rule = { discountPct: Number(tier.discount_percent), caseMultiplier: caseMultiplierOf(tier) }
      tierLabel = tier.label ?? saved.tier_code
    }
  }
  const items = saved.items.filter((i) => i.available && i.product)
  const built = await buildLineItems(
    db,
    items.map((i) => ({ productId: i.product_id, qty: i.qty, unit: i.unit })),
  )
  if (built.error !== undefined) return { error: built.error }
  const custom = new Map(items.filter((i) => i.custom_price_cents).map((i) => [i.product_id, i.custom_price_cents as number]))
  // A line at a rule: full cases at the case price, as the order would charge
  // (never a hand price).
  const priceAt = (li: (typeof built.lineItems)[number], r: TierRule) => {
    const hand = custom.get(li.product_id)
    const unit = hand ?? tierUnitPriceCents(li.unit_price_cents, li.case_price_cents, r)
    const caseSize = hand == null && caseBreakEligible(r) ? caseBreakSize(li.name) : null
    return { unit, total: caseBreakLineCents(unit, li.qty, caseSize, li.case_price_cents) ?? unit * li.qty }
  }
  const own = built.lineItems.map((li) => priceAt(li, rule))
  // Wholesale on big orders (lib/order-rules.ts applyOrderWholesale).
  const ow = orderWholesaleEligible(rule) ? await loadOrderWholesale(db) : null
  const atWholesale = ow ? built.lineItems.map((li) => priceAt(li, ow.rule)) : null
  const totals = atWholesale && ow
    ? applyOrderWholesale(own.map((p) => p.total), atWholesale.map((p) => p.total), ow.minCents).totals
    : own.map((p) => p.total)
  const lines: QuoteLine[] = built.lineItems.map((li, i) => ({
    sku: li.sku,
    name: li.name,
    qty: li.qty,
    unit: li.order_unit ?? 'pc',
    unit_size: li.unit_size ?? null,
    unit_price_cents: atWholesale && totals[i] < own[i].total ? atWholesale[i].unit : own[i].unit,
    line_total_cents: totals[i],
    // Cases + extras when the case break applied (lib/order-line-price.ts).
    price_label: paidPrice({ name: li.name, qty: li.qty, line_total_cents: totals[i] }, li.case_price_cents).label,
  }))
  const priced = new Set(built.lineItems.map((li) => li.product_id))
  const unavailable = saved.items
    .filter((i) => !priced.has(i.product_id))
    .map((i) => i.product?.name ?? i.product_id)
  return { lines, subtotal_cents: lines.reduce((n, l) => n + l.line_total_cents, 0), tier_label: tierLabel, unavailable }
}

/** Share state per saved order; empty before migration 0117. Never throws. */
export async function loadShareStates(db: Db, ids: string[]): Promise<Map<string, ShareState>> {
  const out = new Map<string, ShareState>()
  if (!ids.length) return out
  try {
    const { data, error } = await db
      .from('saved_orders')
      .select('id, share_token, shared_at, customer_response, customer_response_at, customer_message')
      .in('id', ids)
    if (error) return out
    for (const r of data ?? []) {
      out.set(r.id as string, {
        token: r.share_token ?? null,
        sharedAt: r.shared_at ?? null,
        response: r.customer_response ?? null,
        respondedAt: r.customer_response_at ?? null,
        message: r.customer_message ?? null,
      })
    }
  } catch {
    /* empty */
  }
  return out
}
