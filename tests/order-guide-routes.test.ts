import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Guards on the order guide routes (migration 0100): the customer route only
// ever touches the session's own email; admins only profiles that exist; reps
// only customers whose profile names them as sales rep.

const st = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata?: Record<string, unknown> } | null,
  profiles: {} as Record<string, { assigned_rep_email: string | null }>,
  calls: [] as { fn: string; email: string; actor?: string }[],
  unavailable: false,
}))

vi.mock('../lib/auth-server', () => ({
  getSessionUser: async () => st.user,
  getActorEmail: async () => st.user?.email ?? 'admin',
}))
vi.mock('../lib/audit', () => ({ logAudit: async () => {} }))
vi.mock('../lib/price-access', () => ({ getPriceAudience: async () => 'priced' }))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => true }), clientIp: () => '1.2.3.4' }))
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: () => {
      const f: [string, unknown][] = []
      const q: Record<string, unknown> = {
        select: () => q, order: () => q,
        eq: (k: string, v: unknown) => { f.push([k, v]); return q },
        maybeSingle: async () => {
          const email = f.find(([k]) => k === 'email')?.[1] as string
          const p = st.profiles[email]
          return { data: p ? { id: 'c-' + email, ...p } : null, error: null }
        },
        then: (res: (v: unknown) => void) => res({ data: [], error: null }),
      }
      return q
    },
  }),
}))
vi.mock('../lib/order-guide-db', async () => {
  const real = await vi.importActual<typeof import('../lib/order-guide-db')>('../lib/order-guide-db')
  const guard = () => { if (st.unavailable) throw new real.GuideUnavailableError() }
  return {
    ...real,
    loadGuide: async (_db: unknown, email: string) => { guard(); st.calls.push({ fn: 'load', email }); return [] },
    replaceGuide: async (_db: unknown, email: string, _i: unknown, actor: string) => { guard(); st.calls.push({ fn: 'replace', email, actor }); return { ok: true, count: 1 } },
    addToGuide: async (_db: unknown, email: string, _i: unknown, actor: string) => { guard(); st.calls.push({ fn: 'add', email, actor }); return { ok: true, count: 1 } },
  }
})

import * as customer from '../app/api/account/order-guide/route'
import * as adminRoute from '../app/admin/api/customers/order-guide/route'
import * as repRoute from '../app/rep/api/order-guide/route'

const req = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(url, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })
const items = [{ product_id: 'p1', qty: 12 }]

beforeEach(() => {
  st.user = null
  st.profiles = { 'buyer@shop.com': { assigned_rep_email: 'ann@ly-usa.com' }, 'other@shop.com': { assigned_rep_email: 'bob@ly-usa.com' } }
  st.calls = []
  st.unavailable = false
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/api/account/order-guide (customer)', () => {
  it('needs a session: 401 for GET, PUT and POST', async () => {
    expect((await customer.GET()).status).toBe(401)
    expect((await customer.PUT(req('http://x/api/account/order-guide', 'PUT', { items }))).status).toBe(401)
    expect((await customer.POST(req('http://x/api/account/order-guide', 'POST', { items }))).status).toBe(401)
    expect(st.calls).toEqual([])
  })
  it("only ever uses the session's own email, never one in the request", async () => {
    st.user = { id: 'u', email: 'Buyer@Shop.com' }
    await customer.PUT(req('http://x/api/account/order-guide', 'PUT', { email: 'other@shop.com', items }))
    await customer.POST(req('http://x/api/account/order-guide?email=other@shop.com', 'POST', { email: 'other@shop.com', items }))
    await customer.GET()
    expect(st.calls.map((c) => c.email)).toEqual(['buyer@shop.com', 'buyer@shop.com', 'Buyer@Shop.com'])
    expect(st.calls.every((c) => c.fn === 'load' || c.actor === 'customer')).toBe(true)
  })
  it('answers 503 "not available yet" before migration 0100', async () => {
    st.user = { id: 'u', email: 'buyer@shop.com' }
    st.unavailable = true
    const res = await customer.GET()
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ unavailable: true })
  })
})

describe('/admin/api/customers/order-guide', () => {
  it('works only for emails with a customer profile', async () => {
    st.user = { id: 'a', email: 'boss@ly-usa.com', app_metadata: { role: 'admin' } }
    expect((await adminRoute.GET(req('http://x/admin/api/customers/order-guide?email=nobody@x.com'))).status).toBe(403)
    expect((await adminRoute.GET(req('http://x/admin/api/customers/order-guide?email=buyer@shop.com'))).status).toBe(200)
    const put = await adminRoute.PUT(req('http://x/admin/api/customers/order-guide', 'PUT', { email: 'buyer@shop.com', items }))
    expect(put.status).toBe(200)
    expect(st.calls.at(-1)).toMatchObject({ fn: 'replace', email: 'buyer@shop.com', actor: 'boss@ly-usa.com' })
  })
})

describe('/rep/api/order-guide', () => {
  it("a rep can only view and edit their own customers' guides", async () => {
    st.user = { id: 'r', email: 'ann@ly-usa.com', app_metadata: { role: 'rep' } }
    expect((await repRoute.GET(req('http://x/rep/api/order-guide?email=buyer@shop.com'))).status).toBe(200)
    expect((await repRoute.GET(req('http://x/rep/api/order-guide?email=other@shop.com'))).status).toBe(403)
    expect((await repRoute.PUT(req('http://x/rep/api/order-guide', 'PUT', { email: 'other@shop.com', items }))).status).toBe(403)
    expect((await repRoute.PUT(req('http://x/rep/api/order-guide', 'PUT', { email: 'buyer@shop.com', items }))).status).toBe(200)
    expect(st.calls.filter((c) => c.fn === 'replace')).toEqual([{ fn: 'replace', email: 'buyer@shop.com', actor: 'ann@ly-usa.com' }])
  })
  it('refuses non-reps', async () => {
    st.user = { id: 'c', email: 'buyer@shop.com' }
    expect((await repRoute.GET(req('http://x/rep/api/order-guide?email=buyer@shop.com'))).status).toBe(403)
  })
})
