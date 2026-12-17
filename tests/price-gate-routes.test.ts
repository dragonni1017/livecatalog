import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// "Show prices only to approved customers" (migration 0093): the public routes
// that can hand out a price. Who counts as priced is tests/price-access.test.ts;
// here the audience is set directly and each route must strip (or serve)
// prices accordingly.

const state = vi.hoisted(() => ({
  audience: 'priced' as 'priced' | 'no-tier' | 'guest',
  user: null as { email: string; app_metadata?: Record<string, unknown> } | null,
  tables: {} as Record<string, unknown[]>,
  filters: [] as [string, string, unknown][],
  stockHidden: false,
  backorderQty: 0,
}))

vi.mock('../lib/price-access', () => ({ getPriceAudience: async () => state.audience }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
// Stock badge boxes both off = stock hidden from customers (lib/stock-visibility.ts).
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false, show_stock_listing: !state.stockHidden, show_stock_detail: !state.stockHidden }) }))
vi.mock('../lib/admin-catalog-view', () => ({ showAllProducts: async () => false, hiddenReason: () => null }))
vi.mock('../lib/order-submission', () => ({
  buildLineItems: async (_db: unknown, items: { productId: string; qty: number }[]) => ({
    lineItems: items
      .filter((i) => i.productId !== 'gone')
      .map((i) => ({ product_id: i.productId, unit_price_cents: 1200, case_price_cents: null, qty: i.qty, line_total_cents: 1200 * i.qty, backorder_qty: state.backorderQty })),
  }),
}))

function query(table: string) {
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'order', 'limit', 'or', 'gt', 'lte', 'gte']) q[m] = () => q
  q.eq = (k: string, v: unknown) => { state.filters.push([table, k, v]); return q }
  q.in = (k: string, v: unknown) => { state.filters.push([table, k, v]); return q }
  q.maybeSingle = async () => ({ data: null, error: null })
  q.then = (res: (v: unknown) => void) => res({ data: state.tables[table] ?? [], error: null })
  return q
}
vi.mock('../lib/supabase', () => {
  const client = { from: (t: string) => query(t) }
  return { getAdminClient: () => client, supabase: client }
})

import { POST as prices } from '../app/api/prices/route'
import { GET as suggest } from '../app/api/products/suggest/route'
import { POST as lookup } from '../app/api/products/lookup/route'
import { POST as reprice } from '../app/api/cart/reprice/route'

let ip = 0
const post = (url: string, body: unknown) =>
  new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.1.0.${++ip % 250}` } })

const P1 = { id: 'p1', sku: 'ABC-1', name: 'Bubble Wand', price_cents: 1200, case_price_cents: 9600, volume_tiers: null, image_url: null, stock_qty: 5, is_active: true, manually_hidden: false, category: { name: 'Toys' } }

beforeEach(() => {
  state.audience = 'priced'
  state.user = null
  state.tables = { products: [P1], categories: [] }
  state.filters = []
  state.stockHidden = false
  state.backorderQty = 0
})

describe('/api/prices', () => {
  it('a priced visitor gets the prices', async () => {
    const res = await prices(post('http://x/api/prices', { ids: ['p1'] }))
    expect(await res.json()).toEqual({ audience: 'priced', prices: { p1: { price_cents: 1200, case_price_cents: 9600, volume_tiers: null } } })
    expect(res.headers.get('cache-control')).toMatch(/no-store/)
  })

  it('guests and customers without a tier get none', async () => {
    for (const audience of ['guest', 'no-tier'] as const) {
      state.audience = audience
      expect(await (await prices(post('http://x/api/prices', { ids: ['p1'] }))).json()).toEqual({ audience, prices: {} })
    }
  })

  it('only shows catalog products, except to an admin', async () => {
    await prices(post('http://x/api/prices', { ids: ['p1'] }))
    expect(state.filters).toContainEqual(['products', 'manually_hidden', false])
    state.filters = []
    state.user = { email: 'boss@x.co', app_metadata: { role: 'admin' } }
    await prices(post('http://x/api/prices', { ids: ['p1'] }))
    expect(state.filters.some(([, k]) => k === 'manually_hidden')).toBe(false)
  })

  it('caps the request size', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `p${i}`)
    expect((await prices(post('http://x/api/prices', { ids }))).status).toBe(400)
  })
})

describe('price stripping in public product routes', () => {
  it('search suggestions', async () => {
    const url = new NextRequest('http://x/api/products/suggest?q=bubble')
    expect((await (await suggest(url)).json()).results[0].price_cents).toBe(1200)
    state.audience = 'guest'
    const body = await (await suggest(new NextRequest('http://x/api/products/suggest?q=bubble'))).json()
    expect(body.results[0]).toMatchObject({ sku: 'ABC-1', price_cents: null })
  })

  it('quick-order lookup', async () => {
    expect((await (await lookup(post('http://x/api/products/lookup', { skus: ['ABC-1'] }))).json()).products[0].price_cents).toBe(1200)
    state.audience = 'no-tier'
    const body = await (await lookup(post('http://x/api/products/lookup', { skus: ['ABC-1'] }))).json()
    expect(body.products[0]).toMatchObject({ sku: 'ABC-1', price_cents: null })
  })

  it('cart reprice: availability and backorders, but no prices', async () => {
    const items = [{ productId: 'p1', qty: 2 }, { productId: 'gone', qty: 1 }]
    expect((await (await reprice(post('http://x/api/cart/reprice', { items }))).json()).prices).toEqual({ p1: 1200 })
    state.audience = 'guest'
    const body = await (await reprice(post('http://x/api/cart/reprice', { items }))).json()
    expect(body).toMatchObject({ prices: {}, unavailable: ['gone'], pricesHidden: true })
    expect(JSON.stringify(body)).not.toContain('1200')
  })
})

describe('stock hidden from customers (lib/stock-visibility.ts)', () => {
  it('quick-order lookup: no stock_qty for a customer, stock for a rep', async () => {
    expect((await (await lookup(post('http://x/api/products/lookup', { skus: ['ABC-1'] }))).json()).products[0].stock_qty).toBe(5)
    state.stockHidden = true
    const cust = (await (await lookup(post('http://x/api/products/lookup', { skus: ['ABC-1'] }))).json()).products[0]
    expect(cust).not.toHaveProperty('stock_qty')
    expect(cust.sku).toBe('ABC-1')
    state.user = { email: 'rep@x.com', app_metadata: { role: 'rep' } }
    expect((await (await lookup(post('http://x/api/products/lookup', { skus: ['ABC-1'] }))).json()).products[0].stock_qty).toBe(5)
  })
  it('cart reprice: no backorders for a customer, still for a rep', async () => {
    state.backorderQty = 3
    const items = [{ productId: 'p1', qty: 8 }]
    expect((await (await reprice(post('http://x/api/cart/reprice', { items }))).json()).backorders).toEqual({ p1: 3 })
    state.stockHidden = true
    expect((await (await reprice(post('http://x/api/cart/reprice', { items }))).json()).backorders).toEqual({})
    state.user = { email: 'rep@x.com', app_metadata: { role: 'rep' } }
    expect((await (await reprice(post('http://x/api/cart/reprice', { items }))).json()).backorders).toEqual({ p1: 3 })
  })
})
