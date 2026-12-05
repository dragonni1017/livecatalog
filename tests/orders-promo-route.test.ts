import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { applyTierDiscount } from '../lib/order-rules'

// POST /api/orders with promo codes, against an in-memory stand-in for the DB.
// Proves the security-sensitive bits: the charge uses better-of pricing, a use
// is claimed atomically BEFORE the order is saved, bad codes save nothing, and
// a failed save gives the use back.

const state = vi.hoisted(() => ({
  promotions: [] as Record<string, unknown>[],
  claimResult: true as boolean,
  submitFails: false,
  calls: [] as { kind: string; name?: string; args?: unknown }[],
  submitted: null as null | Record<string, unknown>,
  orderUpdates: [] as Record<string, unknown>[],
  taxRates: [] as Record<string, unknown>[],
  certs: [] as Record<string, unknown>[],
  user: null as null | { email: string; app_metadata?: Record<string, unknown> },
  gate: false,
  customerMails: [] as Record<string, unknown>[],
}))

// "Show prices only to approved customers" (migration 0093): off unless a test turns it on.
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: state.gate }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/order-emails', () => ({
  notifyReps: async () => {},
  notifyCustomer: async (a: Record<string, unknown>) => { state.customerMails.push(a) },
}))
vi.mock('../lib/supabase', () => {
  const products = [
    { id: 'p1', sku: 'A1', name: 'Bow', price_cents: 50_000, stock_qty: 100, is_active: true, manually_hidden: false, volume_tiers: null },
    { id: 'p2', sku: 'B2', name: 'Box', price_cents: 25_000, stock_qty: 100, is_active: true, manually_hidden: false, volume_tiers: null },
  ]
  const from = (table: string) => {
    let rows: Record<string, unknown>[] =
      table === 'products' ? products
      : table === 'promotions' ? state.promotions
      : table === 'sales_tax_states' ? state.taxRates
      : table === 'resale_certificates' ? state.certs
      : []
    let patch: Record<string, unknown> | null = null
    const b: Record<string, unknown> = {
      select: () => b,
      in: (col: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[col])); return b },
      eq: (col: string, v: unknown) => {
        if (patch) state.orderUpdates.push({ ...patch, [col]: v })
        rows = rows.filter((r) => r[col] === undefined || r[col] === v)
        return b
      },
      is: () => b,
      like: () => b,
      update: (p: Record<string, unknown>) => { patch = p; return b },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null, count: 0 }),
    }
    return b
  }
  const rpc = async (name: string, args: Record<string, unknown>) => {
    state.calls.push({ kind: 'rpc', name, args })
    if (name === 'claim_promotion_use') return { data: state.claimResult, error: null }
    if (name === 'release_promotion_use') return { data: null, error: null }
    if (name === 'submit_order') {
      if (state.submitFails) return { data: null, error: { code: 'XX000', message: 'boom' } }
      state.submitted = args
      return { data: 'order-1', error: null }
    }
    return { data: null, error: null }
  }
  return { getAdminClient: () => ({ from, rpc }) }
})

const { POST } = await import('../app/api/orders/route')

const body = (extra: Record<string, unknown> = {}) => ({
  items: [{ productId: 'p1', qty: 1 }, { productId: 'p2', qty: 2 }],
  contact: { name: 'Buyer', email: 'buyer@example.com', shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' },
  ...extra,
})
// Each request from its own IP: /api/orders allows 10 per 15 minutes per IP.
let ipN = 0
const post = (b: unknown) => POST(new NextRequest('http://x/api/orders', { method: 'POST', body: JSON.stringify(b), headers: { 'x-forwarded-for': `10.0.0.${++ipN}` } }))

const PROMO = {
  id: 'promo-1', code: 'HOLIDAY10', name: 'Holiday', percent_off: '10.00', is_active: true, starts_on: null, ends_on: null,
  scope_kind: 'all', scope_collection_id: null, scope_category_id: null, min_subtotal_cents: null, max_uses: 50, times_used: 3,
}

beforeEach(() => {
  // Without a Supabase URL the route answers in mock mode and skips the DB entirely.
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  state.promotions = [PROMO]
  state.claimResult = true
  state.submitFails = false
  state.calls = []
  state.submitted = null
  state.orderUpdates = []
  state.taxRates = []
  state.certs = []
  state.user = null
  state.gate = false
  state.customerMails = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/orders with a promo code', () => {
  it('no code: unchanged pricing, no claim', async () => {
    const res = await post(body())
    expect(res.status).toBe(200)
    expect(state.calls.some((c) => c.name === 'claim_promotion_use')).toBe(false)
    expect(state.submitted?.p_subtotal_cents).toBe(50_000 + 50_000)
    expect(state.orderUpdates.filter((u) => 'promo_code' in u)).toEqual([])
  })

  it('valid code: claims a use BEFORE saving, charges the discounted lines, records code + savings', async () => {
    const res = await post(body({ promoCode: ' holiday10 ' }))
    expect(res.status).toBe(200)
    const names = state.calls.map((c) => c.name)
    expect(names.indexOf('claim_promotion_use')).toBeLessThan(names.indexOf('submit_order'))
    const expected = applyTierDiscount(50_000, 10) + applyTierDiscount(50_000, 10)
    expect(state.submitted?.p_subtotal_cents).toBe(expected)
    const items = state.submitted?.p_items as { line_total_cents: number }[]
    expect(items.map((i) => i.line_total_cents)).toEqual([applyTierDiscount(50_000, 10), applyTierDiscount(50_000, 10)])
    expect(state.orderUpdates).toContainEqual(expect.objectContaining({ promo_code: 'HOLIDAY10', promo_discount_cents: 100_000 - expected, id: 'order-1' }))
  })

  it('unknown code: 400 and nothing saved or claimed', async () => {
    const res = await post(body({ promoCode: 'NOPE99' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain("NOPE99 isn't a valid code")
    expect(state.calls.map((c) => c.name)).not.toContain('submit_order')
    expect(state.calls.map((c) => c.name)).not.toContain('claim_promotion_use')
  })

  it('expired code: 400, nothing saved', async () => {
    state.promotions = [{ ...PROMO, ends_on: '2020-01-01' }]
    const res = await post(body({ promoCode: 'HOLIDAY10' }))
    expect(res.status).toBe(400)
    expect(state.submitted).toBeNull()
  })

  it('cap reached at claim time (race): 400, nothing saved', async () => {
    state.claimResult = false
    const res = await post(body({ promoCode: 'HOLIDAY10' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('reached its limit')
    expect(state.submitted).toBeNull()
  })

  it('order save fails after the claim: the use is given back', async () => {
    state.submitFails = true
    const res = await post(body({ promoCode: 'HOLIDAY10' }))
    expect(res.status).toBe(500)
    expect(state.calls.filter((c) => c.name === 'release_promotion_use')).toEqual([{ kind: 'rpc', name: 'release_promotion_use', args: { p_id: 'promo-1' } }])
    expect(state.orderUpdates.filter((u) => 'promo_code' in u)).toEqual([])
  })

  it('code below its minimum: order goes through at normal prices, no claim, nothing recorded', async () => {
    state.promotions = [{ ...PROMO, min_subtotal_cents: 999_999 }]
    const res = await post(body({ promoCode: 'HOLIDAY10' }))
    expect(res.status).toBe(200)
    expect(state.submitted?.p_subtotal_cents).toBe(100_000)
    expect(state.calls.map((c) => c.name)).not.toContain('claim_promotion_use')
    expect(state.orderUpdates.filter((u) => 'promo_code' in u)).toEqual([])
  })
})

// Estimated sales tax (lib/sales-tax.ts, migration 0066): recomputed and saved
// by the route, never taken from the client, and a resale certificate only
// counts for a buyer actually signed in as the order email.
describe('POST /api/orders estimated sales tax', () => {
  const saved = () => state.orderUpdates.find((u) => 'tax_exempt_reason' in u)
  const TX_CERT = { email: 'buyer@example.com', state: 'TX', status: 'verified', expires_on: null, replaced_at: null }

  it('no rates set up: saved as not collected, $0', async () => {
    const res = await post(body())
    expect(res.status).toBe(200)
    expect(saved()).toMatchObject({ tax_state: 'TX', tax_estimate_cents: 0, tax_exempt_reason: 'not_collected', id: 'order-1' })
  })

  it('active rate: estimate on the post-pricing subtotal is saved', async () => {
    state.taxRates = [{ state: 'TX', rate_percent: '6.2500', is_active: true }]
    const res = await post(body({ promoCode: 'HOLIDAY10' }))
    expect(res.status).toBe(200)
    const subtotal = state.submitted?.p_subtotal_cents as number
    expect(saved()).toMatchObject({
      tax_state: 'TX', tax_rate_percent: 6.25, tax_estimate_cents: Math.round(subtotal * 0.0625), tax_exempt_reason: null, promo_code: 'HOLIDAY10',
    })
  })

  it("a guest typing a certified customer's email is still taxed", async () => {
    state.taxRates = [{ state: 'TX', rate_percent: 6.25, is_active: true }]
    state.certs = [TX_CERT]
    await post(body())
    expect(saved()).toMatchObject({ tax_estimate_cents: 6250, tax_exempt_reason: null })
  })

  it('signed in as the order email with a verified certificate: exempt', async () => {
    state.taxRates = [{ state: 'TX', rate_percent: 6.25, is_active: true }]
    state.certs = [TX_CERT]
    state.user = { email: 'Buyer@Example.com' }
    await post(body())
    expect(saved()).toMatchObject({ tax_estimate_cents: 0, tax_exempt_reason: 'resale_certificate' })
  })
})

describe('POST /api/orders while prices are for approved customers only (0093)', () => {
  it('a guest still gets an order, priced and saved as usual, but an email without prices', async () => {
    state.gate = true
    const res = await post(body())
    expect(res.status).toBe(200)
    expect(state.submitted?.p_subtotal_cents).toBe(100_000)
    expect(state.customerMails[0]).toMatchObject({ hidePrices: true })
  })

  it('a rep (always priced) and the gate off both keep the prices in the email', async () => {
    state.gate = true
    state.user = { email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
    await post(body())
    state.gate = false
    state.user = null
    await post(body())
    expect(state.customerMails.map((m) => m.hidePrices)).toEqual([false, false])
  })
})
