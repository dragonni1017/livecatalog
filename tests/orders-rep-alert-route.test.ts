import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /api/orders with "Show prices only to approved customers" on (migration
// 0093): a buyer who checked out without prices gets a price-free confirmation,
// and the reps' alert (which has prices) can't be replied to them.

const state = vi.hoisted(() => ({
  user: null as null | { email: string; app_metadata?: Record<string, unknown> },
  reps: [] as Record<string, unknown>[],
  customer: [] as Record<string, unknown>[],
}))

vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: true }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/order-emails', () => ({
  notifyReps: async (a: Record<string, unknown>) => { state.reps.push(a) },
  notifyCustomer: async (a: Record<string, unknown>) => { state.customer.push(a) },
}))
vi.mock('../lib/supabase', () => {
  const products = [{ id: 'p1', sku: 'A1', name: 'Bow', price_cents: 200, case_price_cents: 83, stock_qty: 100, is_active: true, manually_hidden: false, volume_tiers: null }]
  const customers = [{ email: 'tiered@example.com', discount_percent: 0, price_tier_code: 'wholesale' }]
  const tiers = [{ code: 'wholesale', label: 'Wholesale', discount_percent: '50', case_multiplier: '1.2', active: true }]
  const from = (table: string) => {
    let rows: Record<string, unknown>[] = table === 'products' ? products : table === 'customers' ? customers : table === 'price_tiers' ? tiers : []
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
  const rpc = async (name: string) => (name === 'submit_order' ? { data: 'order-1', error: null } : { data: null, error: null })
  return { getAdminClient: () => ({ from, rpc }) }
})

const { POST } = await import('../app/api/orders/route')

const order = (email: string) =>
  POST(new NextRequest('http://x/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ productId: 'p1', qty: 3 }],
      contact: { name: 'Buyer', email, shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' },
    }),
  }))

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  state.reps = []
  state.customer = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/orders: who sees prices in the emails', () => {
  it('signed in without a tier (saw no prices): no prices for them, reps warned', async () => {
    state.user = { email: 'notier@example.com' }
    expect((await order('notier@example.com')).status).toBe(200)
    expect(state.customer[0]).toMatchObject({ hidePrices: true })
    expect(state.reps[0]).toMatchObject({ buyerSawPrices: false })
  })

  it('a guest (saw no prices): the same', async () => {
    state.user = null
    expect((await order('guest@example.com')).status).toBe(200)
    expect(state.customer[0]).toMatchObject({ hidePrices: true })
    expect(state.reps[0]).toMatchObject({ buyerSawPrices: false })
  })

  it('a customer with a tier (saw prices): prices in both, as before', async () => {
    state.user = { email: 'tiered@example.com' }
    expect((await order('tiered@example.com')).status).toBe(200)
    expect(state.customer[0]).toMatchObject({ hidePrices: false })
    expect(state.reps[0]).toMatchObject({ buyerSawPrices: true })
  })

  it('a rep placing an order: priced', async () => {
    state.user = { email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
    expect((await order('customer@example.com')).status).toBe(200)
    expect(state.reps[0]).toMatchObject({ buyerSawPrices: true })
  })
})
