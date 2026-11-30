import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /api/cart-session against in-memory tables. cart_sessions enforces the
// real partial unique index (one open cart per email: order_placed_at IS NULL).
// Proves: the first save inserts; a second save updates the same open cart
// instead of failing; once an order is placed, the next save starts a new cart;
// a concurrent insert (unique violation) falls back to updating.

const db = vi.hoisted(() => ({
  products: [] as Record<string, unknown>[],
  carts: [] as Record<string, unknown>[],
  raceInsert: false,
}))

vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    let patch: Record<string, unknown> | null = null
    let insertRow: Record<string, unknown> | null = null
    const rows = () => (table === 'products' ? db.products : db.carts)
    const run = () => {
      if (insertRow) {
        const row = insertRow
        if (db.raceInsert) {
          // Another request inserted the open cart between our update and insert.
          db.raceInsert = false
          db.carts.push({ id: 'race', email: row.email, order_placed_at: null, items: [] })
        }
        if (db.carts.some((c) => c.email === row.email && c.order_placed_at == null)) {
          return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "cart_sessions_active_email"' } }
        }
        db.carts.push({ id: `c${db.carts.length + 1}`, order_placed_at: null, ...row })
        return { data: null, error: null }
      }
      const hit = rows().filter((r) => filters.every((f) => f(r)))
      if (patch) hit.forEach((r) => Object.assign(r, patch))
      return { data: hit.map((r) => ({ ...r })), error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b,
      in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      insert: (r: Record<string, unknown>) => { insertRow = r; return b },
      upsert: () => { throw new Error('upsert must not be used: the unique index is partial') },
      then: (resolve: (v: unknown) => void) => resolve(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/api/cart-session/route')

const save = (items: { sku: string; qty: number }[], name = 'Sam') =>
  POST(new NextRequest('http://x/api/cart-session', { method: 'POST', body: JSON.stringify({ email: 'shopper@example.com', name, items }) }))

beforeEach(() => {
  db.products = [
    { sku: 'A1', name: 'Alpha', price_cents: 500, is_active: true, manually_hidden: false },
    { sku: 'B2', name: 'Beta', price_cents: 900, is_active: true, manually_hidden: false },
  ]
  db.carts = []
  db.raceInsert = false
})

describe('POST /api/cart-session', () => {
  it('inserts the first open cart', async () => {
    const res = await save([{ sku: 'A1', qty: 2 }])
    expect(res.status).toBe(200)
    expect(db.carts).toHaveLength(1)
    expect(db.carts[0].items).toEqual([{ sku: 'A1', name: 'Alpha', qty: 2, priceCents: 500 }])
  })

  it('updates the same open cart on the next save', async () => {
    await save([{ sku: 'A1', qty: 2 }])
    const res = await save([{ sku: 'B2', qty: 1 }])
    expect(res.status).toBe(200)
    expect(db.carts).toHaveLength(1)
    expect(db.carts[0].items).toEqual([{ sku: 'B2', name: 'Beta', qty: 1, priceCents: 900 }])
  })

  it('starts a new cart once the previous one became an order', async () => {
    await save([{ sku: 'A1', qty: 2 }])
    db.carts[0].order_placed_at = '2026-11-30T00:00:00Z'
    const res = await save([{ sku: 'B2', qty: 3 }])
    expect(res.status).toBe(200)
    expect(db.carts).toHaveLength(2)
    expect(db.carts[1].order_placed_at).toBeNull()
  })

  it('falls back to updating when a concurrent save inserted first', async () => {
    db.raceInsert = true
    const res = await save([{ sku: 'A1', qty: 4 }])
    expect(res.status).toBe(200)
    expect(db.carts).toHaveLength(1)
    expect(db.carts[0].items).toEqual([{ sku: 'A1', name: 'Alpha', qty: 4, priceCents: 500 }])
  })
})
