import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { checkNewBarcode, checkNewSku } from '../lib/product-identifiers'

describe('checkNewSku / checkNewBarcode', () => {
  it('SKU: trimmed, letters/digits/.-_, 2-40', () => {
    expect(checkNewSku(' F287575-B ')).toEqual({ sku: 'F287575-B' })
    expect(checkNewSku('a')).toHaveProperty('error')
    expect(checkNewSku('F28 7575')).toHaveProperty('error')
    expect(checkNewSku('-F287575')).toHaveProperty('error')
  })
  it('barcode: digits only, 8-14, and a 12/13-digit one must pass its check digit', () => {
    expect(checkNewBarcode('737879104682')).toEqual({ barcode: '737879104682' })
    expect(checkNewBarcode('7378-7910-4682')).toEqual({ barcode: '737879104682' })
    expect(checkNewBarcode('737979104682')).toHaveProperty('error') // the T642196 label typo
    expect(checkNewBarcode('73787910468')).toEqual({ barcode: '73787910468' }) // 11 digits are real here
    expect(checkNewBarcode('1234')).toHaveProperty('error')
  })
})

// The route against fakes: Erply first (read back), then the catalog; conflicts refuse.
const st = vi.hoisted(() => ({
  product: { id: 'p1', sku: 'F287575', barcode: '737879104682' } as Record<string, unknown> | null,
  clash: [] as Record<string, unknown>[],
  erply: new Map<string, { productId: number; name: string; barcode: string | null }>(),
  calls: [] as string[],
  patch: null as Record<string, unknown> | null,
}))
vi.mock('../lib/auth-server', () => ({ getActorEmail: async () => 'admin@test' }))
vi.mock('../lib/erply', () => ({
  isConfigured: () => true,
  getErplyProductByCode: async (code: string) => st.erply.get(code.toUpperCase()) ?? null,
  getErplyProductByBarcode: async (bc: string) => { for (const [sku, p] of st.erply) if (p.barcode === bc) return { productId: p.productId, sku, name: p.name }; return null },
  saveErplyProductCode: async (id: number, code: string) => {
    st.calls.push(`erply:code=${code}`)
    const hit = [...st.erply].find(([, p]) => p.productId === id)
    if (hit) { st.erply.delete(hit[0]); st.erply.set(code.toUpperCase(), hit[1]) }
  },
  saveErplyProductBarcode: async (id: number, bc: string) => {
    st.calls.push(`erply:code2=${bc}`)
    for (const p of st.erply.values()) if (p.productId === id) p.barcode = bc
  },
}))
vi.mock('../lib/supabase', () => {
  const from = (table: string) => {
    let isUpdate = false
    const b: Record<string, unknown> = {
      select: () => b, eq: () => b, neq: () => b, ilike: () => b,
      update: (p: Record<string, unknown>) => { isUpdate = true; st.patch = p; return b },
      insert: async () => { st.calls.push('audit'); return { error: null } },
      maybeSingle: async () => ({ data: st.product, error: null }),
      then: (resolve: (v: unknown) => void) => {
        if (isUpdate) { st.calls.push('catalog'); return resolve({ data: [{ id: 'p1' }], error: null }) }
        return resolve({ data: table === 'products' ? st.clash : [], error: null })
      },
    }
    return b
  }
  return { getAdminClient: () => ({ from }) }
})
const { POST } = await import('../app/admin/api/products/identifiers/route')
const call = (body: Record<string, unknown>) => POST(new NextRequest('http://x/admin/api/products/identifiers', { method: 'POST', body: JSON.stringify({ id: 'p1', ...body }) }))

beforeEach(() => {
  st.product = { id: 'p1', sku: 'F287575', barcode: '737879104682' }
  st.clash = []
  st.erply = new Map([['F287575', { productId: 61, name: 'Ribbon', barcode: '737879104682' }]])
  st.calls = []
  st.patch = null
})

describe('POST /admin/api/products/identifiers', () => {
  it('changes SKU and barcode: audit, Erply, read back, then the catalog; warns about QuickBooks', async () => {
    const res = await call({ sku: 'F287575-G', barcode: '737879106860' })
    expect(res.status).toBe(200)
    expect(st.calls).toEqual(['audit', 'erply:code=F287575-G', 'erply:code2=737879106860', 'catalog'])
    expect(st.patch).toMatchObject({ sku: 'F287575-G', barcode: '737879106860' })
    expect((await res.json()).warning).toMatch(/QuickBooks still has F287575/)
  })
  it('refuses a SKU another catalog product has, before writing anything', async () => {
    st.clash = [{ id: 'p2', sku: 'F287576' }]
    const res = await call({ sku: 'F287576' })
    expect(res.status).toBe(409)
    expect(st.calls).toEqual([])
  })
  it("refuses a barcode another Erply product carries", async () => {
    st.erply.set('D701114', { productId: 99, name: 'Box', barcode: '737879106860' })
    expect((await call({ barcode: '737879106860' })).status).toBe(409)
    expect(st.calls).toEqual([])
  })
  it('refuses when the product is not in Erply', async () => {
    st.erply = new Map()
    expect((await call({ barcode: '737879106860' })).status).toBe(409)
  })
  it('a bad check digit never reaches Erply', async () => {
    expect((await call({ barcode: '737979104682' })).status).toBe(400)
    expect(st.calls).toEqual([])
  })
})
