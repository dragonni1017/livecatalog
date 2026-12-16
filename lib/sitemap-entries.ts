import type { MetadataRoute } from 'next'

// The sitemap's entries (app/sitemap.ts), from rows already loaded. Pure.
//
// - Home, New arrivals, Best sellers.
// - Categories as /?category=<slug> (the real address: /category/<slug>
//   forwards there), dated by their newest visible product so a search
//   engine revisits the ones with something new. A category with no visible
//   product is left out (an empty page). If the products or memberships
//   failed to load (null), every category is listed, undated, as before.
// - Live collections.
// - Every visible product, dated by its updated_at.

export const SITE_BASE = 'https://lyusa.app'

export interface SitemapProduct { id: string; updated_at: string | null }
export interface SitemapMembership { product_id: string; category_id: string }

export function buildSitemap(input: {
  categories: { id: string; slug: string }[]
  collections: { slug: string }[]
  products: SitemapProduct[] | null
  /** product_categories rows (a product can be in several categories). */
  memberships: SitemapMembership[] | null
}): MetadataRoute.Sitemap {
  const entries: MetadataRoute.Sitemap = [
    { url: SITE_BASE, changeFrequency: 'daily', priority: 1 },
    { url: `${SITE_BASE}/new-arrivals`, changeFrequency: 'daily', priority: 0.7 },
    { url: `${SITE_BASE}/best-sellers`, changeFrequency: 'weekly', priority: 0.7 },
  ]

  // Dated only when both loaded; otherwise every category, undated.
  const known = !!input.products && !!input.memberships
  const updated = new Map((input.products ?? []).map((p) => [String(p.id), p.updated_at]))
  const newest = new Map<string, string>()
  const used = new Set<string>()
  for (const m of input.memberships ?? []) {
    if (!updated.has(String(m.product_id))) continue // not visible
    used.add(String(m.category_id))
    const at = updated.get(String(m.product_id))
    const was = newest.get(String(m.category_id))
    if (at && (!was || at > was)) newest.set(String(m.category_id), at)
  }
  for (const c of input.categories) {
    if (known && !used.has(String(c.id))) continue
    const at = newest.get(String(c.id))
    entries.push({ url: `${SITE_BASE}/?category=${c.slug}`, ...(at ? { lastModified: new Date(at) } : {}), changeFrequency: 'weekly', priority: 0.6 })
  }

  for (const c of input.collections) {
    entries.push({ url: `${SITE_BASE}/collections/${c.slug}`, changeFrequency: 'weekly', priority: 0.7 })
  }

  for (const p of input.products ?? []) {
    entries.push({
      url: `${SITE_BASE}/product/${p.id}`,
      lastModified: p.updated_at ? new Date(p.updated_at) : undefined,
      changeFrequency: 'weekly',
      priority: 0.8,
    })
  }
  return entries
}
