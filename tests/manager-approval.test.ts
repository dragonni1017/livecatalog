import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// Manager approval for rep custom prices (migration 0112, lib/manager-approval.ts):
// a rep's hand price holds the order; an admin approves before it can be
// converted (queues QuickBooks) or ticked "entered in QuickBooks".

type Row = Record<string, unknown>
const st = vi.hoisted(() => ({
  orders: [] as Row[],
  log: [] as string[],
  audits: [] as Row[],
  missingCols: false,
  failUpdates: 0,
  session: null as null | { id: string; email: string; app_metadata: { role: string } },
  submitted: null as null | Row,
  erplyWriteOffs: [] as string[],
}))

vi.mock('../lib/order-emails', () => ({ notifyOrderStatusChange: async () => { st.log.push('email') }, notifyReps: async () => {}, notifyCustomer: async () => {} }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Row) => { st.audits.push(e) } }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => st.session, getActorEmail: async () => 'boss@ly-usa.com' }))
vi.mock('../lib/display-settings', () => ({ getDisplaySettings: async () => ({ prices_require_tier: false }) }))
vi.mock('../lib/order-auto-assign', () => ({ autoAssignOrder: async () => {} }))
// Shipped orders come off Erply stock (lib/order-erply-stock.ts): record each call.
vi.mock('../lib/order-erply-stock', () => ({ writeOffOrderInErply: async (_db: unknown, id: string, ref: string) => { st.erplyWriteOffs.push(`${id}:${ref}`); return { status: 'written', written: [], notInErply: [] } } }))
vi.mock('../lib/supabase', () => {
  const NEW_COLS = ['needs_manager_approval', 'manager_custom_prices', 'manager_approved_at', 'manager_approved_by']
  const products = [{ id: 'p1', sku: 'A1', name: 'Bow', price_cents: 500, case_price_cents: null, stock_qty: 1000, is_active: true, manually_hidden: false, volume_tiers: null }]
  const from = (table: string) => {
    let op = 'select'
    let cols = ''
    let payload: Row | null = null
    const filters: ((r: Row) => boolean)[] = []
    const filterKeys: string[] = []
    const rows = () => (table === 'order_requests' ? st.orders : table === 'products' ? products : [])
    const run = () => {
      const touchesNew = (op === 'select' && NEW_COLS.some((c) => cols.includes(c))) || (op === 'update' && payload && NEW_COLS.some((c) => c in payload!)) || filterKeys.some((k) => NEW_COLS.includes(k))
      if (table === 'order_requests' && st.missingCols && touchesNew) return { data: null, error: { code: op === 'select' ? '42703' : 'PGRST204', message: 'no such column' } }
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (op === 'update') {
        if (table === 'order_requests' && st.failUpdates > 0 && payload && 'needs_manager_approval' in payload) { st.failUpdates--; return { data: null, error: { code: '57014', message: 'timeout' } } }
        st.log.push(`update:${table}`)
        hit.forEach((r) => Object.assign(r, payload))
        return { data: hit.map((r) => ({ ...r })), error: null }
      }
      return { data: hit.map((r) => ({ ...r })), error: null, count: 0 }
    }
    const b: Record<string, unknown> = {
      select: (c?: string) => { if (op === 'select') cols = c ?? '*'; return b },
      eq: (k: string, v: unknown) => { filterKeys.push(k); filters.push((r) => r[k] === undefined || r[k] === v); return b },
      is: (k: string, v: unknown) => { filterKeys.push(k); filters.push((r) => (v === null ? r[k] == null : r[k] === v)); return b },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b },
      like: () => b, order: () => b, limit: () => b,
      update: (p: Row) => { op = 'update'; payload = p; return b },
      insert: async () => { st.log.push(`insert:${table}`); return { error: null } },
      single: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      maybeSingle: async () => { const r = run(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
      then: (res: (v: unknown) => void) => res(run()),
    }
    return b
  }
  const rpc = async (name: string, args: Row) => {
    if (name === 'submit_order') {
      st.submitted = args
      st.orders.push({ id: 'order-new', status: 'new', reference_code: args.p_reference_code, needs_manager_approval: false })
      return { data: 'order-new', error: null }
    }
    return { data: null, error: null }
  }
  return { getAdminClient: () => ({ from, rpc }) }
})

const { holdFromRow, loadHold, markNeedsApproval, approveCustomPrices, waitingIds, HELD_MESSAGE } = await import('../lib/manager-approval')
const { getAdminClient } = await import('../lib/supabase')
const { PATCH } = await import('../app/admin/api/orders/route')
const { POST: approvePost } = await import('../app/admin/api/orders/manager-approve/route')
const { POST: orderPost } = await import('../app/api/orders/route')

const ID = '11111111-1111-1111-1111-111111111111'
const line = { sku: 'A1', name: 'Bow', qty: 12, unit_price_cents: 300, list_unit_price_cents: 500 }
const heldOrder = (extra: Row = {}): Row => ({ id: ID, status: 'new', entered_in_qb: false, reference_code: 'ORD-1', stock_decremented_at: null, first_response_at: null, needs_manager_approval: true, manager_custom_prices: [line], manager_approved_at: null, manager_approved_by: null, dismissed_at: null, ...extra })
const patch = (body: Row) => PATCH(new NextRequest('http://x/admin/api/orders', { method: 'PATCH', body: JSON.stringify(body) }))
const approve = (id: string) => approvePost(new NextRequest('http://x/admin/api/orders/manager-approve', { method: 'POST', body: JSON.stringify({ id }) }))

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  st.orders = []
  st.log = []
  st.audits = []
  st.missingCols = false
  st.failUpdates = 0
  st.session = null
  st.submitted = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('hold state', () => {
  it('reads held / approved / not needed from a row; missing columns are not held', () => {
    expect(holdFromRow(heldOrder())).toMatchObject({ held: true, needsApproval: true, lines: [line] })
    expect(holdFromRow(heldOrder({ manager_approved_at: '2026-12-09T10:00:00Z', manager_approved_by: 'boss@ly-usa.com' }))).toMatchObject({ held: false, needsApproval: true, approvedBy: 'boss@ly-usa.com' })
    expect(holdFromRow({ id: ID, status: 'new' })).toMatchObject({ held: false, needsApproval: false })
    expect(holdFromRow(null).held).toBe(false)
  })

  it('loadHold: before migration 0112 every order reads not held', async () => {
    st.orders = [heldOrder()]
    expect((await loadHold(getAdminClient(), ID)).held).toBe(true)
    st.missingCols = true
    expect((await loadHold(getAdminClient(), ID)).held).toBe(false)
  })

  it('markNeedsApproval writes the lines, retries once, and reports a failure', async () => {
    st.orders = [{ id: 'o2', needs_manager_approval: false }]
    st.failUpdates = 1
    expect(await markNeedsApproval(getAdminClient(), 'o2', [line])).toBe(true)
    expect(st.orders[0]).toMatchObject({ needs_manager_approval: true, manager_custom_prices: [line] })
    st.failUpdates = 2
    expect(await markNeedsApproval(getAdminClient(), 'o2', [line])).toBe(false)
    expect(await markNeedsApproval(getAdminClient(), 'o2', [])).toBe(true) // nothing to hold
  })

  it('waitingIds lists held orders only, [] before 0112', async () => {
    st.orders = [heldOrder(), heldOrder({ id: 'b', manager_approved_at: '2026-12-01T00:00:00Z' }), { id: 'c', needs_manager_approval: false }]
    expect(await waitingIds(getAdminClient())).toEqual([ID])
    st.missingCols = true
    expect(await waitingIds(getAdminClient())).toEqual([])
  })
})

describe('PATCH /admin/api/orders on a held order', () => {
  it('refuses Converted with 409 and writes nothing (no QuickBooks queue, no stock)', async () => {
    st.orders = [heldOrder()]
    const res = await patch({ id: ID, status: 'converted' })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(HELD_MESSAGE)
    expect(st.log).toEqual([])
    expect(st.orders[0].status).toBe('new')
    expect(st.erplyWriteOffs).toEqual([]) // never taken off Erply stock
  })

  it('refuses "entered in QuickBooks" too, but other statuses and un-ticking still work', async () => {
    st.orders = [heldOrder()]
    expect((await patch({ id: ID, enteredInQb: true })).status).toBe(409)
    expect((await patch({ id: ID, status: 'contacted' })).status).toBe(200)
    expect((await patch({ id: ID, enteredInQb: false })).status).toBe(200)
  })

  it('once approved, Converted goes through and queues QuickBooks', async () => {
    st.orders = [heldOrder({ manager_approved_at: '2026-12-09T10:00:00Z' })]
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect(st.log).toContain('insert:qb_sync_queue')
  })

  it('Converted takes the order off Erply stock once; saving Converted again does not', async () => {
    st.erplyWriteOffs = []
    st.orders = [{ id: ID, status: 'new', entered_in_qb: false, reference_code: 'ORD-9', stock_decremented_at: null, first_response_at: null }]
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect(st.erplyWriteOffs).toEqual([`${ID}:ORD-9`])
    expect(st.orders[0].stock_decremented_at).toBeTruthy()
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect((await patch({ id: ID, status: 'contacted' })).status).toBe(200)
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect(st.erplyWriteOffs).toHaveLength(1)
  })

  it('an order with no custom prices converts as before, also before migration 0112', async () => {
    st.orders = [{ id: ID, status: 'new', entered_in_qb: false, reference_code: 'ORD-2', stock_decremented_at: null, first_response_at: null }]
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect(st.log).toContain('insert:qb_sync_queue')
    st.log = []
    st.missingCols = true
    st.orders = [heldOrder({ status: 'new' })]
    expect((await patch({ id: ID, status: 'converted' })).status).toBe(200)
    expect(st.log).toContain('insert:qb_sync_queue')
  })
})

describe('POST /admin/api/orders/manager-approve', () => {
  it('approves once with who and when, audited; a second time is a no-op', async () => {
    st.orders = [heldOrder()]
    const res = await approve(ID)
    expect([res.status, await res.json()]).toEqual([200, { ok: true, already: false }])
    expect(st.orders[0]).toMatchObject({ manager_approved_by: 'boss@ly-usa.com' })
    expect(typeof st.orders[0].manager_approved_at).toBe('string')
    expect(st.audits).toEqual([expect.objectContaining({ action: 'order_custom_prices_approved', entity_id: ID, performed_by: 'boss@ly-usa.com' })])
    expect(await (await approve(ID)).json()).toEqual({ ok: true, already: true })
    expect(st.audits).toHaveLength(1)
  })

  it('an order without custom prices is 409, an unknown one 404, a bad id 400', async () => {
    st.orders = [{ id: ID, needs_manager_approval: false }]
    expect((await approve(ID)).status).toBe(409)
    expect((await approve('22222222-2222-2222-2222-222222222222')).status).toBe(404)
    expect((await approve('nope')).status).toBe(400)
  })

  it('approveCustomPrices result codes', async () => {
    st.orders = [heldOrder()]
    expect(await approveCustomPrices(getAdminClient(), ID, 'a')).toBe('ok')
    expect(await approveCustomPrices(getAdminClient(), ID, 'a')).toBe('already')
  })
})

describe('POST /api/orders: a rep hand price holds the order', () => {
  const contact = { name: 'Buyer', email: 'buyer@example.com', shipAddress1: '1 Main', shipCity: 'Austin', shipState: 'TX', shipZip: '78701' }
  let ip = 0
  const order = (items: unknown[]) => orderPost(new NextRequest('http://x/api/orders', { method: 'POST', body: JSON.stringify({ items, contact }), headers: { 'x-forwarded-for': `10.8.0.${++ip}` } }))

  it('rep with a custom price: held, with the line at its usual price', async () => {
    st.session = { id: 'rep-1', email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
    expect((await order([{ productId: 'p1', qty: 12, unitPriceOverrideCents: 300 }])).status).toBe(200)
    expect(st.orders.find((o) => o.id === 'order-new')).toMatchObject({
      needs_manager_approval: true,
      manager_custom_prices: [{ sku: 'A1', name: 'Bow', qty: 12, unit_price_cents: 300, list_unit_price_cents: 500 }],
    })
  })

  it('rep without a custom price, or a customer sending one: not held', async () => {
    st.session = { id: 'rep-1', email: 'rep@ly-usa.com', app_metadata: { role: 'rep' } }
    expect((await order([{ productId: 'p1', qty: 12 }])).status).toBe(200)
    expect(st.orders.find((o) => o.id === 'order-new')?.needs_manager_approval).toBe(false)
    st.orders = []
    st.session = null
    expect((await order([{ productId: 'p1', qty: 12, unitPriceOverrideCents: 1 }])).status).toBe(200)
    expect(st.orders.find((o) => o.id === 'order-new')?.needs_manager_approval).toBe(false)
  })
})
