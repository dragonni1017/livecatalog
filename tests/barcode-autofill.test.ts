import { beforeEach, describe, expect, it, vi } from 'vitest'

// Fake Erply: products by code, a barcode index, and a write log.
const erp = vi.hoisted(() => ({
  products: new Map<string, { productId: number; sku: string; barcode: string | null }>(),
  saved: [] as { productId: number; barcode: string }[],
  dropWrites: false,
}))
vi.mock('@/lib/erply', () => ({
  isConfigured: () => true,
  getErplyProductByCode: async (code: string) => erp.products.get(code.toUpperCase()) ?? null,
  getErplyProductByBarcode: async (b: string) => [...erp.products.values()].find((p) => p.barcode === b) ?? null,
  saveErplyProductBarcode: async (productId: number, barcode: string) => {
    erp.saved.push({ productId, barcode })
    if (erp.dropWrites) return
    for (const p of erp.products.values()) if (p.productId === productId) p.barcode = barcode
  },
}))
const { planFromQb, runBarcodeAutofill, BARCODE_AUTOFILL_ACTION } = await import('../lib/barcode-autofill')

// Fake Supabase: just enough chain for the job (select/eq/is/not/order/range/maybeSingle/insert/update).
function fakeDb(tables: Record<string, Record<string, unknown>[]>) {
  const log: string[] = []
  const from = (table: string) => {
    const rows = tables[table] ?? []
    let patch: Record<string, unknown> | null = null
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    const result = () => rows.filter((r) => filters.every((f) => f(r)))
    const b: Record<string, unknown> = {
      select: () => b, order: () => b, limit: () => b,
      range: (a: number, z: number) => Promise.resolve({ data: result().slice(a, z + 1), error: null }),
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return b },
      not: (c: string, _op: string, v: unknown) => { filters.push((r) => (r[c] ?? null) !== v); return b },
      maybeSingle: () => Promise.resolve({ data: result()[0] ?? null, error: null }),
      insert: (r: Record<string, unknown> | Record<string, unknown>[]) => {
        for (const x of Array.isArray(r) ? r : [r]) { tables[table] = [...(tables[table] ?? []), x]; log.push(`${table}:insert:${x.action ?? ''}:${x.entity_label ?? ''}`) }
        return Promise.resolve({ error: null })
      },
      update: (p: Record<string, unknown>) => { patch = p; return b },
      then: (resolve: (v: unknown) => void) => {
        const hit = result()
        if (patch) { for (const r of hit) Object.assign(r, patch); log.push(`${table}:update:${hit.map((r) => r.sku).join(',')}`) }
        resolve({ data: hit, error: null })
      },
    }
    return b
  }
  return { db: { from } as never, tables, log }
}

const seed = () => fakeDb({
  qb_item_directory: [
    { qb_item_list_id: '1', sku: 'A1', barcode: '737879071908' }, // good, check digit OK
    { qb_item_list_id: '2', sku: 'B2', barcode: 'B2' },           // QuickBooks default (the SKU): ignored
    { qb_item_list_id: '3', sku: 'C3', barcode: '737879071922' }, // C3 already has a barcode
    { qb_item_list_id: '4', sku: 'D4', barcode: '737879097298' }, // two different QuickBooks barcodes
    { qb_item_list_id: '5', sku: 'D4', barcode: '737879097311' },
  ],
  products: [
    { id: 'pA', sku: 'A1', barcode: null },
    { id: 'pB', sku: 'B2', barcode: null },
    { id: 'pC', sku: 'C3', barcode: '012345678905' },
    { id: 'pD', sku: 'D4', barcode: null },
  ],
  audit_log: [],
})

beforeEach(() => {
  erp.products.clear(); erp.saved.length = 0; erp.dropWrites = false
  erp.products.set('A1', { productId: 11, sku: 'A1', barcode: null })
  erp.products.set('C3', { productId: 33, sku: 'C3', barcode: '012345678905' })
  erp.products.set('D4', { productId: 44, sku: 'D4', barcode: null })
})

describe('planFromQb', () => {
  it('one plausible QuickBooks barcode per blank SKU; the SKU-as-barcode and two-barcode SKUs left out', () => {
    const { candidates, ambiguous } = planFromQb(
      [{ id: 'pA', sku: 'a1' }, { id: 'pB', sku: 'B2' }, { id: 'pD', sku: 'D4' }],
      [{ sku: 'A1', barcode: ' 737879071908 ' }, { sku: 'B2', barcode: 'B2' }, { sku: 'D4', barcode: '737879097298' }, { sku: 'D4', barcode: '737879097311' }],
    )
    expect(candidates).toEqual([{ id: 'pA', sku: 'a1', barcode: '737879071908' }])
    expect(ambiguous).toEqual(['D4'])
  })
  it('the same barcode for two products: neither', () => {
    const { candidates } = planFromQb([{ id: 'x', sku: 'X' }, { id: 'y', sku: 'Y' }], [{ sku: 'X', barcode: '737879071908' }, { sku: 'Y', barcode: '737879071908' }])
    expect(candidates).toEqual([])
  })
})

describe('runBarcodeAutofill', () => {
  it('sets only the blank product: audit row, then Erply, read back, then the catalog; summary row', async () => {
    const f = seed()
    const r = await runBarcodeAutofill(f.db, { apply: true })
    expect(r.set).toEqual(['A1'])
    expect(r.ambiguous).toBe(1)
    expect(erp.saved).toEqual([{ productId: 11, barcode: '737879071908' }])
    expect(f.tables.products.find((p) => p.id === 'pA')!.barcode).toBe('737879071908')
    expect(f.tables.products.find((p) => p.id === 'pC')!.barcode).toBe('012345678905') // never changed
    const order = f.log.filter((l) => /audit_log:insert:product_barcode_set:A1|products:update:A1/.test(l))
    expect(order).toEqual(['audit_log:insert:product_barcode_set:A1', 'products:update:A1'])
    expect(f.tables.audit_log.at(-1)).toMatchObject({ action: BARCODE_AUTOFILL_ACTION })
  })
  it('Erply does not read back: the catalog is left alone', async () => {
    erp.dropWrites = true
    const f = seed()
    const r = await runBarcodeAutofill(f.db, { apply: true })
    expect(r.set).toEqual([])
    expect(r.skipped[0].reason).toMatch(/read back/)
    expect(f.tables.products.find((p) => p.id === 'pA')!.barcode).toBeNull()
  })
  it('barcode already on another product in Erply: skipped', async () => {
    erp.products.set('ZZ', { productId: 99, sku: 'ZZ', barcode: '737879071908' })
    const r = await runBarcodeAutofill(seed().db, { apply: true })
    expect(r.set).toEqual([])
    expect(r.skipped[0].reason).toMatch(/already on ZZ/)
  })
  it('dry run: checks, writes nothing (no audit rows either)', async () => {
    const f = seed()
    const r = await runBarcodeAutofill(f.db, { apply: false })
    expect(r.set).toEqual(['A1'])
    expect(erp.saved).toEqual([])
    expect(f.tables.audit_log).toEqual([])
    expect(f.tables.products.find((p) => p.id === 'pA')!.barcode).toBeNull()
  })
})
