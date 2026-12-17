/**
 * Server-only rep price-tier helper: a plain DB read (no cookies()/headers()),
 * so it's safe to call from ISR-cached server components like ProductCard —
 * it doesn't force the page out of static rendering. Which tier (if any)
 * actually applies is resolved separately:
 *  - for DISPLAY, client-side (see components/catalog/TierSwitcher.tsx +
 *    lib/use-tier-discount.ts), so anonymous-shopper traffic keeps its
 *    static/ISR caching.
 *  - for the real order price, server-side in app/api/orders/route.ts
 *    (already fully dynamic) via request.cookies — re-verified against a
 *    real rep session and the price_tiers table, never trusted from the
 *    client.
 */
import { cache } from 'react'
import { CACHE_TAGS, sharedCache } from '@/lib/shared-cache'
import { getAdminClient } from '@/lib/supabase'
import type { PriceTier } from '@/lib/rep-tier-shared'

// React.cache dedupes this within a single request/render pass — ProductCard
// renders once per product in a grid, this only hits Supabase once per page.
// Shared across requests for an hour (lib/shared-cache.ts): price_tiers only
// changes by migration / SQL editor. A failed read is never cached.
const readActivePriceTiers = sharedCache(async (): Promise<PriceTier[]> => {
  const { data, error } = await getAdminClient()
    .from('price_tiers')
    .select('code, label, discount_percent, case_multiplier')
    .eq('active', true)
    .order('display_order')
  if (error) throw new Error(`price_tiers: ${error.message}`)
  return (data ?? []) as PriceTier[]
}, ['price-tiers-v1'], { tags: [CACHE_TAGS.priceTiers], revalidate: 3600 })

export const getActivePriceTiers = cache(async (): Promise<PriceTier[]> => {
  try {
    return await readActivePriceTiers()
  } catch {
    const { data } = await getAdminClient()
      .from('price_tiers')
      .select('code, label, discount_percent, case_multiplier')
      .eq('active', true)
      .order('display_order')
    return (data ?? []) as PriceTier[]
  }
})
