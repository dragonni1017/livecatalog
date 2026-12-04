import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// /api/order-return (public) and /admin/api/returns (admin). A small fake
// Supabase client: each table returns what the test sets, and every insert /
// update is recorded so the tests can see exactly what would be written.

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; app_metadata?: Record<string, unknown> } | null,
  tables: {} as Record<string, unknown>,
  writes: [] as { table: string; op: string; payload?: unknown; filters: [string, unknown][] }[],
  storageList: [] as { name: string; metadata: { size: number } }[],
}))

vi.mock('../lib/auth-server', () => ({
  getSessionUser: async () => state.user,
  getActorEmail: async () => 'boss@example.com',
}))
vi.mock('../lib/audit', () => ({ logAudit: async () => {} }))
const mails = vi.hoisted(() => ({ staff: [] as unknown[], customer: [] as unknown[] }))
vi.mock('../lib/return-emails', () => ({
  notifyStaffOfReturn: async (a: unknown) => { mails.staff.push(a) },
  notifyCustomerOfReturnDecision: async (a: unknown) => { mails.customer.push(a) },
}))

function query(table: string) {
  const filters: [string, unknown][] = []
  let op = 'select'
  let payload: unknown
  const result = () => {
    if (op !== 'select') {
      state.writes.push({ table, op, payload, filters: [...filters] })
      const v = state.tables[`${table}:${op}`]
      return { data: typeof v === 'function' ? v(payload, filters) : v ?? null, error: null }
    }
    const v = state.tables[table]
    return { data: typeof v === 'function' ? v(filters) : v ?? null, error: null }
  }
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'order', 'limit']) q[m] = () => q
  q.eq = (k: string, v: unknown) => { filters.push([k, v]); return q }
  q.in = (k: string, v: unknown) => { filters.push([k, v]); return q }
  q.insert = (p: unknown) => { op = 'insert'; payload = p; return q }
  q.update = (p: unknown) => { op = 'update'; payload = p; return q }
  q.delete = () => { op = 'delete'; return q }
  q.single = async () => result()
  q.maybeSingle = async () => result()
  q.then = (res: (v: unknown) => void) => res(result())
  return q
}
vi.mock('../lib/supabase', () => ({
  getAdminClient: () => ({
    from: (t: string) => query(t),
    storage: {
      from: () => ({
        createSignedUploadUrl: async (path: string) => ({ data: { path, token: 'tok' }, error: null }),
        list: async () => ({ data: state.storageList, error: null }),
      }),
    },
  }),
}))

import { POST } from '../app/api/order-return/route'
import { PATCH } from '../app/admin/api/returns/route'

const ORDER_ID = 'b3a1c2d4-0000-4000-8000-000000000001'
const PHOTO = '0f8fad5b-d9cb-469f-a165-70867728950e.jpg'
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString()
const order = (o: Record<string, unknown> = {}) => ({
  id: ORDER_ID, reference_code: 'ORD-2026-0142', status: 'converted', status_changed_at: daysAgo(3), created_at: daysAgo(10),
  customer_name: 'Pat', customer_email: 'buyer@example.com', customer_company: 'Shop', access_token: 'secret-token',
  rep_user_id: null, placed_by_rep: null, assigned_rep_email: null, ...o,
})
const items = [
  { id: 'i1', sku: 'ABC-1', name: 'Bubble Wand', unit_price_cents: 1200, qty: 4 },
  { id: 'i2', sku: 'HAT-2', name: 'Party Hats', unit_price_cents: 800, qty: 2 },
]
let ip = 0
const post = (body: unknown) =>
  new NextRequest('http://x/api/order-return', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${++ip % 250}` } })
const patch = (body: unknown) =>
  new NextRequest('http://x/admin/api/returns', { method: 'PATCH', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  state.user = null
  state.tables = { order_requests: order(), order_items: items, return_requests: [], return_request_items: [] }
  state.writes = []
  state.storageList = []
  mails.staff = []
  mails.customer = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('/api/order-return', () => {
  const base = { reference: 'ORD-2026-0142', token: 'secret-token' }

  it('refuses without the order token or a matching session, like the order page', async () => {
    expect((await POST(post({ ...base, token: 'wrong', action: 'prepare', filename: 'a.jpg' }))).status).toBe(404)
    state.user = { id: 'u', email: 'someone@else.com' }
    expect((await POST(post({ reference: base.reference, action: 'prepare', filename: 'a.jpg' }))).status).toBe(404)
    state.user = { id: 'u', email: 'BUYER@example.com' }
    expect((await POST(post({ reference: base.reference, action: 'prepare', filename: 'a.jpg' }))).status).toBe(200)
  })

  it('only takes requests for converted orders within 30 days', async () => {
    state.tables.order_requests = order({ status: 'new' })
    let res = await POST(post({ ...base, action: 'prepare', filename: 'a.jpg' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/once the order is confirmed/)
    state.tables.order_requests = order({ status_changed_at: daysAgo(31) })
    res = await POST(post({ ...base, action: 'prepare', filename: 'a.jpg' }))
    expect((await res.json()).error).toMatch(/closed/)
  })

  it('signs photo uploads into the order folder, images only', async () => {
    const ok = await POST(post({ ...base, action: 'prepare', filename: 'IMG_1.JPG' }))
    expect((await ok.json()).path).toMatch(new RegExp(`^${ORDER_ID}/[0-9a-f-]{36}\\.jpg$`))
    expect((await POST(post({ ...base, action: 'prepare', filename: 'virus.exe' }))).status).toBe(400)
  })

  it('rejects more than was ordered, writing nothing', async () => {
    const res = await POST(post({ ...base, action: 'submit', reason: 'damaged', lines: [{ order_item_id: 'i2', qty: 3 }] }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/at most 2/)
    expect(state.writes).toEqual([])
  })

  it('counts units already in open requests', async () => {
    state.tables.return_requests = [{ id: 'r0', status: 'requested', order_id: ORDER_ID }]
    state.tables.return_request_items = [{ return_id: 'r0', order_item_id: 'i2', sku: 'HAT-2', name: 'Party Hats', unit_price_cents: 800, qty: 2 }]
    const res = await POST(post({ ...base, action: 'submit', reason: 'damaged', lines: [{ order_item_id: 'i2', qty: 1 }] }))
    expect((await res.json()).error).toMatch(/already has a return request/)
  })

  it('refuses a photo that never finished uploading', async () => {
    const res = await POST(post({ ...base, action: 'submit', reason: 'damaged', lines: [{ order_item_id: 'i1', qty: 1 }], photos: [`${ORDER_ID}/${PHOTO}`] }))
    expect((await res.json()).error).toMatch(/did not finish uploading/)
    expect(state.writes).toEqual([])
  })

  it('records a good request with the order\'s own names and prices, and tells staff', async () => {
    state.storageList = [{ name: PHOTO, metadata: { size: 1000 } }]
    state.tables['return_requests:insert'] = { id: 'r1', rma_number: 'RMA-0001' }
    const res = await POST(post({
      ...base, action: 'submit', reason: 'damaged', details: 'crushed',
      lines: [{ order_item_id: 'i1', qty: 2, unit_price_cents: 1 }], photos: [`${ORDER_ID}/${PHOTO}`],
    }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ rma_number: 'RMA-0001' })
    const [header, lines] = state.writes
    expect(header).toMatchObject({ table: 'return_requests', op: 'insert', payload: { order_id: ORDER_ID, reason: 'damaged', details: 'crushed', photo_paths: [`${ORDER_ID}/${PHOTO}`], requested_by: 'order link' } })
    expect(lines).toMatchObject({ table: 'return_request_items', op: 'insert', payload: [{ return_id: 'r1', order_item_id: 'i1', sku: 'ABC-1', unit_price_cents: 1200, qty: 2 }] })
    expect(mails.staff).toHaveLength(1)
  })
})

describe('/admin/api/returns', () => {
  const requested = { id: 'r1', rma_number: 'RMA-0001', order_id: ORDER_ID, status: 'requested', credit_issued_at: null }

  it('approves once, records who, and emails the customer', async () => {
    state.tables.return_requests = requested
    state.tables['return_requests:update'] = { id: 'r1' }
    const res = await PATCH(patch({ id: 'r1', action: 'approve', note: 'Ship it back' }))
    expect(res.status).toBe(200)
    const upd = state.writes.find((w) => w.op === 'update')!
    expect(upd.payload).toMatchObject({ status: 'approved', decided_by: 'boss@example.com', decision_note: 'Ship it back' })
    expect(upd.filters).toContainEqual(['status', 'requested'])
    expect(mails.customer).toHaveLength(1)
  })

  it('does not email when "Email the customer" is unticked', async () => {
    state.tables.return_requests = requested
    state.tables['return_requests:update'] = { id: 'r1' }
    await PATCH(patch({ id: 'r1', action: 'decline', notify: false }))
    expect(mails.customer).toHaveLength(0)
  })

  it('refuses to decide twice', async () => {
    state.tables.return_requests = { ...requested, status: 'approved' }
    const res = await PATCH(patch({ id: 'r1', action: 'decline' }))
    expect(res.status).toBe(409)
    expect(state.writes).toEqual([])
    expect(mails.customer).toHaveLength(0)
  })

  it('reports a lost race instead of emailing twice', async () => {
    state.tables.return_requests = requested
    state.tables['return_requests:update'] = null // another admin got there first
    const res = await PATCH(patch({ id: 'r1', action: 'approve' }))
    expect(res.status).toBe(409)
    expect(mails.customer).toHaveLength(0)
  })

  it('only credits approved returns', async () => {
    state.tables.return_requests = requested
    expect((await PATCH(patch({ id: 'r1', action: 'credit' }))).status).toBe(400)
    state.tables.return_requests = { ...requested, status: 'approved' }
    const res = await PATCH(patch({ id: 'r1', action: 'credit' }))
    expect(res.status).toBe(200)
    expect(state.writes[0].payload).toMatchObject({ credit_issued_by: 'boss@example.com' })
  })
})
