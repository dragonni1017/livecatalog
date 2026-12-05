import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /api/orders with a piece / pack / case choice (lib/order-units.ts,
// migration 0094): quantities are always pieces; the unit is re-checked
// against the product's own name and saved per line, and an order still
// saves when the unit columns don't exist yet.

const state = vi.hoisted(() => ({
  submitted: null as null | Record<string, unknown>,
  unitUpdates: [] as { payload: Record<string, unknown>; filters: [string, unknown][] }[],
  unitColumnsMissing: false,
}))

vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false }) }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => null }))
vi.mock('../lib/order-emails', () => ({ notifyReps: async () => {}, notifyCustomer: async () => {} }))
vi.mock('../lib/order-auto-assign', () => ({ autoAssignOrder: async () => {} }))
vi.mock('../lib/supabase', () => {
  const products = [
    { id: 'p1', sku: 'A1', name: 'Glitter Bottle - 12/pk 10bx/cs cs.120', price_cents: 150, case_price_cents: 75, stock_qty: 1000, is_active: true, manually_hidden: false, volume_tiers: null },
    // cs.N counts boxes here: ambiguous, so piece-only.
    { id: 'p2', sku: 'B2', name: 'Paper - 20/pk 50bx/cs cs.50', price_cents: 100, case_price_cents: 50, stock_qty: 1000, is_active: true, manually_hidden: false, volume_tiers: null },
  ]
  const from = (table: string) => {
    let rows: Record<string, unknown>[] = table === 'products' ? products : []
    let payload: Record<string, unknown> | null = null
    const filters: [string, unknown][] = []
    const b: Record<string, unknown> = {
      select: () => b,
      in: (col: string, vals: unknown[]) => { rows = rows.filter((r) => vals.includes(r[col])); return b },
      eq: (col: string, v: unknown) => { filters.push([col, v]); rows = rows.filter((r) => r[col] === undefined || r[col] === v); return b },
      is: () => b,
      like: () => b,
      update: (p: Record<string, unknown>) => { payload = p; return b },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => void) => {
        if (table === 'order_items' && payload && 'order_unit' in payload) {
          state.unitUpdates.push({ payload, filters })
          return resolve({ data: null, error: state.unitColumnsMissing ? { message: 'column "order_unit" does not exist' } : null })
        }
        return resolve({ data: rows, error: null, count: 0 })
      },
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

const contact = { name: 'Buyer', email: 'buyer@example.com', shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' }
let ip = 0
const post = (items: unknown[]) =>
  POST(new NextRequest('http://x/api/orders', { method: 'POST', body: JSON.stringify({ items, contact }), headers: { 'x-forwarded-for': `10.9.0.${++ip}` } }))
const submittedItems = () => state.submitted?.p_items as { product_id: string; qty: number; line_total_cents: number }[]

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  state.submitted = null
  state.unitUpdates = []
  state.unitColumnsMissing = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('POST /api/orders with order units', () => {
  it('2 cases = 240 pieces at the same per-piece price; the unit is saved on the line', async () => {
    expect((await post([{ productId: 'p1', qty: 240, unit: 'case' }])).status).toBe(200)
    expect(submittedItems()).toMatchObject([{ product_id: 'p1', qty: 240, line_total_cents: 150 * 240 }])
    expect(state.unitUpdates).toEqual([{ payload: { order_unit: 'case', unit_size: 120 }, filters: [['order_id', 'order-1'], ['product_id', 'p1']] }])
  })

  it('a size from the client is ignored: sizes come from the product name', async () => {
    expect((await post([{ productId: 'p1', qty: 24, unit: 'pack', unitSize: 999 }])).status).toBe(200)
    expect(state.unitUpdates[0].payload).toEqual({ order_unit: 'pack', unit_size: 12 })
  })

  it('a unit the qty is not a whole number of, or the product does not offer, is stored as pieces', async () => {
    expect((await post([{ productId: 'p1', qty: 100, unit: 'case' }, { productId: 'p2', qty: 50, unit: 'case' }, { productId: 'p1', qty: 5, unit: 'pallet' }])).status).toBe(200)
    expect(state.unitUpdates).toEqual([])
    expect(submittedItems().map((i) => i.qty)).toEqual([100, 50, 5])
  })

  it('piece orders write nothing extra', async () => {
    expect((await post([{ productId: 'p1', qty: 7 }])).status).toBe(200)
    expect(state.unitUpdates).toEqual([])
  })

  it('still saves the order (in pieces) before migration 0094', async () => {
    state.unitColumnsMissing = true
    const res = await post([{ productId: 'p1', qty: 120, unit: 'case' }])
    expect(res.status).toBe(200)
    expect(submittedItems()).toMatchObject([{ qty: 120 }])
  })
})
