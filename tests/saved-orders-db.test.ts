import { beforeEach, describe, expect, it } from 'vitest'
import {
  createSaved, getSaved, markSubmitted, SavedOrdersUnavailableError, updateSaved,
} from '@/lib/saved-orders-db'

// lib/saved-orders-db.ts against a tiny fake of the supabase-js builder: what
// gets written where. The key safety property: marking a saved order placed
// only ever reads order_requests, it never writes it.

type Op = { table: string; op: string; payload?: unknown; filters: [string, string, unknown][] }
let ops: Op[] = []
let tables: Record<string, Record<string, unknown>[]> = {}
let openCount = 0
let missing = false

const ID = '11111111-1111-1111-1111-111111111111'

function fakeDb() {
  return {
    from(table: string) {
      const rec: Op = { table, op: 'select', filters: [] }
      ops.push(rec)
      const rows = () =>
        (tables[table] ?? []).filter((r) => rec.filters.every(([k, how, v]) =>
          how === 'eq' ? r[k] === v : how === 'is' ? (r[k] ?? null) === v : how === 'in' ? (v as unknown[]).includes(r[k]) : true))
      const result = () => {
        if (missing && table.startsWith('saved_order')) return { data: null, error: { code: 'PGRST205', message: 'Could not find the table' }, count: null }
        if (rec.op !== 'select') return { data: rec.op === 'insert' ? { id: ID } : null, error: null }
        return { data: rows(), error: null, count: table === 'saved_orders' ? openCount : null }
      }
      const q: Record<string, unknown> = {
        select: () => q,
        order: () => q,
        limit: () => q,
        not: () => q,
        eq: (k: string, v: unknown) => { rec.filters.push([k, 'eq', v]); return q },
        is: (k: string, v: unknown) => { rec.filters.push([k, 'is', v]); return q },
        in: (k: string, v: unknown) => { rec.filters.push([k, 'in', v]); return q },
        insert: (p: unknown) => { rec.op = 'insert'; rec.payload = p; return q },
        upsert: (p: unknown) => { rec.op = 'upsert'; rec.payload = p; return q },
        update: (p: unknown) => { rec.op = 'update'; rec.payload = p; return q },
        delete: () => { rec.op = 'delete'; return q },
        single: async () => result(),
        maybeSingle: async () => { const r = result(); return { ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data } },
        then: (res: (v: unknown) => void, rej: (e: unknown) => void) => Promise.resolve(result()).then(res, rej),
      }
      return q
    },
  } as never
}

const header = {
  id: ID, owner_user_id: 'u-1', owner_email: 'me@shop.com', owner_role: 'customer', label: 'L', customer_email: 'me@shop.com',
  contact: {}, notes: null, po_number: null, required_ship_date: null, tier_code: null, promo_code: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', submitted_at: null, submitted_reference: null,
}

beforeEach(() => {
  ops = []
  openCount = 0
  missing = false
  tables = {
    saved_orders: [{ ...header }],
    saved_order_items: [{ saved_order_id: ID, product_id: 'p2', qty: 3, unit: 'pc', unit_size: null, custom_price_cents: 450, position: 0 }],
    products: [
      { id: 'p1', sku: 'A1', name: 'Glitter Bottle - 12/pk 10bx/cs', image_url: null, is_active: true, manually_hidden: false },
      { id: 'p2', sku: 'B2', name: 'Plain Ribbon', image_url: null, is_active: true, manually_hidden: false },
    ],
    order_requests: [{ id: 'o-9', reference_code: 'ORD-9', created_at: '2026-12-05T00:00:00Z' }],
  }
})

const me = { userId: 'u-1', email: 'Me@Shop.com', role: 'customer' as const }
const items = [{ product_id: 'p1', qty: 120, unit: 'case' }, { product_id: 'p2', qty: 2, custom_price_cents: 10 }]

describe('createSaved', () => {
  it("stores the owner from the session and drops a customer's custom price; every item row carries every key", async () => {
    const r = await createSaved(fakeDb(), me, { label: 'Mine', items })
    expect(r).toEqual({ ok: true, id: ID, count: 2 })
    const ins = ops.find((o) => o.table === 'saved_orders' && o.op === 'insert')!
    expect(ins.payload).toMatchObject({ owner_user_id: 'u-1', owner_email: 'me@shop.com', owner_role: 'customer', customer_email: 'me@shop.com' })
    const up = ops.find((o) => o.table === 'saved_order_items' && o.op === 'upsert')!.payload as Record<string, unknown>[]
    expect(up.map((r) => r.custom_price_cents)).toEqual([null, null])
    expect(new Set(up.map((r) => Object.keys(r).sort().join(','))).size).toBe(1)
  })

  it('keeps a rep custom price', async () => {
    await createSaved(fakeDb(), { ...me, role: 'rep' }, { label: 'For Pat', items })
    const up = ops.find((o) => o.op === 'upsert')!.payload as Record<string, unknown>[]
    expect(up.map((r) => r.custom_price_cents)).toEqual([null, 10])
  })

  it('stops at 100 open saved orders', async () => {
    openCount = 100
    const r = await createSaved(fakeDb(), me, { label: 'One more', items })
    expect(r.ok).toBe(false)
    expect(ops.some((o) => o.op === 'insert')).toBe(false)
  })

  it('a missing table (migration not applied) throws SavedOrdersUnavailableError', async () => {
    missing = true
    await expect(createSaved(fakeDb(), me, { label: 'x', items })).rejects.toBeInstanceOf(SavedOrdersUnavailableError)
  })
})

describe('updateSaved / getSaved', () => {
  it("can't update someone else's or a placed one", async () => {
    expect(await updateSaved(fakeDb(), ID, { ...me, userId: 'u-2' }, { label: 'x', items })).toMatchObject({ ok: false, status: 404 })
    tables.saved_orders[0].submitted_at = '2026-12-06T00:00:00Z'
    expect(await updateSaved(fakeDb(), ID, me, { label: 'x', items })).toMatchObject({ ok: false, status: 404 })
  })

  it('custom prices only with prices allowed; no product prices ever', async () => {
    const hidden = await getSaved(fakeDb(), ID, 'u-1', { withPrices: false })
    const shown = await getSaved(fakeDb(), ID, 'u-1', { withPrices: true })
    expect(hidden!.items[0].custom_price_cents).toBeNull()
    expect(shown!.items[0].custom_price_cents).toBe(450)
    expect(Object.keys(shown!.items[0].product!)).toEqual(['id', 'sku', 'name', 'image_url'])
    expect('owner_user_id' in shown!).toBe(false)
    expect(await getSaved(fakeDb(), ID, 'u-2', { withPrices: true })).toBeNull()
  })
})

describe('markSubmitted', () => {
  it('stamps the saved order only when the order exists, and never writes order_requests', async () => {
    expect(await markSubmitted(fakeDb(), ID, 'u-1', 'NOPE')).toBe('no-order')
    expect(await markSubmitted(fakeDb(), ID, 'u-2', 'ORD-9')).toBe('not-found')
    expect(await markSubmitted(fakeDb(), ID, 'u-1', 'ORD-9')).toBe('ok')
    const writes = ops.filter((o) => o.op !== 'select')
    expect(writes.map((o) => o.table)).toEqual(['saved_orders'])
    expect(writes[0].payload).toMatchObject({ submitted_reference: 'ORD-9' })
    expect(ops.filter((o) => o.table === 'order_requests').every((o) => o.op === 'select')).toBe(true)
  })

  it('an order older than the saved order is not accepted', async () => {
    tables.order_requests[0].created_at = '2026-11-01T00:00:00Z'
    expect(await markSubmitted(fakeDb(), ID, 'u-1', 'ORD-9')).toBe('no-order')
  })
})
