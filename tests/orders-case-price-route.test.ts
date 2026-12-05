import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /api/orders with case-price tiers (migration 0084), against an
// in-memory stand-in for the DB: a tier with a case_multiplier charges
// case x multiplier (up to the nickel) per unit on products with a case
// price, and the old percent off on products without one.

const state = vi.hoisted(() => ({
  submitted: null as null | Record<string, unknown>,
  user: null as null | { id?: string; email: string; app_metadata?: Record<string, unknown> },
  tiers: [] as Record<string, unknown>[],
}))

// Gate off (migration 0093), as before: these tests are about pricing itself.
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/order-emails', () => ({ notifyReps: async () => {}, notifyCustomer: async () => {} }))
vi.mock('../lib/supabase', () => {
  const products = [
    // Retail $3.75, case $1.85 -> wholesale $2.25.
    { id: 'p1', sku: 'A1', name: 'Bow', price_cents: 375, case_price_cents: 185, stock_qty: 100, is_active: true, manually_hidden: false, volume_tiers: null },
    // No case price yet -> the old 50% off the line total.
    { id: 'p2', sku: 'B2', name: 'Box', price_cents: 25_000, case_price_cents: null, stock_qty: 100, is_active: true, manually_hidden: false, volume_tiers: null },
  ]
  const customers = [{ email: 'buyer@example.com', discount_percent: 0, price_tier_code: 'wholesale' }]
  const from = (table: string) => {
    let rows: Record<string, unknown>[] =
      table === 'products' ? products : table === 'customers' ? customers : table === 'price_tiers' ? state.tiers : []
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

const body = {
  items: [{ productId: 'p1', qty: 10 }, { productId: 'p2', qty: 2 }],
  contact: { name: 'Buyer', email: 'buyer@example.com', shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' },
}
const post = (cookie?: string) =>
  POST(new NextRequest('http://x/api/orders', { method: 'POST', body: JSON.stringify(body), headers: cookie ? { cookie } : {} }))
const totals = () => (state.submitted?.p_items as { line_total_cents: number }[]).map((i) => i.line_total_cents)

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  state.submitted = null
  state.user = null
  state.tiers = [{ code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: '1.2', active: true }]
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/orders with case-price tiers', () => {
  it('a signed-in Wholesale customer: case x1.2 per unit, percent off where there is no case price', async () => {
    state.user = { email: 'buyer@example.com' }
    expect((await post()).status).toBe(200)
    expect(totals()).toEqual([225 * 10, 25_000])
    expect(state.submitted?.p_applied_tier_code).toBe('wholesale')
  })

  it("a rep's selected tier prices the same way", async () => {
    state.user = { id: 'rep-1', email: 'rep@example.com', app_metadata: { role: 'rep' } }
    expect((await post('rep_tier=wholesale')).status).toBe(200)
    expect(totals()).toEqual([2250, 25_000])
  })

  it('a guest pays retail', async () => {
    expect((await post()).status).toBe(200)
    expect(totals()).toEqual([3750, 50_000])
  })

  it('a tier without a multiplier keeps the old percent off everywhere', async () => {
    state.tiers = [{ code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: null, active: true }]
    state.user = { email: 'buyer@example.com' }
    expect((await post()).status).toBe(200)
    expect(totals()).toEqual([1875, 25_000])
  })
})
