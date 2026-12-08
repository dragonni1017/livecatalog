import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { auditJson, productChange } from '@/lib/product-audit'
import { HIDE_ACTION, keptHidden, orderCandidates, SHOW_REVIEW_KEEP, SHOW_REVIEW_REOPEN, soldOutHidden, VISIBILITY_ACTION } from '@/lib/show-review'

describe('productChange', () => {
  it('separates visibility from other changed fields and skips bookkeeping', () => {
    const c = productChange(
      { manually_hidden: true, name: 'Bear', price_cents: 500, description: null },
      { manually_hidden: false, awaiting_price: false, updated_at: 'x', name: 'Bear', price_cents: 650, description: 'Soft bear.' },
    )
    expect(c.visibility).toEqual({ old: 'hidden', new: 'shown' })
    expect(c.fields).toEqual({ price_cents: { old: 500, new: 650 }, description: { old: null, new: 'Soft bear.' } })
  })
  it('reports nothing when nothing changed', () => {
    expect(productChange({ manually_hidden: false, name: 'A' }, { manually_hidden: false, name: 'A' })).toEqual({ visibility: null, fields: {} })
  })
  it('caps long audit values', () => {
    expect(auditJson({ d: 'x'.repeat(5000) }, 100)).toHaveLength(100)
  })
})

describe('keptHidden / orderCandidates', () => {
  it('uses the latest keep/reopen per product', () => {
    const kept = keptHidden([
      { entity_id: 'a', action: SHOW_REVIEW_KEEP, created_at: '2026-11-01' },
      { entity_id: 'a', action: SHOW_REVIEW_REOPEN, created_at: '2026-11-02' },
      { entity_id: 'b', action: SHOW_REVIEW_REOPEN, created_at: '2026-11-01' },
      { entity_id: 'b', action: SHOW_REVIEW_KEEP, created_at: '2026-11-03' },
      { entity_id: 'c', action: 'something_else', created_at: '2026-11-03' },
    ])
    expect([...kept]).toEqual(['b'])
  })
  it('leaves off products whose latest hide/visibility event is a sold-out hide', () => {
    const soldOut = soldOutHidden([
      { entity_id: 'a', action: HIDE_ACTION, created_at: '2026-11-10', performed_by: 'Claude Code: sold-out notes in a file' },
      { entity_id: 'b', action: HIDE_ACTION, created_at: '2026-11-10', performed_by: 'script: Sold Out per owner' },
      { entity_id: 'c', action: HIDE_ACTION, created_at: '2026-11-10', performed_by: 'script: wrong photo' },
      // shown again by the admin, then hidden by hand: a normal hide now
      { entity_id: 'd', action: HIDE_ACTION, created_at: '2026-11-10', performed_by: 'sold-out notes' },
      { entity_id: 'd', action: VISIBILITY_ACTION, created_at: '2026-11-11', performed_by: 'owner@example.com' },
      // a keep/reopen decision doesn't override the reason it was hidden
      { entity_id: 'a', action: SHOW_REVIEW_REOPEN, created_at: '2026-11-12', performed_by: 'owner@example.com' },
      { entity_id: null, action: HIDE_ACTION, created_at: '2026-11-10', performed_by: 'sold out' },
    ])
    expect([...soldOut].sort()).toEqual(['a', 'b'])
  })
  it('orders most searched, then most stock, then SKU', () => {
    const rows = orderCandidates([
      { id: '1', sku: 'B', searches: 1, stock: 5 },
      { id: '2', sku: 'A', searches: 1, stock: 5 },
      { id: '3', sku: 'C', searches: 3, stock: 0 },
      { id: '4', sku: 'D', searches: 1, stock: 99 },
    ])
    expect(rows.map((r) => r.sku)).toEqual(['C', 'D', 'A', 'B'])
  })
})

// The products PATCH now logs a visibility change; the show-review route
// records Keep hidden as an audit row.
const db = vi.hoisted(() => ({ product: {} as Record<string, unknown>, audits: [] as Record<string, unknown>[], inserts: [] as Record<string, unknown>[], noAwaitingPhotoColumn: false }))
vi.mock('../lib/auth-server', () => ({ getSessionUser: async () => ({ email: 'owner@example.com' }) }))
vi.mock('../lib/audit', () => ({ logAudit: async (e: Record<string, unknown>) => { db.audits.push(e) } }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let patch: Record<string, unknown> | null = null
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      gt: () => b,
      update: (p: Record<string, unknown>) => { patch = p; return b },
      insert: async (row: Record<string, unknown>) => { db.inserts.push({ table, ...row }); return { error: null } },
      maybeSingle: async () => ({ data: { ...db.product }, error: null }),
      then: (resolve: (v: unknown) => void) => {
        // Before migration 0104, PostgREST rejects a write naming awaiting_photo.
        if (patch && 'awaiting_photo' in patch && db.noAwaitingPhotoColumn) {
          return resolve({ data: null, error: { code: 'PGRST204', message: "Could not find the 'awaiting_photo' column of 'products' in the schema cache" } })
        }
        if (patch) Object.assign(db.product, patch)
        resolve({ data: [{ id: 'p1' }], error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})
const products = await import('../app/admin/api/products/route')
const showReview = await import('../app/admin/api/show-review/route')

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://real.supabase.co'
  db.product = { sku: 'S1', name: 'Bear', manually_hidden: true, price_cents: 500 }
  db.audits = []
  db.inserts = []
  db.noAwaitingPhotoColumn = false
})

describe('PATCH /admin/api/products: waiting for a photo (migration 0104)', () => {
  const patch = (body: unknown) => products.PATCH(new NextRequest('http://x/admin/api/products', { method: 'PATCH', body: JSON.stringify(body) }))
  it('hiding or showing by hand clears awaiting_photo, so it never comes back by itself', async () => {
    db.product = { ...db.product, manually_hidden: false, awaiting_photo: true }
    expect((await patch({ id: 'p1', manually_hidden: true })).status).toBe(200)
    expect(db.product).toMatchObject({ manually_hidden: true, awaiting_photo: false, awaiting_price: false })
    // Bookkeeping only: not in the audit's field list.
    expect(db.audits.map((a) => a.action)).toEqual(['product_visibility_changed'])
  })
  it('before the migration, the edit still saves without the flag', async () => {
    db.noAwaitingPhotoColumn = true
    expect((await patch({ id: 'p1', manually_hidden: false })).status).toBe(200)
    expect(db.product).toMatchObject({ manually_hidden: false })
    expect('awaiting_photo' in db.product).toBe(false)
  })
})

describe('PATCH /admin/api/products audit', () => {
  it('logs product_visibility_changed when a product is shown', async () => {
    const res = await products.PATCH(new NextRequest('http://x/admin/api/products', { method: 'PATCH', body: JSON.stringify({ id: 'p1', manually_hidden: false }) }))
    expect(res.status).toBe(200)
    expect(db.audits).toEqual([
      expect.objectContaining({ action: 'product_visibility_changed', entity_id: 'p1', entity_label: 'S1', old_value: 'hidden', new_value: 'shown', performed_by: 'owner@example.com' }),
    ])
  })
  it('logs other edited fields as product_updated', async () => {
    await products.PATCH(new NextRequest('http://x/admin/api/products', { method: 'PATCH', body: JSON.stringify({ id: 'p1', name: 'Big Bear' }) }))
    expect(db.audits).toEqual([expect.objectContaining({ action: 'product_updated', old_value: '{"name":"Bear"}', new_value: '{"name":"Big Bear"}' })])
  })
})

describe('POST /admin/api/show-review', () => {
  const call = (body: unknown) => showReview.POST(new NextRequest('http://x/admin/api/show-review', { method: 'POST', body: JSON.stringify(body) }))
  it('records keep and reopen as audit rows', async () => {
    expect((await call({ id: 'p1', action: 'keep' })).status).toBe(200)
    expect((await call({ id: 'p1', action: 'reopen' })).status).toBe(200)
    expect(db.inserts.map((i) => [i.table, i.action, i.entity_label])).toEqual([
      ['audit_log', SHOW_REVIEW_KEEP, 'S1'],
      ['audit_log', SHOW_REVIEW_REOPEN, 'S1'],
    ])
  })
  it('rejects anything else', async () => {
    expect((await call({ id: 'p1', action: 'show' })).status).toBe(400)
    expect((await call({ action: 'keep' })).status).toBe(400)
  })
})
