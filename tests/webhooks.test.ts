import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'crypto'
import { NextRequest } from 'next/server'

// Outbound webhooks for order events (migration 0113, lib/webhooks.ts).

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, missing: false, audits: [] as Row[], n: 0 }))

vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'boss@ly-usa.com', getSessionUser: async () => null }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let op = 'select'
    let payload: Row | null = null
    const filters: ((r: Row) => boolean)[] = []
    const rows = () => (st.tables[table] ??= [])
    const run = () => {
      if (st.missing && table.startsWith('webhook_')) return { data: null, error: { code: 'PGRST205', message: 'missing' } }
      if (op === 'insert') {
        const r = { id: `00000000-0000-0000-0000-${String(++st.n).padStart(12, '0')}`, created_at: '2026-12-09T18:00:00Z', attempts: 0, ...payload }
        rows().push(r)
        return { data: [{ ...r }], error: null }
      }
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (op === 'update') { hit.forEach((r) => Object.assign(r, payload)); return { data: hit.map((r) => ({ ...r })), error: null } }
      if (op === 'delete') { st.tables[table] = rows().filter((r) => !hit.includes(r)); return { data: hit, error: null } }
      return { data: hit.map((r) => ({ ...r })), error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      insert: (p: Row) => { op = 'insert'; payload = p; return b },
      update: (p: Row) => { op = 'update'; payload = p; return b },
      delete: () => { op = 'delete'; return b },
      single: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      maybeSingle: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const W = await import('../lib/webhooks')
const { getAdminClient } = await import('../lib/supabase')
const route = await import('../app/admin/api/webhooks/route')
const db = getAdminClient()

const SECRET = 'whsec_' + 'a'.repeat(48)
const ep = (id: string, extra: Row = {}): Row => ({ id, url: `https://hooks.example.com/${id}`, description: null, events: ['order.created', 'order.status_changed'], secret: SECRET, active: true, created_at: '2026-12-01T00:00:00Z', ...extra })
const order = { id: 'o1', reference_code: 'ORD-2026-0050', status: 'new', created_at: '2026-12-09T17:00:00Z', customer_name: 'Pat', customer_email: 'pat@shop.com', customer_phone: null, customer_company: 'Shop A', po_number: 'PO-1', notes: null, placed_by_rep: null, subtotal_cents: 5400, ship_address1: '1 Main', ship_address2: null, ship_city: 'Austin', ship_state: 'TX', ship_zip: '78701' }

type Call = { url: string; init: RequestInit }
function fakeFetch(answer: number | Error = 200) {
  const calls: Call[] = []
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    if (answer instanceof Error) throw answer
    return new Response(answer === 204 ? null : 'ok', { status: answer })
  }) as unknown as typeof fetch
  return { f, calls }
}
const headers = (c: Call) => c.init.headers as Record<string, string>

beforeEach(() => {
  st.missing = false
  st.audits = []
  st.n = 0
  st.tables = {
    webhook_endpoints: [],
    webhook_deliveries: [],
    order_requests: [{ ...order }],
    order_items: [{ order_id: 'o1', sku: 'A1', name: 'Bow', qty: 24, unit_price_cents: 225, line_total_cents: 5400, order_unit: 'pack', unit_size: 12 }],
  }
})

describe('checkWebhookUrl', () => {
  it('accepts a public https URL', () => {
    expect(W.checkWebhookUrl(' https://hooks.example.com/lyusa?x=1 ')).toEqual({ url: 'https://hooks.example.com/lyusa?x=1' })
  })
  it.each([
    ['http://hooks.example.com/'], ['ftp://x.com'], ['not a url'], [''], [42],
    ['https://localhost/x'], ['https://app.localhost/x'], ['https://printer.local/x'], ['https://intranet/x'], ['https://db.internal/x'],
    ['https://127.0.0.1/x'], ['https://10.0.0.5/x'], ['https://172.20.1.1/x'], ['https://192.168.1.10/x'], ['https://169.254.169.254/latest'], ['https://100.64.0.1/x'],
    ['https://[::1]/x'], ['https://[fd00::1]/x'], ['https://[fe80::1]/x'], ['https://[::ffff:127.0.0.1]/x'],
    ['https://user:pass@hooks.example.com/x'],
  ])('rejects %j', (u) => {
    expect(W.checkWebhookUrl(u)).toHaveProperty('error')
  })
})

describe('signing and delivery', () => {
  it('signs "<timestamp>.<body>" so a receiver can verify it; 2xx is sent', async () => {
    st.tables.webhook_deliveries = [{ id: 'd1', attempts: 0, status: 'pending' }]
    const { f, calls } = fakeFetch(204)
    const now = new Date('2026-12-09T18:00:00Z')
    const r = await W.deliver(db, { id: 'd1', event: 'order.created', payload: { hello: 1 }, attempts: 0 }, { url: 'https://hooks.example.com/x', secret: SECRET }, f, now)
    expect(r).toEqual({ ok: true, status: 204, error: null })
    const h = headers(calls[0])
    const ts = h['X-LYUSA-Timestamp']
    expect(ts).toBe(String(now.getTime() / 1000))
    const expected = createHmac('sha256', SECRET).update(`${ts}.${calls[0].init.body}`).digest('hex')
    expect(h['X-LYUSA-Signature']).toBe(`sha256=${expected}`)
    expect([h['X-LYUSA-Event'], h['X-LYUSA-Delivery'], calls[0].init.redirect]).toEqual(['order.created', 'd1', 'manual'])
    expect(st.tables.webhook_deliveries[0]).toMatchObject({ status: 'sent', http_status: 204, error: null, attempts: 1 })
  })

  it('non-2xx, a redirect, a timeout and a refused connection are failures with a reason', async () => {
    const cases: [number | Error, string][] = [
      [500, 'HTTP 500'],
      [302, 'HTTP 302 (redirects are not followed)'],
      [Object.assign(new Error('t'), { name: 'TimeoutError' }), 'No answer within 8 s'],
      [new Error('connect ECONNREFUSED'), 'connect ECONNREFUSED'],
    ]
    for (const [answer, reason] of cases) {
      st.tables.webhook_deliveries = [{ id: 'd1', attempts: 2, status: 'failed' }]
      const r = await W.deliver(db, { id: 'd1', event: 'ping', payload: {}, attempts: 2 }, { url: 'https://h.example.com', secret: SECRET }, fakeFetch(answer).f)
      expect(r.ok).toBe(false)
      expect(st.tables.webhook_deliveries[0]).toMatchObject({ status: 'failed', error: reason, attempts: 3 })
    }
  })
})

describe('emitOrderEvent', () => {
  it('sends to active endpoints that want the event, with the order', async () => {
    st.tables.webhook_endpoints = [ep('e1'), ep('e2', { events: ['order.status_changed'] }), ep('e3', { active: false })]
    const { f, calls } = fakeFetch(200)
    expect(await W.emitOrderEvent(db, 'order.created', 'o1', {}, f)).toBe(1)
    expect(calls.map((c) => c.url)).toEqual(['https://hooks.example.com/e1'])
    const body = JSON.parse(String(calls[0].init.body))
    expect(body).toMatchObject({ event: 'order.created', id: st.tables.webhook_deliveries[0].id })
    expect(body.data.order).toEqual({
      id: 'o1', reference: 'ORD-2026-0050', status: 'new', placed_at: '2026-12-09T17:00:00Z',
      customer: { name: 'Pat', email: 'pat@shop.com', phone: null, company: 'Shop A' },
      po_number: 'PO-1', notes: null, placed_by_rep: null,
      ship_to: { address1: '1 Main', address2: null, city: 'Austin', state: 'TX', zip: '78701', country: 'US' },
      subtotal_cents: 5400,
      items: [{ sku: 'A1', name: 'Bow', qty_pieces: 24, unit: 'pack', unit_size: 12, unit_price_cents: 225, line_total_cents: 5400 }],
    })
    expect(body.data).not.toHaveProperty('previous_status')
    // The stored body is exactly what was sent (so a resend matches).
    expect(st.tables.webhook_deliveries[0]).toMatchObject({ endpoint_id: 'e1', event: 'order.created', order_id: 'o1', status: 'sent', payload: body })
  })

  it('status changes carry the previous status', async () => {
    st.tables.webhook_endpoints = [ep('e2', { events: ['order.status_changed'] })]
    const { f, calls } = fakeFetch(200)
    await W.emitOrderEvent(db, 'order.status_changed', 'o1', { previous_status: 'contacted' }, f)
    expect(JSON.parse(String(calls[0].init.body)).data.previous_status).toBe('contacted')
  })

  it('no endpoints, no table, or an unknown order: nothing is sent, nothing throws', async () => {
    const { f, calls } = fakeFetch(200)
    expect(await W.emitOrderEvent(db, 'order.created', 'o1', {}, f)).toBe(0)
    st.tables.webhook_endpoints = [ep('e1')]
    expect(await W.emitOrderEvent(db, 'order.created', 'nope', {}, f)).toBe(0)
    st.missing = true
    expect(await W.emitOrderEvent(db, 'order.created', 'o1', {}, f)).toBe(0)
    expect(calls).toEqual([])
  })

  it('resend sends the same body with the same delivery id', async () => {
    st.tables.webhook_endpoints = [ep('e1')]
    await W.emitOrderEvent(db, 'order.created', 'o1', {}, fakeFetch(500).f)
    const d = st.tables.webhook_deliveries[0]
    expect(d.status).toBe('failed')
    const { f, calls } = fakeFetch(200)
    expect(await W.resendDelivery(db, String(d.id), f)).toMatchObject({ ok: true })
    expect(JSON.parse(String(calls[0].init.body))).toEqual(d.payload)
    expect(headers(calls[0])['X-LYUSA-Delivery']).toBe(d.id)
    expect(st.tables.webhook_deliveries[0]).toMatchObject({ status: 'sent', attempts: 2 })
  })
})

describe('/admin/api/webhooks', () => {
  const req = (method: string, body?: unknown) => new NextRequest('http://x/admin/api/webhooks', { method, body: body === undefined ? undefined : JSON.stringify(body) })

  it('adds an endpoint with a generated secret, audited; refuses bad URLs and no events', async () => {
    const res = await route.POST(req('POST', { url: 'https://hooks.example.com/a', description: 'Picking app', events: ['order.created', 'bogus'] }))
    const { endpoint } = await res.json()
    expect(endpoint).toMatchObject({ url: 'https://hooks.example.com/a', description: 'Picking app', events: ['order.created'], active: true })
    expect(endpoint.secret).toMatch(/^whsec_[0-9a-f]{48}$/)
    expect(st.audits[0]).toMatchObject({ action: 'webhook_endpoint_added', entity_label: 'https://hooks.example.com/a' })
    expect((await route.POST(req('POST', { url: 'http://hooks.example.com/a', events: ['order.created'] }))).status).toBe(400)
    expect((await route.POST(req('POST', { url: 'https://hooks.example.com/a', events: [] }))).status).toBe(400)
  })

  it('turns off, changes events, gives a new secret, removes', async () => {
    st.tables.webhook_endpoints = [ep('11111111-1111-1111-1111-111111111111')]
    const id = '11111111-1111-1111-1111-111111111111'
    expect((await (await route.PATCH(req('PATCH', { id, active: false, events: ['order.status_changed'], rotateSecret: true }))).json()).endpoint).toMatchObject({ active: false, events: ['order.status_changed'] })
    expect(st.tables.webhook_endpoints[0].secret).not.toBe(SECRET)
    expect((await route.PATCH(req('PATCH', { id, events: [] }))).status).toBe(400)
    expect((await route.DELETE(req('DELETE', { id }))).status).toBe(200)
    expect(st.tables.webhook_endpoints).toEqual([])
    expect((await route.DELETE(req('DELETE', { id }))).status).toBe(404)
  })

  it('before migration 0113 it says to run it', async () => {
    st.missing = true
    expect((await route.GET()).status).toBe(503)
  })
})
