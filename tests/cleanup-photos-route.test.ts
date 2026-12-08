import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/cleanup/photos against an in-memory products table.
// Proves: photos are recorded; products still hidden come back in hiddenNow
// (with whether they're priced) and are NOT unhidden, unless they were hidden
// only for want of a photo (awaiting_photo, migration 0104) and are priced:
// those go on the storefront (shownNow); a product that already has a photo
// is skipped unless replace is set.

const db = vi.hoisted(() => ({
  products: [] as Record<string, unknown>[],
  audit: [] as Record<string, unknown>[],
}))

vi.mock('../lib/audit', () => ({ logAudit: async (e: Record<string, unknown>) => { db.audit.push(e) } }))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'admin' }))

vi.mock('../lib/supabase', () => {
  const from = () => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    let patch: Record<string, unknown> | null = null
    const run = () => {
      const rows = db.products.filter((r) => filters.every((f) => f(r)))
      if (patch) rows.forEach((r) => Object.assign(r, patch))
      return { data: rows.map((r) => ({ ...r })), error: null }
    }
    const b: Record<string, unknown> = {
      select: () => b,
      in: (c: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[c])); return b },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
      gt: (c: string, v: number) => { filters.push((r) => Number(r[c] ?? 0) > v); return b },
      not: (c: string, _op: string, v: unknown) => { filters.push((r) => r[c] !== v && r[c] !== undefined); return b },
      order: () => b,
      range: () => b,
      // Only the route's "no image yet" guard.
      or: () => { filters.push((r) => !r.image_url); return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      then: (resolve: (v: unknown) => void) => resolve(run()),
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/cleanup/photos/route')
const url = (id: string) => `https://res.cloudinary.com/demo/image/upload/v1/${id}.jpg`
const call = (body: unknown) =>
  POST(new NextRequest('http://x/admin/api/cleanup/photos', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => {
  process.env.CLOUDINARY_CLOUD_NAME = 'demo'
  db.audit = []
  db.products = [
    { id: 'p1', sku: 'A1', name: 'Hidden priced', image_url: null, manually_hidden: true, price_cents: 500, is_active: true, awaiting_price: false, awaiting_photo: false },
    { id: 'p2', sku: 'B2', name: 'Hidden at zero', image_url: null, manually_hidden: true, price_cents: 0, is_active: true, awaiting_price: true, awaiting_photo: true },
    { id: 'p3', sku: 'C3', name: 'Visible', image_url: null, manually_hidden: false, price_cents: 300, is_active: true, awaiting_price: false, awaiting_photo: false },
    { id: 'p4', sku: 'D4', name: 'Has photo', image_url: url('D4'), manually_hidden: true, price_cents: 300, is_active: true, awaiting_price: false, awaiting_photo: false },
    { id: 'p5', sku: 'E5', name: 'Waiting for a photo', image_url: null, manually_hidden: true, price_cents: 800, is_active: true, awaiting_price: false, awaiting_photo: true },
    { id: 'p6', sku: 'F6', name: 'Waiting for photo and price', image_url: null, manually_hidden: true, price_cents: 800, is_active: true, awaiting_price: true, awaiting_photo: true },
  ]
})

describe('POST /admin/api/cleanup/photos', () => {
  it('shows a priced product that was waiting only for a photo, and only that one', async () => {
    const json = await (await call({ items: [{ sku: 'E5', urls: [url('E5')] }, { sku: 'F6', urls: [url('F6')] }, { sku: 'A1', urls: [url('A1')] }, { sku: 'B2', urls: [url('B2')] }] })).json()
    expect(json.updated).toBe(4)
    expect(json.shownNow).toEqual([{ id: 'p5', sku: 'E5', name: 'Waiting for a photo' }])
    // Hidden by hand (A1), $0 (B2) and still waiting for a price (F6) stay hidden and are offered.
    expect(json.hiddenNow.map((h: { sku: string }) => h.sku)).toEqual(['F6', 'A1', 'B2'])
    expect(db.products.find((p) => p.id === 'p5')).toMatchObject({ manually_hidden: false, awaiting_photo: false, image_url: url('E5') })
    for (const id of ['p1', 'p2', 'p6']) expect(db.products.find((p) => p.id === id)?.manually_hidden).toBe(true)
    expect(db.audit.find((a) => a.action === 'product_unhidden')).toMatchObject({ entity_label: 'E5', new_value: 'on storefront [photo added]' })
  })

  it('records photos and lists the still-hidden ones without unhiding them', async () => {
    const res = await call({
      items: [
        { sku: 'A1', urls: [url('A1'), url('A1-2')] },
        { sku: 'B2', urls: [url('B2')] },
        { sku: 'C3', urls: [url('C3')] },
        { sku: 'D4', urls: [url('D4')] },
      ],
    })
    const json = await res.json()
    expect(json.updated).toBe(3)
    expect(json.skipped).toEqual(['D4'])
    expect(json.hiddenNow).toEqual([
      { id: 'p1', sku: 'A1', name: 'Hidden priced', priced: true },
      { id: 'p2', sku: 'B2', name: 'Hidden at zero', priced: false },
    ])
    expect(db.products.find((p) => p.id === 'p1')).toMatchObject({
      image_url: url('A1'),
      image_urls: [url('A1'), url('A1-2')],
      needs_photo: false,
      manually_hidden: true,
    })
    expect(db.audit.map((a) => a.entity_label)).toEqual(['A1', 'B2', 'C3'])
  })

  it('replacing a hidden product photo also lists it', async () => {
    const json = await (await call({ items: [{ sku: 'D4', urls: [url('D4-2')] }], replace: true })).json()
    expect(json.updated).toBe(1)
    expect(json.hiddenNow.map((h: { sku: string }) => h.sku)).toEqual(['D4'])
  })

  it('refuses a URL named for another SKU and lists nothing', async () => {
    const json = await (await call({ items: [{ sku: 'A1', urls: [url('B2')] }] })).json()
    expect(json.updated).toBe(0)
    expect(json.failures[0]).toMatch(/^A1: refused/)
    expect(json.hiddenNow).toEqual([])
  })
})
