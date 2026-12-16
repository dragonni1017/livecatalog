import type { Metadata } from 'next'
import { departmentBySlug } from '@/lib/category-groups'

// Title, description, canonical link and robots for the home/search page
// (app/(catalog)/page.tsx), which serves the landing view, every category
// (?category=), department (?dept=) and search (?q=). Without this they all
// shared the site-wide default title.
//
// Canonical: a category or department page is ONE page to a search engine,
// whatever page number, sort, per-page or filter is on the URL. Searches
// are not indexed (noindex, links still followed): endless near-duplicate
// pages that only repeat products already listed under their categories.
// Pure.

export interface CatalogMetaParams {
  q?: string
  category?: string
  dept?: string
}

const SITE = 'L & Y USA'

export function catalogMetadata(sp: CatalogMetaParams, categories: { name: string; slug: string }[]): Metadata {
  const q = sp.q?.trim()
  if (q) {
    return {
      title: `Search: ${q.slice(0, 60)}`,
      robots: { index: false, follow: true },
    }
  }
  if (sp.category) {
    const c = categories.find((x) => x.slug === sp.category)
    // Unknown (or renamed: the page redirects those) categories aren't indexed.
    if (!c) return { title: 'Category not found', robots: { index: false, follow: true } }
    return {
      title: `${c.name} wholesale`,
      description: `Wholesale ${c.name} from ${SITE}. Browse the range, check availability, and request a quote.`,
      alternates: { canonical: `/?category=${encodeURIComponent(c.slug)}` },
      openGraph: { title: `${c.name} wholesale · ${SITE}` },
    }
  }
  const dept = departmentBySlug(sp.dept)
  if (dept) {
    return {
      title: `${dept.name} wholesale`,
      description: `Wholesale ${dept.name.toLowerCase()} from ${SITE}: ${dept.categories.slice(0, 6).join(', ')} and more. Check availability and request a quote.`,
      alternates: { canonical: `/?dept=${encodeURIComponent(sp.dept!)}` },
      openGraph: { title: `${dept.name} wholesale · ${SITE}` },
    }
  }
  // Landing view (with or without sort/page/filters): the site default title.
  return { alternates: { canonical: '/' } }
}
