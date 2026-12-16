import { describe, expect, it } from 'vitest'
import { catalogMetadata } from '../lib/catalog-metadata'
import { buildSitemap } from '../lib/sitemap-entries'
import robots, { DISALLOW } from '../app/robots'

const cats = [{ id: 'c1', name: 'Tumblers', slug: 'tumblers' }, { id: 'c2', name: 'Plush', slug: 'plush' }, { id: 'c3', name: 'Empty', slug: 'empty' }]

describe('catalogMetadata', () => {
  it('category: own title, description and a canonical without page/sort/filters', () => {
    const m = catalogMetadata({ category: 'tumblers' }, cats)
    expect(m.title).toBe('Tumblers wholesale')
    expect(m.description).toContain('Wholesale Tumblers')
    expect(m.alternates?.canonical).toBe('/?category=tumblers')
    expect(m.robots).toBeUndefined()
  })
  it('search: titled, not indexed, links followed', () => {
    const m = catalogMetadata({ q: '  bear ', category: 'tumblers' }, cats)
    expect(m.title).toBe('Search: bear')
    expect(m.robots).toEqual({ index: false, follow: true })
  })
  it('unknown category: not indexed', () => {
    expect(catalogMetadata({ category: 'nope' }, cats).robots).toEqual({ index: false, follow: true })
  })
  it('department: own title and canonical', () => {
    const m = catalogMetadata({ dept: 'toys' }, cats)
    expect(m.title).toBe('Toys wholesale')
    expect(m.alternates?.canonical).toBe('/?dept=toys')
  })
  it('landing view (any sort/page): site default title, canonical /', () => {
    const m = catalogMetadata({}, cats)
    expect(m.title).toBeUndefined()
    expect(m.alternates?.canonical).toBe('/')
  })
})

describe('buildSitemap', () => {
  const products = [{ id: 'p1', updated_at: '2026-12-01T00:00:00Z' }, { id: 'p2', updated_at: '2026-12-10T00:00:00Z' }]
  // p2 is in Plush only as a second category; p9 is hidden (not in products).
  const memberships = [{ product_id: 'p1', category_id: 'c1' }, { product_id: 'p2', category_id: 'c1' }, { product_id: 'p2', category_id: 'c2' }, { product_id: 'p9', category_id: 'c3' }]
  const urls = (s: ReturnType<typeof buildSitemap>) => s.map((e) => e.url.replace('https://lyusa.app', ''))

  it('lists home, New arrivals, Best sellers, categories with visible products, collections, products', () => {
    const s = buildSitemap({ categories: cats, collections: [{ slug: 'spring' }], products, memberships })
    expect(urls(s)).toEqual(['', '/new-arrivals', '/best-sellers', '/?category=tumblers', '/?category=plush', '/collections/spring', '/product/p1', '/product/p2'])
  })
  it('dates a category by its newest visible product, second categories included', () => {
    const s = buildSitemap({ categories: cats, collections: [], products, memberships })
    const at = (slug: string) => (s.find((e) => e.url.endsWith(`?category=${slug}`))?.lastModified as Date).toISOString()
    expect(at('tumblers')).toBe('2026-12-10T00:00:00.000Z')
    expect(at('plush')).toBe('2026-12-10T00:00:00.000Z')
  })
  it('a failed load lists every category, undated', () => {
    for (const s of [buildSitemap({ categories: cats, collections: [], products: null, memberships }), buildSitemap({ categories: cats, collections: [], products, memberships: null })]) {
      const c = s.filter((e) => e.url.includes('?category='))
      expect(c).toHaveLength(3)
      expect(c.every((e) => e.lastModified === undefined)).toBe(true)
    }
  })
})

describe('robots', () => {
  it('blocks admin, api and the per-person pages; points at the sitemap', () => {
    const r = robots()
    const rules = Array.isArray(r.rules) ? r.rules[0] : r.rules
    expect(rules.disallow).toEqual(DISALLOW)
    for (const p of ['/admin', '/api', '/rep', '/cart', '/account', '/my-orders', '/order/', '/quote/']) expect(DISALLOW).toContain(p)
    expect(DISALLOW).not.toContain('/product')
    expect(r.sitemap).toBe('https://lyusa.app/sitemap.xml')
  })
})
