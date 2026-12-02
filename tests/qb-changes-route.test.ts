import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// POST /admin/api/quickbooks-changes against in-memory stand-ins for the DB and
// Erply. Proves the order of an approved price change (audit row, Erply tier
// lists, Erply retail read back, then the catalog), that a bad read-back stops
// before the catalog, and the status-only actions.

const ID = '0b7c6f5e-1d2a-4c3b-9e8f-7a6b5c4d3e2f'
const st = vi.hoisted(() => ({
  item: null as null | Record<string, unknown>,
  calls: [] as string[],
  productUpdates: [] as Record<string, unknown>[],
  itemUpdates: [] as Record<string, unknown>[],
  erplyRetail: 0,
  readBackRetail: null as null | number,
}))

vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'admin@example.com' }))
vi.mock('../lib/erply', () => ({
  ERPLY_TIER_PRICE_LISTS: { wholesale: 7, distribution_chain: 9, exclusive: 10 },
  ERPLY_RETAIL_PRICE_LIST: 8,
  getErplyProductByCode: async () => {
    st.calls.push('erply:read')
    return { productId: 61, name: 'Bow', price: st.calls.includes('erply:retail') ? (st.readBackRetail ?? st.erplyRetail) : 8.5, groupName: '', groupId: 1, barcode: null, isActive: true }
  },
  saveErplyPriceListPrice: async (list: number, _id: number, dollars: number) => { st.calls.push(`erply:list${list}=${dollars.toFixed(2)}`) },
  saveErplyProductPrice: async (_id: number, dollars: number) => { st.calls.push('erply:retail'); st.erplyRetail = dollars },
}))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let patch: Record<string, unknown> | null = null
    const filters: Record<string, unknown> = {}
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { filters[c] = v; return b },
      in: (c: string, v: unknown[]) => { filters[`${c}:in`] = v; return b },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      insert: async (row: Record<string, unknown>) => { st.calls.push(`audit:${row.action}`); return { error: null } },
      maybeSingle: async () => ({ data: table === 'qb_change_review_items' ? st.item : null, error: null }),
      then: (resolve: (v: unknown) => void) => {
        if (table === 'price_tiers') return resolve({ data: [
          { code: 'wholesale', case_multiplier: '1.2', active: true },
          { code: 'distribution_chain', case_multiplier: '1.1', active: true },
          { code: 'exclusive', case_multiplier: '1.5', active: true },
          { code: 'retail', case_multiplier: null, active: true },
        ], error: null })
        if (patch && table === 'products') { st.calls.push('catalog'); st.productUpdates.push(patch); return resolve({ data: [{ id: 'p1' }], error: null }) }
        if (patch && table === 'qb_change_review_items') {
          const ok = !filters['status:in'] || (filters['status:in'] as string[]).includes(String(st.item?.status))
          if (ok) { st.itemUpdates.push(patch); st.item = { ...st.item, ...patch } }
          return resolve({ data: ok ? [{ id: ID }] : [], error: null })
        }
        return resolve({ data: [], error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/quickbooks-changes/route')
const call = (body: Record<string, unknown>) => POST(new NextRequest('http://x/admin/api/quickbooks-changes', { method: 'POST', body: JSON.stringify({ id: ID, ...body }) }))

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co')
  st.item = { id: ID, sku: '3D801250', kind: 'price', status: 'pending', old_value: '3.50', new_value: '4.10', old_case_cents: 350, new_case_cents: 410, product_id: 'p1' }
  st.calls = []; st.productUpdates = []; st.itemUpdates = []; st.erplyRetail = 0; st.readBackRetail = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('approving a price change', () => {
  it('audit row, Erply price lists (tiers + retail), Erply price = case, read-back, then the catalog', async () => {
    const res = await call({ action: 'approve' })
    expect(res.status).toBe(200)
    expect(st.calls).toEqual([
      'erply:read', 'audit:qb_change_price_approved',
      'erply:list7=4.95', 'erply:list9=4.55', 'erply:list10=6.15', 'erply:list8=8.25',
      'erply:retail', 'erply:read', 'catalog',
    ])
    expect(st.erplyRetail).toBe(4.1) // Erply's product price is the case price
    expect(st.productUpdates[0]).toMatchObject({ case_price_cents: 410, price_cents: 825, held_price_cents: null })
    expect(st.item).toMatchObject({ status: 'approved' })
  })

  it('a wrong Erply read-back stops before the catalog and leaves the row open', async () => {
    st.readBackRetail = 8.25
    const res = await call({ action: 'approve' })
    expect(res.status).toBe(502)
    expect(st.calls).not.toContain('catalog')
    expect(st.item).toMatchObject({ status: 'pending' })
  })

  it('refuses without a catalog product or a QuickBooks price', async () => {
    st.item = { ...st.item, product_id: null }
    expect((await call({ action: 'approve' })).status).toBe(409)
    st.item = { ...st.item, product_id: 'p1', new_case_cents: 0 }
    expect((await call({ action: 'approve' })).status).toBe(409)
    expect(st.calls.filter((c) => c.startsWith('erply:list') || c === 'erply:retail')).toEqual([])
  })

  it('an already decided row is refused', async () => {
    st.item = { ...st.item, status: 'approved' }
    expect((await call({ action: 'approve' })).status).toBe(409)
  })
})

describe('the other actions', () => {
  it('approving a description change only marks it reviewed', async () => {
    st.item = { ...st.item, kind: 'description' }
    expect((await call({ action: 'approve' })).status).toBe(200)
    expect(st.calls.some((c) => c.startsWith('erply'))).toBe(false)
    expect(st.item).toMatchObject({ status: 'approved', result: 'Reviewed (nothing written).' })
  })
  it('flag keeps it open with the note; reopen brings it back; skip closes it', async () => {
    expect((await call({ action: 'flag', note: 'pack size?' })).status).toBe(200)
    expect(st.item).toMatchObject({ status: 'flagged', note: 'pack size?' })
    expect((await call({ action: 'skip' })).status).toBe(200)
    expect(st.item).toMatchObject({ status: 'skipped' })
    expect((await call({ action: 'reopen' })).status).toBe(200)
    expect(st.item).toMatchObject({ status: 'pending' })
  })
})
