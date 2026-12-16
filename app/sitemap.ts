import type { MetadataRoute } from 'next'
import { getAdminClient, supabase } from '@/lib/supabase'
import { loadLiveCollections } from '@/lib/collections'
import { buildSitemap, type SitemapMembership, type SitemapProduct } from '@/lib/sitemap-entries'

// Regenerated hourly so newly synced products get indexed without a redeploy.
export const revalidate = 3600

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const { data: categories } = await supabase.from('categories').select('id, slug')
  const collections = await loadLiveCollections(getAdminClient())

  // Every publicly visible product. PostgREST caps a select at 1000 rows, so
  // page through in 1000-row batches until a short page signals the end.
  // null on a failure: the categories are then all listed, undated.
  let products: SitemapProduct[] | null = []
  try {
    const PAGE = 1000
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await getAdminClient()
        .from('products')
        .select('id, updated_at')
        .eq('is_active', true)
        .eq('manually_hidden', false)
        .order('id')
        .range(from, from + PAGE - 1)
      if (error) throw error
      const rows = (data ?? []) as SitemapProduct[]
      products.push(...rows)
      if (rows.length < PAGE) break
    }
  } catch (err) {
    console.error('[sitemap] failed to load products:', err)
    products = null
  }

  // Category membership (product_categories), same as the ?category= filter.
  let memberships: SitemapMembership[] | null = []
  try {
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from('product_categories')
        .select('product_id, category_id')
        .order('product_id')
        .order('category_id')
        .range(from, from + 999)
      if (error) throw error
      memberships.push(...((data ?? []) as SitemapMembership[]))
      if (!data || data.length < 1000) break
    }
  } catch (err) {
    console.error('[sitemap] failed to load category membership:', err)
    memberships = null
  }

  return buildSitemap({ categories: categories ?? [], collections, products, memberships })
}
