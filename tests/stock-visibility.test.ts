import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

const state = vi.hoisted(() => ({ user: null as { app_metadata?: Record<string, unknown> } | null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), useSearchParams: () => new URLSearchParams() }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => state.user }))
vi.mock('../lib/supabase', () => {
  const q: Record<string, unknown> = {}
  q.select = () => q
  q.in = () => Promise.resolve({ data: [{ id: 'p1', stock_qty: 7 }, { id: 'p2', stock_qty: null }], error: null })
  return { getAdminClient: () => ({ from: () => q }) }
})
const { stockHiddenFromCustomers, isStaffRole } = await import('../lib/stock-visibility')
const { POST: stockRoute } = await import('../app/api/stock/route')
const { default: CatalogControls } = await import('../components/catalog/CatalogControls')

const post = (body: unknown) => new NextRequest('http://x/api/stock', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
beforeEach(() => { state.user = null })

describe('stockHiddenFromCustomers', () => {
  it('hidden only when BOTH stock boxes are off', () => {
    expect(stockHiddenFromCustomers({ show_stock_listing: false, show_stock_detail: false })).toBe(true)
    expect(stockHiddenFromCustomers({ show_stock_listing: true, show_stock_detail: false })).toBe(false)
    expect(stockHiddenFromCustomers({ show_stock_listing: false, show_stock_detail: true })).toBe(false)
    expect(stockHiddenFromCustomers({ show_stock_listing: true, show_stock_detail: true })).toBe(false)
  })
  it('reps and admins are staff; customers are not', () => {
    expect([isStaffRole('rep'), isStaffRole('admin'), isStaffRole(undefined), isStaffRole('customer')]).toEqual([true, true, false, false])
  })
})

describe('/api/stock (reps and admins only)', () => {
  it('guest and customer: 403, no stock', async () => {
    expect((await stockRoute(post({ ids: ['p1'] }))).status).toBe(403)
    state.user = { app_metadata: {} }
    const r = await stockRoute(post({ ids: ['p1'] }))
    expect(r.status).toBe(403)
    expect(JSON.stringify(await r.json())).not.toContain('7')
  })
  it('rep and admin: stock per product (blank = 0), not cached', async () => {
    for (const role of ['rep', 'admin']) {
      state.user = { app_metadata: { role } }
      const r = await stockRoute(post({ ids: ['p1', 'p2'] }))
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ stock: { p1: 7, p2: 0 } })
      expect(r.headers.get('cache-control')).toContain('no-store')
    }
  })
  it('bad body: 400', async () => {
    state.user = { app_metadata: { role: 'rep' } }
    expect((await stockRoute(post({ ids: 'p1' }))).status).toBe(400)
  })
})

describe('CatalogControls', () => {
  const props = { sort: 'sku', defaultSort: 'sku', inStock: false, perPage: 20, soldBy: '', caseSize: '' }
  it('"In stock only" shows normally, and is gone while stock is hidden', () => {
    expect(renderToStaticMarkup(createElement(CatalogControls, props))).toContain('In stock only')
    expect(renderToStaticMarkup(createElement(CatalogControls, { ...props, hideStockFilter: true }))).not.toContain('In stock only')
  })
})
