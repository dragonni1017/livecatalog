import { describe, expect, it } from 'vitest'
import { cartLinesFromGuide, mergeGuideItems, validateGuideItems, type GuideItemView } from '@/lib/order-guide'

// Names carry the pack spec the unit sizes come from (lib/order-units.ts).
const products = new Map([
  ['p1', { id: 'p1', name: 'Bubble Wand - 12/pk 10bx/cs cs.120' }], // pack 12, case 120
  ['p2', { id: 'p2', name: 'Plush Bear - 1/pk 24bx/cs cs.24' }], // case 24, no pack
  ['p3', { id: 'p3', name: 'Ribbon - 20/pk 50bx/cs cs.50' }], // ambiguous -> piece only
])

describe('validateGuideItems', () => {
  it('keeps qty in pieces with the unit, sizes from the product name', () => {
    const r = validateGuideItems([{ product_id: 'p1', qty: 240, unit: 'case' }, { product_id: 'p2', qty: 24, unit: 'case' }], products)
    expect(r.ok && r.rows).toEqual([
      { product_id: 'p1', qty: 240, unit: 'case', unit_size: 120, position: 0, note: null },
      { product_id: 'p2', qty: 24, unit: 'case', unit_size: 24, position: 1, note: null },
    ])
  })
  it('falls back to pieces for units the product does not offer, or a qty that is not whole units', () => {
    const r = validateGuideItems([{ product_id: 'p3', qty: 40, unit: 'case' }, { product_id: 'p2', qty: 5, unit: 'pack' }, { product_id: 'p1', qty: 13, unit: 'pack' }], products)
    expect(r.ok && r.rows.map((x) => [x.product_id, x.unit, x.unit_size])).toEqual([['p3', 'pc', null], ['p2', 'pc', null], ['p1', 'pc', null]])
  })
  it('ignores client-sent sizes and keeps the first of a duplicated product', () => {
    const r = validateGuideItems([{ product_id: 'p1', qty: 12, unit: 'pack', unit_size: 999 }, { product_id: 'p1', qty: 1 }], products)
    expect(r.ok && r.rows).toEqual([{ product_id: 'p1', qty: 12, unit: 'pack', unit_size: 12, position: 0, note: null }])
  })
  it('refuses unknown products, bad quantities and non-lists', () => {
    const err = (x: unknown) => { const r = validateGuideItems(x, products); return r.ok ? null : r.error }
    expect(err([{ product_id: 'nope', qty: 1 }])).toMatch(/no longer exists/)
    expect(err([{ product_id: 'p1', qty: 0 }])).toMatch(/whole quantity/)
    expect(err([{ product_id: 'p1', qty: 1.5 }])).toMatch(/whole quantity/)
    expect(err('x')).toMatch(/list/)
  })
})

describe('mergeGuideItems', () => {
  it('adds pieces for a product already there, keeping a unit that still divides', () => {
    const base = [{ product_id: 'p1', qty: 120, unit: 'case' as const, unit_size: 120, position: 0, note: null }]
    expect(mergeGuideItems(base, [{ product_id: 'p1', qty: 120, unit: 'case', unit_size: 120, position: 0, note: null }])[0]).toMatchObject({ qty: 240, unit: 'case' })
    expect(mergeGuideItems(base, [{ product_id: 'p1', qty: 12, unit: 'pack', unit_size: 12, position: 0, note: null }])[0]).toMatchObject({ qty: 132, unit: 'pack', unit_size: 12 })
    expect(mergeGuideItems(base, [{ product_id: 'p1', qty: 5, unit: 'pc', unit_size: null, position: 0, note: null }])[0]).toMatchObject({ qty: 125, unit: 'pc', unit_size: null })
  })
  it('appends new products at the end', () => {
    const out = mergeGuideItems([{ product_id: 'p1', qty: 12, unit: 'pc', unit_size: null, position: 0, note: null }], [{ product_id: 'p2', qty: 24, unit: 'case', unit_size: 24, position: 0, note: null }])
    expect(out.map((x) => [x.product_id, x.position])).toEqual([['p1', 0], ['p2', 1]])
  })
})

describe('cartLinesFromGuide', () => {
  const view = (id: string, o: Partial<GuideItemView> = {}): GuideItemView => ({
    product_id: id, qty: 240, unit: 'case', unit_size: 120, position: 0, note: null, available: true,
    product: { id, sku: `S-${id}`, name: `N ${id}`, image_url: null, stock_qty: 5, is_active: true, manually_hidden: false, price_cents: 150, case_price_cents: 75 },
    ...o,
  })
  it('adds pieces with the unit, skipping items no longer available', () => {
    const lines = cartLinesFromGuide([view('a'), view('b', { available: false }), view('c', { unit: 'pc', unit_size: null, qty: 5 })])
    expect(lines).toEqual([
      { productId: 'a', sku: 'S-a', name: 'N a', priceCents: 150, imageUrl: null, qty: 240, unit: 'case', unitSize: 120 },
      { productId: 'c', sku: 'S-c', name: 'N c', priceCents: 150, imageUrl: null, qty: 5 },
    ])
  })
  it('sends price 0 when the viewer may not see prices (the cart reprices)', () => {
    expect(cartLinesFromGuide([view('a', { product: { ...view('a').product!, price_cents: null } })])[0].priceCents).toBe(0)
  })
})
