import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { parseNewProductLines } from '../lib/new-product-lines'
import { checkCreateRows, type CreateRow } from '../lib/new-product-proposal'

describe('parseNewProductLines', () => {
  it('reads SKU, optional barcode, and drops blanks, junk and repeats', () => {
    expect(parseNewProductLines('K229497\t737879106860\n\nS162826, 737879114414\nT642240  \nk229497\nnot a sku!\nP273810-60cm 737879103395')).toEqual([
      { sku: 'K229497', barcode: '737879106860' },
      { sku: 'S162826', barcode: '737879114414' },
      { sku: 'T642240', barcode: null },
      { sku: 'P273810-60cm', barcode: '737879103395' },
    ])
  })
})

const row = (over: Partial<CreateRow> = {}): CreateRow => ({
  sku: 'K229497', descriptor: 'Boba Keychain', piecesPerPack: 12, boxesPerCase: 20, soldBy: 'piece', category: 'Keychains',
  barcode: '737879106860', caseLengthIn: null, caseWidthIn: null, caseHeightIn: null, caseWeightLb: null, ...over,
})
const ctx = { catalogSkus: new Set(['F287570']), catalogBarcodes: new Map([['737879096901', 'F287570']]), categories: ['Keychains', 'Papers'] }

describe('checkCreateRows', () => {
  it('passes a complete row', () => {
    expect(checkCreateRows([row()], ctx)).toEqual([])
  })
  it('catches existing SKUs, taken or repeated barcodes, bad pack sizes, categories and partial cartons', () => {
    const problems = checkCreateRows([
      row({ sku: 'F287570' }),
      row({ sku: 'D701114', barcode: '737879096901' }),
      row({ sku: 'A1', piecesPerPack: 0 }),
      row({ sku: 'A2', category: 'Nope', barcode: null }),
      row({ sku: 'A3', barcode: '737879106860' }),
      row({ sku: 'A4', barcode: null, caseLengthIn: 20 }),
    ], ctx).join('\n')
    expect(problems).toMatch(/F287570: already in the catalog/)
    expect(problems).toMatch(/D701114: barcode 737879096901 is already on F287570/)
    expect(problems).toMatch(/A1: .*pack size/)
    expect(problems).toMatch(/A2: pick a category/)
    expect(problems).toMatch(/A3: barcode 737879106860 is also on F287570|A3: barcode 737879106860 is also on/)
    expect(problems).toMatch(/A4: give all three carton sides/)
  })
})

// The route, against fakes: nothing in Erply or the catalog is touched unless
// the whole batch passes; then Erply first, catalog second, hidden at $0.
const state = vi.hoisted(() => ({
  products: [] as Record<string, unknown>[],
  inserted: [] as Record<string, unknown>[],
  erply: new Map<string, { productId: number; name: string; barcode: string | null; sku: string }>(),
  erplyCreates: [] as Record<string, unknown>[],
  erplyPriceWrites: [] as string[],
  qbItems: [] as Record<string, unknown>[],
  qbChangeUpdates: [] as Record<string, unknown>[],
}))

vi.mock('../lib/erply', () => ({
  isConfigured: () => true,
  getErplyProductGroups: async () => [{ id: 33, name: 'Accessories / Keychains' }],
  getErplyProductByCode: async (sku: string) => state.erply.get(sku.toUpperCase()) ?? null,
  ERPLY_TIER_PRICE_LISTS: { wholesale: 7, distribution_chain: 9, exclusive: 10 },
  ERPLY_RETAIL_PRICE_LIST: 8,
  saveErplyPriceListPrice: async (list: number, _id: number, dollars: number) => { state.erplyPriceWrites.push(`list${list}=${dollars.toFixed(2)}`) },
  saveErplyProductPrice: async (id: number, dollars: number) => {
    state.erplyPriceWrites.push(`price=${dollars.toFixed(2)}`)
    for (const p of state.erply.values()) if (p.productId === id) (p as Record<string, unknown>).price = dollars
  },
  getErplyProductByBarcode: async (bc: string) => [...state.erply.values()].find((p) => p.barcode === bc) ?? null,
  createErplyProduct: async (input: { sku: string; name: string; barcode: string | null }) => {
    state.erplyCreates.push(input)
    const productId = 5000 + state.erplyCreates.length
    state.erply.set(input.sku.toUpperCase(), { productId, name: input.name, barcode: input.barcode, sku: input.sku })
    return { productId }
  },
}))
vi.mock('../lib/catalog-erply-group', () => ({
  erplyGroupForCategory: (cat: string, groups: { id: number; name: string }[]) => (cat === 'Keychains' ? groups[0] : null),
}))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'admin@test' }))
vi.mock('../lib/audit', () => ({ logAudit: async () => {} }))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let insertRow: Record<string, unknown> | null = null
    let updateRow: Record<string, unknown> | null = null
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, range: () => b, single: () => b, eq: () => b, in: () => b, ilike: () => b,
      insert: (r: Record<string, unknown>) => { insertRow = r; return b },
      update: (r: Record<string, unknown>) => { updateRow = r; return b },
      then: (resolve: (v: unknown) => void) => {
        if (table === 'audit_log') return resolve({ error: null })
        if (table === 'price_tiers') return resolve({ data: [
          { code: 'wholesale', case_multiplier: '1.2', active: true }, { code: 'distribution_chain', case_multiplier: '1.1', active: true },
          { code: 'exclusive', case_multiplier: '1.5', active: true }, { code: 'retail', case_multiplier: null, active: true },
        ], error: null })
        if (table === 'qb_item_directory') return resolve({ data: state.qbItems, error: null })
        if (table === 'qb_change_review_items') { if (updateRow) state.qbChangeUpdates.push(updateRow); return resolve({ data: [], error: null }) }
        if (table === 'categories') return resolve({ data: [{ id: 'cat-033', name: 'Keychains' }, { id: 'cat-041', name: 'Papers' }], error: null })
        if (insertRow) { state.inserted.push(insertRow); const r = { id: `prod-${state.products.length + 1}`, ...insertRow }; state.products.push(r); return resolve({ data: { id: r.id }, error: null }) }
        return resolve({ data: state.products.map((p) => ({ sku: p.sku, barcode: p.barcode })), error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})

const { POST } = await import('../app/admin/api/new-products/create/route')
const post = (rows: CreateRow[]) => POST(new NextRequest('http://x/admin/api/new-products/create', { method: 'POST', body: JSON.stringify({ rows }) }))

beforeEach(() => {
  state.products = []
  state.inserted = []
  state.erply = new Map()
  state.erplyCreates = []
  state.erplyPriceWrites = []
  state.qbItems = []
  state.qbChangeUpdates = []
})

describe('POST /admin/api/new-products/create', () => {
  it('creates in Erply then the catalog, hidden at $0 and needing a photo', async () => {
    const res = await post([row({ caseLengthIn: 15, caseWidthIn: 10, caseHeightIn: 10, caseWeightLb: 18 })])
    expect(res.status).toBe(200)
    expect(state.erplyCreates).toEqual([expect.objectContaining({ sku: 'K229497', name: 'Boba Keychain - 12/pk 20bx/cs cs.240', barcode: '737879106860' })])
    expect(state.products[0]).toMatchObject({
      sku: 'K229497', price_cents: 0, manually_hidden: true, awaiting_price: true, needs_photo: true,
      category_id: 'cat-033', case_length_in: 15, measurements_source: 'manual',
    })
    // products.id comes from next_product_id() (0080): the route must never send one.
    expect(state.inserted[0]).not.toHaveProperty('id')
  })

  it('with a QuickBooks case price: priced in Erply (lists, then price = case) and the catalog, still hidden for a photo', async () => {
    state.qbItems = [{ sales_price: '4.10', is_active: true }]
    const res = await post([row()])
    expect(res.status).toBe(200)
    expect(state.erplyPriceWrites).toEqual(['list7=4.95', 'list9=4.55', 'list10=6.15', 'list8=8.25', 'price=4.10'])
    expect(state.products[0]).toMatchObject({ price_cents: 825, case_price_cents: 410, awaiting_price: false, manually_hidden: true, needs_photo: true })
    expect(state.qbChangeUpdates[0]).toMatchObject({ status: 'approved' })
    expect(((await res.json()) as { results: { message: string }[] }).results[0].message).toContain('Priced: retail $8.25 (case $4.10)')
  })

  it('no QuickBooks price (or several items share the SKU): created at $0, awaiting a price', async () => {
    state.qbItems = [{ sales_price: '4.10', is_active: true }, { sales_price: '5.00', is_active: true }]
    await post([row()])
    expect(state.erplyPriceWrites).toEqual([])
    expect(state.products[0]).toMatchObject({ price_cents: 0, case_price_cents: null, awaiting_price: true })
  })

  it('creates nothing when any row fails a check (including one already in Erply with a price)', async () => {
    state.erply.set('S162826', { productId: 1, name: 'Capybara Squishy', barcode: null, sku: 'S162826', price: 4.5 } as never)
    const res = await post([row(), row({ sku: 'S162826', barcode: null })])
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toMatch(/S162826: already in Erply/)
    expect(state.erplyCreates).toHaveLength(0)
    expect(state.products).toHaveLength(0)
  })

  it('finishes one a cut-off request left in Erply at $0 (not in the catalog): no second Erply product, priced, added', async () => {
    // F288195 on 2026-12-16: created in Erply at $0 as the 300 s limit hit.
    state.erply.set('K229497', { productId: 777, name: 'Boba Keychain', barcode: '737879106860', sku: 'K229497', price: 0 } as never)
    state.qbItems = [{ sales_price: '4.10', is_active: true }]
    const res = await post([row()])
    expect(res.status).toBe(200)
    expect(state.erplyCreates).toEqual([])
    expect(state.erplyPriceWrites).toEqual(['list7=4.95', 'list9=4.55', 'list10=6.15', 'list8=8.25', 'price=4.10'])
    expect(state.products[0]).toMatchObject({ sku: 'K229497', price_cents: 825, case_price_cents: 410, manually_hidden: true })
    expect(((await res.json()) as { results: { message: string }[] }).results[0].message).toContain('Finished: it was already in Erply (#777)')
  })

  it('checkOnly: runs the checks for the whole selection and creates nothing', async () => {
    const ok = await POST(new NextRequest('http://x', { method: 'POST', body: JSON.stringify({ rows: [row()], checkOnly: true }) }))
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ ok: true, checked: 1 })
    expect(state.erplyCreates).toEqual([])
    expect(state.products).toEqual([])
    state.erply.set('K229497', { productId: 1, name: 'Boba', barcode: null, sku: 'K229497', price: 3 } as never)
    const bad = await POST(new NextRequest('http://x', { method: 'POST', body: JSON.stringify({ rows: [row()], checkOnly: true }) }))
    expect(bad.status).toBe(400)
  })

  it('rejects a barcode another Erply product carries', async () => {
    state.erply.set('F287570', { productId: 2, name: 'Ribbon', barcode: '737879096901', sku: 'F287570' })
    const res = await post([row({ sku: 'D701114', barcode: '737879096901' })])
    expect(res.status).toBe(400)
    expect(state.erplyCreates).toHaveLength(0)
  })
})
