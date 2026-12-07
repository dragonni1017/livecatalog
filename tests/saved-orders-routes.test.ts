import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Guards on the saved-order routes (migration 0102). /api/* is public, so the
// session is the only guard: every /api/saved-orders call is scoped to the
// session user's own id (admins included); only /admin/api/saved-orders
// (behind the middleware admin gate) reaches every owner's orders.

const st = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata?: Record<string, unknown> } | null,
  calls: [] as { fn: string; owner: unknown; role?: string; id?: string; ref?: string; withPrices?: boolean }[],
  unavailable: false,
  audience: 'priced' as string,
  audits: [] as string[],
}))

vi.mock('../lib/auth-server', () => ({
  getSessionUser: async () => st.user,
  getActorEmail: async () => st.user?.email ?? 'admin',
}))
vi.mock('../lib/audit', () => ({ logAudit: async (e: { action: string }) => { st.audits.push(e.action) } }))
vi.mock('../lib/price-access', () => ({ getPriceAudience: async () => st.audience }))
vi.mock('../lib/rate-limit', () => ({ createRateLimiter: () => ({ hit: async () => true }), clientIp: () => '1.2.3.4' }))
vi.mock('../lib/supabase', () => ({ getAdminClient: () => ({}) }))
vi.mock('../lib/saved-orders-db', async () => {
  const real = await vi.importActual<typeof import('../lib/saved-orders-db')>('../lib/saved-orders-db')
  const guard = () => { if (st.unavailable) throw new real.SavedOrdersUnavailableError() }
  return {
    ...real,
    listSaved: async (_db: unknown, owner: unknown) => { guard(); st.calls.push({ fn: 'list', owner }); return [] },
    getSaved: async (_db: unknown, id: string, owner: unknown, o: { withPrices: boolean }) => {
      guard(); st.calls.push({ fn: 'get', owner, id, withPrices: o.withPrices }); return id === 'missing' ? null : { id }
    },
    createSaved: async (_db: unknown, owner: { userId: string; role: string }) => { guard(); st.calls.push({ fn: 'create', owner: owner.userId, role: owner.role }); return { ok: true, id: 'new', count: 1 } },
    updateSaved: async (_db: unknown, id: string, owner: { userId: string; role: string }) => {
      guard(); st.calls.push({ fn: 'update', owner: owner.userId, role: owner.role, id })
      return id === 'missing' ? { ok: false, error: 'gone', status: 404 } : { ok: true, id, count: 1 }
    },
    deleteSaved: async (_db: unknown, id: string, owner: unknown) => { guard(); st.calls.push({ fn: 'delete', owner, id }); return id === 'missing' ? null : { label: 'L', owner_email: 'o@x.com' } },
    markSubmitted: async (_db: unknown, id: string, owner: unknown, ref: string) => { guard(); st.calls.push({ fn: 'mark', owner, id, ref }); return ref === 'NOPE' ? 'no-order' : 'ok' },
  }
})

import * as list from '../app/api/saved-orders/route'
import * as one from '../app/api/saved-orders/[id]/route'
import * as adminList from '../app/admin/api/saved-orders/route'
import * as adminOne from '../app/admin/api/saved-orders/[id]/route'

const req = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(url, { method, ...(body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })
const body = { label: 'L', items: [{ product_id: 'p1', qty: 1 }] }

beforeEach(() => {
  st.user = null
  st.calls = []
  st.unavailable = false
  st.audience = 'priced'
  st.audits = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/api/saved-orders', () => {
  it('needs a session for every method: 401 and nothing touched', async () => {
    expect((await list.GET(req('http://x/api/saved-orders'))).status).toBe(401)
    expect((await list.POST(req('http://x/api/saved-orders', 'POST', body))).status).toBe(401)
    expect((await one.GET(req('http://x/api/saved-orders/a'), ctx('a'))).status).toBe(401)
    expect((await one.PUT(req('http://x/api/saved-orders/a', 'PUT', body), ctx('a'))).status).toBe(401)
    expect((await one.DELETE(req('http://x/api/saved-orders/a', 'DELETE'), ctx('a'))).status).toBe(401)
    expect((await one.PATCH(req('http://x/api/saved-orders/a', 'PATCH', { submittedReference: 'R' }), ctx('a'))).status).toBe(401)
    expect(st.calls).toEqual([])
  })

  it('customers and reps only ever reach their own (by session user id), never one named in the request', async () => {
    for (const role of [undefined, 'rep']) {
      st.calls = []
      st.user = { id: 'u-1', email: 'me@shop.com', app_metadata: role ? { role } : {} }
      await list.GET(req('http://x/api/saved-orders?owner=u-2'))
      await list.POST(req('http://x/api/saved-orders', 'POST', { ...body, ownerUserId: 'u-2' }))
      await one.GET(req('http://x/api/saved-orders/a'), ctx('a'))
      await one.PUT(req('http://x/api/saved-orders/a', 'PUT', body), ctx('a'))
      await one.DELETE(req('http://x/api/saved-orders/a', 'DELETE'), ctx('a'))
      await one.PATCH(req('http://x/api/saved-orders/a', 'PATCH', { submittedReference: 'R-1' }), ctx('a'))
      expect(st.calls.map((c) => c.owner)).toEqual(['u-1', 'u-1', 'u-1', 'u-1', 'u-1', 'u-1'])
      expect(st.calls.find((c) => c.fn === 'create')?.role).toBe(role ?? 'customer')
    }
  })

  it("an admin on the public route is still scoped to their own; another owner's id answers 404", async () => {
    st.user = { id: 'adm', email: 'boss@ly-usa.com', app_metadata: { role: 'admin' } }
    await list.GET(req('http://x/api/saved-orders'))
    expect(st.calls[0]).toMatchObject({ fn: 'list', owner: 'adm' })
    expect((await one.GET(req('http://x/api/saved-orders/missing'), ctx('missing'))).status).toBe(404)
    expect((await one.PUT(req('http://x/api/saved-orders/missing', 'PUT', body), ctx('missing'))).status).toBe(404)
    expect((await one.DELETE(req('http://x/api/saved-orders/missing', 'DELETE'), ctx('missing'))).status).toBe(404)
  })

  it('asks for custom prices only when the price gate lets this viewer see prices', async () => {
    st.user = { id: 'u-1', email: 'me@shop.com' }
    st.audience = 'no-tier'
    await one.GET(req('http://x/api/saved-orders/a'), ctx('a'))
    st.audience = 'priced'
    await one.GET(req('http://x/api/saved-orders/a'), ctx('a'))
    expect(st.calls.map((c) => c.withPrices)).toEqual([false, true])
  })

  it('audit-logs staff saves, not customer ones', async () => {
    st.user = { id: 'u-1', email: 'me@shop.com' }
    await list.POST(req('http://x/api/saved-orders', 'POST', body))
    expect(st.audits).toEqual([])
    st.user = { id: 'r-1', email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
    await list.POST(req('http://x/api/saved-orders', 'POST', body))
    await one.PUT(req('http://x/api/saved-orders/a', 'PUT', body), ctx('a'))
    await one.DELETE(req('http://x/api/saved-orders/a', 'DELETE'), ctx('a'))
    expect(st.audits).toEqual(['saved_order_created', 'saved_order_updated', 'saved_order_deleted'])
  })

  it('PATCH marks placed only with a reference, and says so when there is no such order', async () => {
    st.user = { id: 'u-1', email: 'me@shop.com' }
    expect((await one.PATCH(req('http://x/api/saved-orders/a', 'PATCH', {}), ctx('a'))).status).toBe(400)
    expect((await one.PATCH(req('http://x/api/saved-orders/a', 'PATCH', { submittedReference: 'NOPE' }), ctx('a'))).status).toBe(400)
    expect((await one.PATCH(req('http://x/api/saved-orders/a', 'PATCH', { submittedReference: 'ORD-1' }), ctx('a'))).status).toBe(200)
    expect(st.calls.filter((c) => c.fn === 'mark').map((c) => c.ref)).toEqual(['NOPE', 'ORD-1'])
  })

  it('before migration 0102: 503 with unavailable:true, so the cart keeps its browser drafts', async () => {
    st.user = { id: 'u-1', email: 'me@shop.com' }
    st.unavailable = true
    for (const res of [
      await list.GET(req('http://x/api/saved-orders')),
      await list.POST(req('http://x/api/saved-orders', 'POST', body)),
      await one.GET(req('http://x/api/saved-orders/a'), ctx('a')),
      await adminList.GET(req('http://x/admin/api/saved-orders')),
    ]) {
      expect(res.status).toBe(503)
      expect((await res.json()).unavailable).toBe(true)
    }
  })
})

describe('/admin/api/saved-orders (behind the admin gate)', () => {
  it('lists and opens every owner (owner = null) and passes the filters through', async () => {
    st.user = { id: 'adm', email: 'boss@ly-usa.com', app_metadata: { role: 'admin' } }
    await adminList.GET(req('http://x/admin/api/saved-orders?role=rep&q=shop&submitted=1'))
    await adminOne.GET(req('http://x/admin/api/saved-orders/a'), ctx('a'))
    await adminOne.DELETE(req('http://x/admin/api/saved-orders/a', 'DELETE'), ctx('a'))
    expect(st.calls.map((c) => [c.fn, c.owner])).toEqual([['list', null], ['get', null], ['delete', null]])
    expect(st.audits).toEqual(['saved_order_deleted'])
  })
})
