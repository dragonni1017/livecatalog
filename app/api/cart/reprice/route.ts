import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { buildLineItems } from '@/lib/order-submission'
import { NO_TIER, caseBreakEligible, caseBreakLineCents, orderWholesaleEligible, tierUnitPriceCents, type TierRule } from '@/lib/order-rules'
import { TIER_COOKIE } from '@/lib/rep-tier-shared'
import { caseBreakSize, caseMultiplierOf, loadOrderWholesale, resolveCustomerPricing } from '@/lib/customer-pricing'
import { loadPromotion, priceWithPromotion } from '@/lib/promotions'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import { getPriceAudience } from '@/lib/price-access'
import { getDisplaySettings } from '@/lib/display-settings'
import { isStaffRole, stockHiddenFromCustomers } from '@/lib/stock-visibility'
import { unitSizes, type UnitSizes } from '@/lib/order-units'

export const dynamic = 'force-dynamic'

// Promo-code guessing: only FAILED codes count, so a cart re-pricing with a
// valid code on every quantity change is never limited. Ten wrong codes in 10
// minutes pauses code checks for that IP for 10 minutes (per server instance).
const promoFailures = createRateLimiter({ name: 'promo-failures', limit: 10, windowMs: 10 * 60_000 })
const promoBlockedUntil = new Map<string, number>()
const PROMO_PAUSE_MS = 10 * 60_000

interface IncomingItem {
  productId: string
  qty: number
}

// POST /api/cart/reprice — { items: [{productId, qty}] } -> current
// authoritative unit price per productId, with the CURRENT session's
// rep-tier discount (if any) applied.
//
// The cart's stored priceCents is a snapshot frozen at add-time (see
// lib/cart-context.tsx) -- nothing before this re-synced it, so a rep who
// added items at a discount and then logged out kept seeing that discounted
// price in the cart indefinitely (a refresh of the product listing fixed
// itself via useTierDiscount(), but the cart's own frozen numbers never
// did). The real order was never at risk -- app/api/orders/route.ts
// independently re-derives price + discount from the verified session at
// submit time, ignoring whatever the client cart shows -- but showing a
// stale discounted price after logout is confusing and worth keeping
// honest. Called on cart mount + pageshow, same pattern as TierSwitcher.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const items: IncomingItem[] = Array.isArray(body.items)
      ? body.items.filter(
          (i: unknown): i is IncomingItem =>
            !!i &&
            typeof (i as IncomingItem).productId === 'string' &&
            Number.isFinite((i as IncomingItem).qty) &&
            (i as IncomingItem).qty > 0,
        )
      : []
    if (items.length === 0) return NextResponse.json({ prices: {} })

    const db = getAdminClient()
    const built = await buildLineItems(db, items)
    if ('error' in built) {
      return NextResponse.json({ error: built.error }, { status: 500 })
    }

    let rule: TierRule = NO_TIER
    const sessionUser = await getSessionUser()
    if (sessionUser?.app_metadata?.role === 'rep') {
      const tierCode = request.cookies.get(TIER_COOKIE)?.value
      if (tierCode) {
        const { data: tier } = await db
          .from('price_tiers')
          .select('discount_percent, case_multiplier, active')
          .eq('code', tierCode)
          .maybeSingle()
        if (tier?.active) rule = { discountPct: Number(tier.discount_percent), caseMultiplier: caseMultiplierOf(tier) }
      }
    } else if (sessionUser?.email) {
      // A logged-in customer's own pricing (assigned tier, else flat
      // discount) — the same helper as the real order charge in
      // app/api/orders/route.ts, never the client cookie.
      const p = await resolveCustomerPricing(db, sessionUser.email)
      rule = { discountPct: p.discountPct, caseMultiplier: p.caseMultiplier }
    }
    const discountPct = rule.discountPct

    const prices: Record<string, number> = {}
    // Case break (CASE_BREAK_PRICING): pieces per case and the case price per
    // piece, so the cart totals full cases at the case price with the same
    // function as the order (lib/order-rules.ts caseBreakLineCents). Only
    // products where a full case is actually cheaper are listed.
    const caseBreaks: Record<string, { caseSize: number; caseCents: number }> = {}
    // Wholesale on big orders (ORDER_WHOLESALE_PRICING): the Wholesale piece
    // price where it beats this buyer's, so the cart can apply
    // lib/order-rules.ts applyOrderWholesale itself as quantities change.
    const orderWholesale = orderWholesaleEligible(rule) ? await loadOrderWholesale(db) : null
    const wholesale = { minCents: orderWholesale?.minCents ?? 0, prices: {} as Record<string, number>, caseBreaks: {} as typeof caseBreaks }
    for (const li of built.lineItems) {
      prices[li.product_id] = tierUnitPriceCents(li.unit_price_cents, li.case_price_cents, rule)
      const caseSize = caseBreakSize(li.name)
      const kase = li.case_price_cents
      if (caseSize && kase && caseBreakEligible(rule) && caseBreakLineCents(prices[li.product_id], caseSize, caseSize, kase) != null) {
        caseBreaks[li.product_id] = { caseSize, caseCents: kase }
      }
      if (orderWholesale) {
        const w = tierUnitPriceCents(li.unit_price_cents, li.case_price_cents, orderWholesale.rule)
        if (w < prices[li.product_id]) wholesale.prices[li.product_id] = w
        if (caseSize && kase && caseBreakEligible(orderWholesale.rule) && caseBreakLineCents(w, caseSize, caseSize, kase) != null) {
          wholesale.caseBreaks[li.product_id] = { caseSize, caseCents: kase }
        }
      }
    }

    // Optional promo code: the same better-of rule and function as the real
    // charge (lib/promotions.ts), reported as a separate saving so the cart's
    // per-item prices stay as they are. `customPrice` lines (a rep's hand
    // price) are excluded here for display; the order route re-verifies.
    let promo: { code: string; applied: boolean; discountCents: number; percentOff?: number; reason?: string } | undefined
    if (typeof body.promoCode === 'string' && body.promoCode.trim()) {
      const custom = new Set(
        (Array.isArray(body.items) ? body.items : [])
          .filter((i: { customPrice?: unknown; productId?: unknown }) => i?.customPrice === true && typeof i.productId === 'string')
          .map((i: { productId: string }) => i.productId),
      )
      const code = String(body.promoCode).trim().toUpperCase()
      const ip = clientIp(request)
      const blocked = (promoBlockedUntil.get(ip) ?? 0) > Date.now()
      const loaded = blocked ? null : await loadPromotion(db, body.promoCode, built.lineItems.map((li) => li.product_id))
      if (!loaded) {
        promo = { code, applied: false, discountCents: 0, reason: 'Too many promo code attempts. Please try again in a few minutes.' }
      } else if (!loaded.promotion) {
        if (!(await promoFailures.hit(ip))) {
          promoBlockedUntil.set(ip, Date.now() + PROMO_PAUSE_MS)
          if (promoBlockedUntil.size > 10_000) promoBlockedUntil.clear()
        }
        promo = { code, applied: false, discountCents: 0, reason: loaded.reason }
      } else {
        const r = priceWithPromotion(
          built.lineItems.map((li) => ({
            product_id: li.product_id,
            base_total_cents: li.line_total_cents,
            overridden: custom.has(li.product_id),
            unit_price_cents: li.unit_price_cents,
            qty: li.qty,
            case_price_cents: li.case_price_cents,
            case_size: caseBreakSize(li.name),
          })),
          { tierPct: discountPct, caseMultiplier: rule.caseMultiplier, promo: loaded.promotion, eligible: (id) => loaded.eligible.has(id), orderWholesale },
        )
        promo = {
          code: loaded.promotion.code,
          applied: r.applied,
          discountCents: r.promoDiscountCents,
          percentOff: Number(loaded.promotion.percent_off),
          reason: r.reason,
        }
      }
    }
    // Asked about but not priced: inactive, hidden or $0 (buildLineItems drops
    // them, and the real order will too). The cart marks these lines rather
    // than letting them vanish from the order unannounced.
    const unavailable = [...new Set(items.map((i) => i.productId))].filter((id) => !(id in prices))
    // Units per line over stock, for the cart's Backorder badge. Not the stock
    // level as such, though qty minus this gives it for a backordered line;
    // telling the buyer what's backordered can't avoid that.
    // None while stock is hidden from customers (lib/stock-visibility.ts),
    // unless a rep/admin asks: the badge gives the stock level away.
    const hideStock = stockHiddenFromCustomers(await getDisplaySettings()) && !isStaffRole(sessionUser?.app_metadata?.role)
    const backorders = hideStock ? {} : Object.fromEntries(
      built.lineItems.filter((li) => li.backorder_qty > 0).map((li) => [li.product_id, li.backorder_qty]),
    )
    // Piece / pack / case sizes from each product's own name, so the cart can
    // offer changing a line's unit (lib/order-units.ts). Quantities only, so
    // safe to send even when prices are hidden.
    const units: Record<string, UnitSizes> = {}
    for (const li of built.lineItems) {
      const sz = unitSizes(li.name)
      if (sz.pack || sz.case) units[li.product_id] = sz
    }
    // "Show prices only to approved customers" (migration 0093): someone not
    // priced gets availability and backorders but no prices, and no promo
    // amount (that would give the prices away). The cart then shows items only.
    if ((await getPriceAudience(db, { user: sessionUser })) !== 'priced') {
      const hiddenPromo = promo ? { code: promo.code, applied: promo.applied, discountCents: 0, reason: promo.reason } : undefined
      return NextResponse.json({ prices: {}, unavailable, backorders, units, pricesHidden: true, ...(hiddenPromo ? { promo: hiddenPromo } : {}) })
    }
    return NextResponse.json({
      prices, unavailable, backorders, units, caseBreaks,
      ...(orderWholesale ? { orderWholesale: wholesale } : {}),
      ...(promo ? { promo } : {}),
    })
  } catch (err) {
    console.error('[cart/reprice] error:', err)
    return NextResponse.json({ error: 'Reprice failed' }, { status: 500 })
  }
}
