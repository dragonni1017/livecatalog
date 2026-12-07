import { NextRequest, NextResponse } from 'next/server'
import { searchWords, wordOrFilter } from '@/lib/search-terms'
import { hiddenReason, showAllProducts } from '@/lib/admin-catalog-view'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const qRaw = searchParams.get('q') ?? ''
  // Strip chars that would break PostgREST's filter syntax (same as the
  // main catalog search in app/(catalog)/page.tsx).
  const q = qRaw.replace(/[%,()]/g, '')

  if (q.length < 2) {
    return NextResponse.json({ results: [] }, { headers: { 'Cache-Control': 'no-store' } })
  }

  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()

  // Per word, plural-tolerant, like the grid search: "floral boxes" finds
  // "Box, Floral".
  let query = db
    .from('products')
    .select('id, sku, name, price_cents, image_url, is_active, manually_hidden, category:categories!products_category_id_fkey(name)')
  // An admin's "show all products" view (lib/admin-catalog-view.ts) finds
  // hidden and inactive products too, labelled below.
  const showAll = await showAllProducts()
  if (!showAll) query = query.eq('is_active', true).eq('manually_hidden', false)
  // Synonyms and category names too (lib/search-terms.ts), so "stationary"
  // finds Stationery & Office products here as on the grid. A failed category
  // lookup just leaves category matching out.
  const { data: cats } = await db.from('categories').select('id, name')
  // Admin synonyms from /admin/zero-results too ({} until migration 0099).
  const { loadSearchSynonyms } = await import('@/lib/search-synonyms')
  const extra = await loadSearchSynonyms()
  for (const word of searchWords(q)) query = query.or(wordOrFilter(word, ['name', 'sku', 'barcode'], cats ?? [], extra))
  const { data, error } = await query.limit(6)

  if (error) {
    console.error('[suggest] query failed:', error.message)
    return NextResponse.json({ results: [] }, { headers: { 'Cache-Control': 'no-store' } })
  }

  const results = (data ?? []).map((p: {
    id: string
    sku: string
    name: string
    price_cents: number
    image_url: string | null
    is_active: boolean
    manually_hidden: boolean | null
    category: { name: string }[] | { name: string } | null
  }) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    price_cents: p.price_cents,
    image_url: p.image_url,
    category_name: [
      hiddenReason(p),
      Array.isArray(p.category) ? p.category[0]?.name : (p.category as { name: string } | null)?.name,
    ]
      .filter(Boolean)
      .join(' · ') || null,
  }))

  // "Show prices only to approved customers" (migration 0093): no price for
  // anyone else. (Nothing on the dropdown shows it; it's just not sent.)
  const { getPriceAudience } = await import('@/lib/price-access')
  const priced = (await getPriceAudience(db)) === 'priced'
  return NextResponse.json(
    { results: priced ? results : results.map((r) => ({ ...r, price_cents: null })) },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
