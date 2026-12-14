import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  applyOrderWholesale,
  CASE_BREAK_TIERED_ONLY,
  caseBreakEligible,
  isTieredRule,
  NO_TIER,
  ORDER_WHOLESALE_MIN_CENTS,
  ORDER_WHOLESALE_TIERED_ONLY,
  orderWholesaleEligible,
} from '../lib/order-rules'
import { priceWithPromotion } from '../lib/promotions'

// Wholesale on big orders (2026-12-14): an order of $300+ at the buyer's own
// prices gets the Wholesale price on every line where that's cheaper.

const WHOLESALE_RULE = { discountPct: 50, caseMultiplier: 1.2 }
const EXCLUSIVE = { tierPct: 38, caseMultiplier: 1.5 }
const OW = { minCents: 30000, rule: WHOLESALE_RULE }

describe('who gets it (ORDER_WHOLESALE_TIERED_ONLY / CASE_BREAK_TIERED_ONLY)', () => {
  it('both are tiered only (the user, 2026-12-14)', () => {
    expect(ORDER_WHOLESALE_TIERED_ONLY).toBe(true)
    expect(CASE_BREAK_TIERED_ONLY).toBe(true)
    expect(orderWholesaleEligible(NO_TIER)).toBe(false)
    expect(caseBreakEligible(NO_TIER)).toBe(false)
    expect(orderWholesaleEligible(WHOLESALE_RULE)).toBe(true)
    expect(caseBreakEligible(WHOLESALE_RULE)).toBe(true)
  })

  it('"tiered": a case multiplier or a discount', () => {
    expect(isTieredRule({ discountPct: 50, caseMultiplier: 1.2 })).toBe(true) // Wholesale
    expect(isTieredRule({ discountPct: 38, caseMultiplier: 1.5 })).toBe(true) // Exclusive
    expect(isTieredRule({ discountPct: 10, caseMultiplier: null })).toBe(true) // flat discount
    expect(isTieredRule({ discountPct: 0, caseMultiplier: null })).toBe(false) // Retail
    expect(isTieredRule(NO_TIER)).toBe(false) // rep with no tier picked
  })
})

describe('applyOrderWholesale', () => {
  it('is $300', () => expect(ORDER_WHOLESALE_MIN_CENTS).toBe(30000))

  it('under the line: own prices', () => {
    expect(applyOrderWholesale([29999], [20000], 30000)).toEqual({ totals: [29999], applied: false, savingsCents: 0, reached: false })
  })

  it('at the line: the lower of the two per line', () => {
    expect(applyOrderWholesale([20000, 10000], [12000, 11000], 30000)).toEqual({ totals: [12000, 10000], applied: true, savingsCents: 8000, reached: true })
  })

  it('counted before the cheaper prices, so it never flips back', () => {
    // $310 at retail is $186 at Wholesale: still Wholesale.
    expect(applyOrderWholesale([31000], [18600], 30000).totals).toEqual([18600])
  })
})

describe('priceWithPromotion with Wholesale on big orders', () => {
  // Retail $2.00, case 83c -> Wholesale $1.00.
  const line = (id: string, qty: number, extra: Record<string, unknown> = {}) => ({
    product_id: id, base_total_cents: 200 * qty, unit_price_cents: 200, qty, case_price_cents: 83, ...extra,
  })

  it('a retail buyer under $300 pays retail', () => {
    const r = priceWithPromotion([line('a', 149)], { tierPct: 0, orderWholesale: OW })
    expect(r.totals).toEqual([29800])
    expect(r.wholesaleSavingsCents).toBe(0)
  })

  it('a retail buyer at $300 still pays retail: tiered only (ORDER_WHOLESALE_TIERED_ONLY)', () => {
    const r = priceWithPromotion([line('a', 100), line('b', 50)], { tierPct: 0, orderWholesale: OW })
    expect(r.totals).toEqual([20000, 10000])
    expect(r.wholesaleSavingsCents).toBe(0)
  })

  it('an Exclusive buyer at $300: Wholesale on everything', () => {
    // Exclusive: 83 x 1.5 = 124.5 -> $1.25 a piece.
    const r = priceWithPromotion([line('a', 160), line('b', 80)], { ...EXCLUSIVE, orderWholesale: OW })
    expect(r.totals).toEqual([16000, 8000])
    expect(r.wholesaleSavingsCents).toBe(6000)
    expect(r.subtotalBeforeCents).toBe(24000)
  })

  it('a full case keeps the case price; extras go to Wholesale', () => {
    // Exclusive own: 36 x 83 + 4 x $1.25 = $34.88, + 240 x $1.25 = $334.88 -> over $300.
    const r = priceWithPromotion([line('a', 40, { case_size: 36 }), line('b', 240)], { ...EXCLUSIVE, orderWholesale: OW })
    expect(r.totals).toEqual([36 * 83 + 4 * 100, 24000])
  })

  it('a better tier keeps its price; a hand price is never touched', () => {
    const dist = priceWithPromotion([line('a', 200)], { tierPct: 54, caseMultiplier: 1.1, orderWholesale: OW })
    expect(dist.totals).toEqual([200 * 95]) // 83 x 1.1 = 91.3 -> 95c, below Wholesale's $1.00
    const hand = priceWithPromotion([line('a', 200, { overridden: true, base_total_cents: 40000 })], { tierPct: 0, orderWholesale: OW })
    expect(hand.totals).toEqual([40000])
  })

  it('an Exclusive buyer just under $300 keeps Exclusive', () => {
    // 239 x $1.25 = $298.75.
    expect(priceWithPromotion([line('a', 239)], { ...EXCLUSIVE, orderWholesale: OW }).totals).toEqual([29875])
  })

  it('off when not passed', () => {
    expect(priceWithPromotion([line('a', 200)], { tierPct: 0 }).totals).toEqual([40000])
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
    { id: 'p1', sku: 'A1', name: 'Bow - 1/pk 36bx/cs', price_cents: 200, case_price_cents: 83, stock_qty: 1000, is_active: true, manually_hidden: false, volume_tiers: null },
  ]
  const tiers = [
    { code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: '1.2', active: true },
    { code: 'exclusive', label: 'Exclusive', discount_percent: '38', case_multiplier: '1.5', active: true },
  ]
  const customers = [{ email: 'exclusive@example.com', discount_percent: 0, price_tier_code: 'exclusive' }]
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

const order = (qty: number, email = 'exclusive@example.com') => {
  state.user = { email }
  return POST(new NextRequest('http://x/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: 'p1', qty }],
      contact: { name: 'Buyer', email, shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' },
    }),
  }))
}
const charged = () => state.submitted?.p_subtotal_cents

// Retail $2.00, case 83c: Exclusive $1.25 (83 x 1.5 up to the nickel), Wholesale $1.00.
describe('POST /api/orders with Wholesale on big orders', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
    state.submitted = null
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => vi.unstubAllEnvs())

  it('Exclusive: own price under $300, Wholesale from $300, with the case break too', async () => {
    vi.stubEnv('ORDER_WHOLESALE_PRICING', '1')
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect((await order(35)).status).toBe(200)
    expect(charged()).toBe(35 * 125)
    // 6 cases (216) at 83c + 4 at $1.25 = $184.28: under $300.
    expect((await order(220)).status).toBe(200)
    expect(charged()).toBe(216 * 83 + 4 * 125)
    // 11 cases (396) at 83c + 4 at $1.25 = $333.68: over, the 4 extras at $1.00.
    expect((await order(400)).status).toBe(200)
    expect(charged()).toBe(396 * 83 + 4 * 100)
  })

  it('Exclusive without the case break: $300 is all Wholesale, $298.75 is not', async () => {
    vi.stubEnv('ORDER_WHOLESALE_PRICING', '1')
    expect((await order(240)).status).toBe(200)
    expect(charged()).toBe(240 * 100)
    expect((await order(239)).status).toBe(200)
    expect(charged()).toBe(239 * 125)
  })

  it('a retail buyer (no tier) gets neither: tiered only', async () => {
    vi.stubEnv('ORDER_WHOLESALE_PRICING', '1')
    vi.stubEnv('CASE_BREAK_PRICING', '1')
    expect((await order(400, 'retail@example.com')).status).toBe(200)
    expect(charged()).toBe(400 * 200)
  })

  it('off: own prices as before', async () => {
    expect((await order(240)).status).toBe(200)
    expect(charged()).toBe(240 * 125)
  })
})
