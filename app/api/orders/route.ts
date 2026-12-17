import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { validateOrderInput, validateOrderMinimum } from '@/lib/order-validation'
import { notifyReps, notifyCustomer } from '@/lib/order-emails'
import { isSignedInAsOrderEmail, tierLabel, usesCasePrice } from '@/lib/order-rules'
import { buildLineItems, insertOrder, saveBackorders, saveOrderUnits } from '@/lib/order-submission'
import { autoAssignOrder } from '@/lib/order-auto-assign'
import { markNeedsApproval, type CustomPriceLine } from '@/lib/manager-approval'
import { emitOrderEventLater } from '@/lib/webhooks'
import { TIER_COOKIE } from '@/lib/rep-tier-shared'
import { caseBreakSize, caseMultiplierOf, loadOrderWholesale, resolveCustomerPricing } from '@/lib/customer-pricing'
import { loadPromotion, priceWithPromotion } from '@/lib/promotions'
import { estimateSalesTax, loadTaxInputs, taxColumns } from '@/lib/sales-tax'
import { todayPacific } from '@/lib/collections'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import { listActiveRepEmails, withRepOnlyCc } from '@/lib/reps'
import { stockHiddenFromCustomers } from '@/lib/stock-visibility'
import { getDisplaySettings } from '@/lib/display-settings'

export const dynamic = 'force-dynamic'

// Each order emails the customer address typed in. Ten per 15 minutes per IP
// is far above a real buyer and stops the endpoint being used as a mail relay
// (per server instance, lib/rate-limit.ts).
const limiter = createRateLimiter({ name: 'orders', limit: 10, windowMs: 15 * 60_000 })

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

export async function POST(request: NextRequest) {
  if (!(await limiter.hit(clientIp(request)))) {
    return NextResponse.json({ error: 'Too many order requests from this connection. Please wait a few minutes and try again.' }, { status: 429 })
  }
  try {
    const body = await request.json()

    // ── 1. Validate input (Django form-validation pattern) ───────────────────
    const validation = validateOrderInput(body)
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: validation.status })
    }
    const { contact, items } = validation

    if (isMockMode()) {
      return NextResponse.json({ referenceCode: 'ORD-MOCK-0001', orderId: 'mock' })
    }

    const db = getAdminClient()

    // ── 2. Re-fetch authoritative product data (never trust client prices) ───
    const built = await buildLineItems(db, items)
    if ('error' in built) {
      return NextResponse.json({ error: built.error }, { status: 500 })
    }
    const { lineItems, outOfStock } = built

    if (lineItems.length === 0) {
      return NextResponse.json(
        { error: 'None of the items in your cart are currently available.' },
        { status: 400 },
      )
    }

    // ── 2b. Apply pricing: a real rep's selected tier overrides any customer
    // file discount for this order (never stacked) — mirrors the header
    // TierSwitcher's display-only cookie, but re-verified here against the
    // actual session and price_tiers table, never trusted from the client.
    let discountPct = 0
    // The tier's case_multiplier (migration 0084): prices from the case price.
    let caseMultiplier: number | null = null
    let repUserId: string | null = null
    let appliedTierCode: string | null = null

    const sessionUser = await getSessionUser()
    const isRep = sessionUser?.app_metadata?.role === 'rep'
    if (isRep) {
      const tierCode = request.cookies.get(TIER_COOKIE)?.value
      if (tierCode) {
        const { data: tier } = await db
          .from('price_tiers')
          .select('code, discount_percent, case_multiplier, active')
          .eq('code', tierCode)
          .maybeSingle()
        if (tier?.active) {
          discountPct = Number(tier.discount_percent)
          caseMultiplier = caseMultiplierOf(tier)
          repUserId = sessionUser!.id
          appliedTierCode = tier.code
          // Attribution comes from the verified session, not client input.
          contact.placedByRep = sessionUser!.email ?? contact.placedByRep
        }
      }
    }

    // ── 2c. A customer directly assigned a price tier (app/admin/customers)
    // gets that tier's pricing, and failing that their flat discount_percent.
    // The tier wins when both are set (never stacked), the same override rule
    // as the rep-tier case above.
    //
    // ONLY when signed in as that customer: the session's email must match
    // the order email. This used to resolve by the typed email alone, with
    // no login, so anyone who knew a tiered customer's email got their
    // pricing on a quote (2026-10-01 /api audit). Guests and mismatched
    // emails get standard pricing, the same as /api/cart/reprice already
    // shows them in the cart. A rep pricing for a customer uses the tier
    // switcher (2b), not the customer's email.
    const orderEmail = contact.email.trim().toLowerCase()
    if (!appliedTierCode && isSignedInAsOrderEmail(sessionUser?.email, orderEmail)) {
      // Same rule as the cart preview and priced price lists (lib/customer-pricing.ts).
      const pricing = await resolveCustomerPricing(db, orderEmail)
      discountPct = pricing.discountPct
      caseMultiplier = pricing.caseMultiplier
      if (pricing.tierCode) appliedTierCode = pricing.tierCode
    }

    // Rep-only per-line price override ("Custom price for this order" on
    // AddToCartButton) -- re-verified against isRep here, never trusted from
    // the client. An overridden line becomes its own final price and is
    // excluded from the tier-discount loop below (the discount doesn't
    // stack on top of a price the rep already set directly).
    const overriddenProductIds = new Set<string>()
    // The hand-priced lines, for the manager approval hold (migration 0112).
    const customPriceLines: CustomPriceLine[] = []
    if (isRep) {
      for (const item of items) {
        const override = item.unitPriceOverrideCents
        if (typeof override !== 'number') continue
        const li = lineItems.find((l) => l.product_id === item.productId)
        if (!li) continue
        customPriceLines.push({ sku: li.sku, name: li.name, qty: li.qty, unit_price_cents: override, list_unit_price_cents: li.unit_price_cents })
        li.unit_price_cents = override
        li.line_total_cents = override * li.qty
        overriddenProductIds.add(li.product_id)
      }
    }

    // ── 2d. Tier/customer pricing, then an optional promo code ───────────────
    // lib/promotions.ts: per line the better of the tier price and the promo
    // price, never stacked; hand-priced (rep override) lines are left alone.
    // An unknown / expired / used-up code is refused so the buyer isn't
    // surprised; a valid code that saves nothing here is simply not applied.
    let promo: { id: string; code: string } | null = null
    let eligible: Set<string> | null = null
    let promoArg: Parameters<typeof priceWithPromotion>[1]['promo'] = null
    const rawPromo = (body as { promoCode?: unknown })?.promoCode
    if (typeof rawPromo === 'string' && rawPromo.trim()) {
      const loaded = await loadPromotion(db, rawPromo, lineItems.map((li) => li.product_id))
      if (!loaded.promotion) {
        return NextResponse.json({ error: `${loaded.reason} Remove the code to place your order.` }, { status: 400 })
      }
      promo = { id: loaded.promotion.id, code: loaded.promotion.code }
      promoArg = loaded.promotion
      eligible = loaded.eligible
    }
    const pricing = priceWithPromotion(
      lineItems.map((li) => ({
        product_id: li.product_id,
        base_total_cents: li.line_total_cents,
        overridden: overriddenProductIds.has(li.product_id),
        unit_price_cents: li.unit_price_cents,
        qty: li.qty,
        case_price_cents: li.case_price_cents,
        case_size: caseBreakSize(li.name),
      })),
      {
        tierPct: discountPct,
        caseMultiplier,
        promo: promoArg,
        eligible: eligible ? (id) => eligible!.has(id) : undefined,
        orderWholesale: await loadOrderWholesale(db),
      },
    )
    lineItems.forEach((li, i) => {
      li.line_total_cents = pricing.totals[i]
    })
    const promoApplied = !!promo && pricing.applied

    const subtotalCents = lineItems.reduce((sum, li) => sum + li.line_total_cents, 0)

    // "Show prices only to approved customers" (migration 0093): a buyer who
    // may not see prices sent a request without them, so the minimum (which
    // they couldn't check) isn't applied, and their confirmation email has no
    // prices. Prices are still computed and saved for staff, as always.
    const { getPriceAudience } = await import('@/lib/price-access')
    const buyerSeesPrices = (await getPriceAudience(db, { user: sessionUser })) === 'priced'

    // ── 3. Enforce order minimum ─────────────────────────────────────────────
    const minErr = buyerSeesPrices ? validateOrderMinimum(subtotalCents) : null
    if (minErr) {
      return NextResponse.json({ error: minErr.error }, { status: minErr.status })
    }

    // ── 3b. Estimated sales tax (lib/sales-tax.ts) ─────────────────────────────
    // Recomputed here, never taken from the cart. Only an estimate for the
    // quote: QuickBooks charges the real tax on the invoice. A resale
    // certificate counts only for a buyer signed in as the order email, or a
    // rep pricing for that customer, never for a guest's typed email.
    const certEmail = isRep || isSignedInAsOrderEmail(sessionUser?.email, orderEmail) ? orderEmail : null
    const taxInputs = await loadTaxInputs(db, certEmail)
    const tax = estimateSalesTax({ shipState: contact.shipState, subtotalCents, ...taxInputs, today: todayPacific() })

    // Take one use of the code atomically (usage cap). Given back below if the
    // order insert fails.
    if (promoApplied) {
      const { data: claimed, error: claimErr } = await db.rpc('claim_promotion_use', { p_id: promo!.id })
      if (claimErr) {
        console.error('[orders] promo claim failed:', claimErr.message)
        return NextResponse.json({ error: 'Could not apply the promo code. Please try again.' }, { status: 500 })
      }
      if (!claimed) {
        return NextResponse.json({ error: `${promo!.code} has reached its limit. Remove the code to place your order.` }, { status: 400 })
      }
    }

    // ── 4. Atomically insert order + items via RPC (Django atomic() pattern) ─
    const inserted = await insertOrder({
      db,
      contact,
      lineItems,
      subtotalCents,
      repUserId,
      appliedTierCode,
      appliedTierDiscountPercent: appliedTierCode ? discountPct : null,
    })
    if (!inserted.ok && promoApplied) {
      await db.rpc('release_promotion_use', { p_id: promo!.id })
    }
    if (inserted.ok) {
      // Recorded after the insert (insert_order's RPC signature is unchanged).
      // Best-effort: the prices are already final either way, and an order
      // without a saved estimate just shows no tax line.
      const { error: extrasErr } = await db
        .from('order_requests')
        .update({
          ...taxColumns(tax),
          ...(promoApplied ? { promo_code: promo!.code, promo_discount_cents: pricing.promoDiscountCents } : {}),
        })
        .eq('id', inserted.orderId)
      if (extrasErr) console.error('[orders] could not record promo/tax on order:', extrasErr.message)
      await saveBackorders(db, inserted.orderId, lineItems)
      await saveOrderUnits(db, inserted.orderId, lineItems)
      // Rep hand prices hold the order for an admin's approval before it can
      // be converted / keyed into QuickBooks (migration 0112).
      if (customPriceLines.length && !(await markNeedsApproval(db, inserted.orderId, customPriceLines))) {
        console.error(`[orders] could not mark ${inserted.referenceCode} for manager approval (custom prices on ${customPriceLines.length} lines)`)
      }
    }
    if (!inserted.ok) {
      return NextResponse.json({ error: inserted.error }, { status: inserted.status })
    }
    const { orderId, referenceCode } = inserted

    // The column default (migration 0053) minted the order's link token. Read
    // it back for the confirmation email. If this fails, the email still goes
    // out with a plain link, which asks the customer to sign in.
    const { data: tokenRow } = await db
      .from('order_requests')
      .select('access_token')
      .eq('id', orderId)
      .maybeSingle()
    const accessToken: string | null = tokenRow?.access_token ?? null

    // ── 5. Side effects after commit (Django on_commit() pattern) ────────────
    // These run after the transaction has committed — never block the response
    // and never roll back the order on failure.
    void db
      .from('cart_sessions')
      .update({ order_placed_at: new Date().toISOString() })
      .eq('email', contact.email.trim())
      .is('order_placed_at', null)

    // Order emails are only CC'd to real reps (lib/reps.ts); the form's CC
    // fields are public input. If the rep list can't be read, nobody is CC'd.
    const repEmails = await listActiveRepEmails(db).catch((err) => {
      console.error('[orders] could not load reps; order emails go without CC:', err)
      return [] as string[]
    })
    const mailContact = withRepOnlyCc(contact, repEmails)

    await Promise.allSettled([
      notifyReps({
        referenceCode, contact: mailContact, lineItems, subtotalCents, outOfStock, discountPct,
        // A case-priced tier isn't a flat percent, so say which tier priced it.
        pricingNote: caseMultiplier && appliedTierCode && lineItems.some((li) => usesCasePrice({ discountPct, caseMultiplier }, li.case_price_cents))
          ? `${tierLabel(appliedTierCode)} tier pricing applied`
          : undefined,
        tax: taxColumns(tax),
        buyerSawPrices: buyerSeesPrices,
      }),
      notifyCustomer({ referenceCode, accessToken, contact: mailContact, lineItems, subtotalCents, tax: taxColumns(tax), hidePrices: !buyerSeesPrices, hideBackorders: stockHiddenFromCustomers(await getDisplaySettings()) }),
      // Owner for follow-up (docs/ORDER-FOLLOW-UP-PLAN.md part 2). Catches its own errors.
      autoAssignOrder(db, orderId),
    ]).then((results) => {
      const labels = ['rep notification', 'customer confirmation', 'auto-assign']
      results.forEach((r, i) => {
        if (r.status === 'rejected') console.error(`[orders] ${labels[i]} failed (order still saved):`, r.reason)
      })
    })

    // Outbound webhooks (migration 0113), after the response is sent.
    emitOrderEventLater(db, 'order.created', orderId)

    return NextResponse.json({ referenceCode, orderId })
  } catch (err) {
    console.error('[orders] unexpected error:', err)
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
  }
}
