import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { caseBreakLineCents } from '../lib/order-rules'
import { priceWithPromotion } from '../lib/promotions'
import { caseBreakSize } from '../lib/customer-pricing'

// Case break (2026-12-14): a FULL case gets the case price; leftover pieces
// stay at the piece price until another full case is bought (the user's
// option A). $1 a piece, 36 to a case at $30.

describe('caseBreakLineCents', () => {
  const PIECE = 100
  const CASE = 8333 / 100 // $30 / 36, per piece

  it('under a case: no break', () => {
    expect(caseBreakLineCents(PIECE, 35, 36, CASE)).toBeNull()
  })

  it('one full case: the case price', () => {
    expect(caseBreakLineCents(100, 36, 36, 83)).toBe(36 * 83)
    expect(Math.round(caseBreakLineCents(PIECE, 36, 36, CASE)!)).toBe(3000)
  })

  it('extras stay at the piece price until another full case', () => {
    expect(caseBreakLineCents(100, 40, 36, 83)).toBe(36 * 83 + 4 * 100)
    expect(caseBreakLineCents(100, 71, 36, 83)).toBe(36 * 83 + 35 * 100)
    expect(caseBreakLineCents(100, 72, 36, 83)).toBe(72 * 83)
  })

  it("doesn't apply without a case size or price, or when the case price isn't cheaper", () => {
    expect(caseBreakLineCents(100, 40, null, 83)).toBeNull()
    expect(caseBreakLineCents(100, 40, 1, 83)).toBeNull()
    expect(caseBreakLineCents(100, 40, 36, null)).toBeNull()
    expect(caseBreakLineCents(100, 40, 36, 100)).toBeNull()
  })
})

describe('priceWithPromotion with a case size', () => {
  const WHOLESALE = { tierPct: 50, caseMultiplier: 1.2 }
  // Retail $2.00, case 83c -> wholesale $1.00 (83 x 1.2 up to the nickel).
  const line = (qty: number, extra: Record<string, unknown> = {}) => ({
    product_id: 'p1', base_total_cents: 200 * qty, unit_price_cents: 200, qty, case_price_cents: 83, case_size: 36, ...extra,
  })

  it('prices full cases at the case price and extras at the tier price', () => {
    expect(priceWithPromotion([line(35)], WHOLESALE).totals).toEqual([3500])
    expect(priceWithPromotion([line(40)], WHOLESALE).totals).toEqual([36 * 83 + 400])
  })

  it('a retail buyer (no tier) pays retail on everything: tiered only (CASE_BREAK_TIERED_ONLY)', () => {
    expect(priceWithPromotion([line(40)], { tierPct: 0 }).totals).toEqual([40 * 200])
  })

  it('is off without a case size, and never touches a hand-priced line', () => {
    expect(priceWithPromotion([line(40, { case_size: null })], WHOLESALE).totals).toEqual([4000])
    expect(priceWithPromotion([line(40, { overridden: true, base_total_cents: 5000 })], WHOLESALE).totals).toEqual([5000])
  })

  it('a promo code only applies when it beats the case-broken total', () => {
    const promo = { code: 'TEN', percent_off: 10, min_subtotal_cents: null }
    // 10% off retail 72 x $2.00 = $129.60, worse than 72 x 83c = $59.76.
    const r = priceWithPromotion([line(72)], { ...WHOLESALE, promo })
    expect(r.totals).toEqual([72 * 83])
    expect(r.applied).toBe(false)
  })
})

describe('caseBreakSize', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('is off unless CASE_BREAK_PRICING=1', () => {
    vi.stubEnv('CASE_BREAK_PRICING', '')
    expect(caseBreakSize('Bow - 1/pk 36bx/cs')).toBeNull()
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect(caseBreakSize('Bow - 1/pk 36bx/cs')).toBe(36)
    expect(caseBreakSize('Bow - 12/pk 3bx/cs cs.36')).toBe(36)
  })

  it("reads no case size from a name without a usable pack spec", () => {
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect(caseBreakSize('Bow')).toBeNull()
    // cs.N disagreeing with pack x boxes stays piece-only (lib/order-units.ts).
    expect(caseBreakSize('Bow - 20/pk 50bx/cs cs.50')).toBeNull()
  })
})

// ── The real order charge (POST /api/orders) ────────────────────────────────

const state = vi.hoisted(() => ({
  submitted: null as null | Record<string, unknown>,
  user: null as null | { email: string },
}))

vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/order-emails', () => ({ notifyReps: async () => {}, notifyCustomer: async () => {} }))
vi.mock('../lib/supabase', () => {
  const products = [
    { id: 'p1', sku: 'A1', name: 'Bow - 1/pk 36bx/cs', price_cents: 200, case_price_cents: 83, stock_qty: 500, is_active: true, manually_hidden: false, volume_tiers: null },
  ]
  const customers = [{ email: 'buyer@example.com', discount_percent: 0, price_tier_code: 'wholesale' }]
  const tiers = [{ code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: '1.2', active: true }]
  const from = (table: string) => {
    let rows: Record<string, unknown>[] =
      table === 'products' ? products : table === 'customers' ? customers : table === 'price_tiers' ? tiers : []
    const b: Record<string, unknown> = {
      select: () => b,
      in: (col: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[col])); return b },
      eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === undefined || r[col] === v); return b },
      is: () => b,
      like: () => b,
      update: () => b,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null, count: 0 }),
    }
    return b
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === 'submit_order') { state.submitted = args; return { data: 'order-1', error: null } }
    return { data: null, error: null }
  }
  return { getAdminClient: () => ({ from, rpc }) }
})

const { POST } = await import('../app/api/orders/route')

const order = (qty: number) =>
  POST(new NextRequest('http://x/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: 'p1', qty }],
      contact: { name: 'Buyer', email: 'buyer@example.com', shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' },
    }),
  }))
const charged = () => (state.submitted?.p_items as { line_total_cents: number }[])[0].line_total_cents

describe('POST /api/orders with the case break', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
    state.submitted = null
    state.user = { email: 'buyer@example.com' }
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.unstubAllEnvs())

  it('charges 1 case at the case price + extras at the Wholesale price when on', async () => {
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect((await order(35)).status).toBe(200)
    expect(charged()).toBe(35 * 100)
    expect((await order(40)).status).toBe(200)
    expect(charged()).toBe(36 * 83 + 4 * 100)
    expect(state.submitted?.p_subtotal_cents).toBe(36 * 83 + 4 * 100)
  })

  it('charges as before when off', async () => {
    vi.stubEnv('CASE_BREAK_PRICING', '')
    expect((await order(40)).status).toBe(200)
    expect(charged()).toBe(40 * 100)
  })
})

describe('caseOffer (line card, price list)', () => {
  afterEach(() => vi.unstubAllEnvs())
  const BOW = { name: 'Bow - 1/pk 12bx/cs', case_price_cents: 600 }
  const WHOLESALE = { discountPct: 50, caseMultiplier: 1.2 }

  it('Wholesale: "Case of 12" at $6.00 when cheaper than the $7.20 piece price', async () => {
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    const { caseOffer } = await import('../lib/customer-pricing')
    expect(caseOffer(BOW, WHOLESALE, 720)).toEqual({ size: 12, caseCents: 600 })
  })

  it('nothing for catalog/retail pricing, no case price, no pack spec, a cheaper piece price, or the switch off', async () => {
    const { caseOffer } = await import('../lib/customer-pricing')
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect(caseOffer(BOW, { discountPct: 0, caseMultiplier: null }, 1200)).toBeNull()
    expect(caseOffer({ ...BOW, case_price_cents: null }, WHOLESALE, 720)).toBeNull()
    expect(caseOffer({ name: 'Bow', case_price_cents: 600 }, WHOLESALE, 720)).toBeNull()
    expect(caseOffer(BOW, WHOLESALE, 600)).toBeNull()
    vi.stubEnv('CASE_BREAK_PRICING', '')
    expect(caseOffer(BOW, WHOLESALE, 720)).toBeNull()
  })
})
