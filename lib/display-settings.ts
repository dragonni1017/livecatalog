import { cache } from 'react'
import { supabase } from './supabase'
import { CACHE_TAGS, sharedCache } from './shared-cache'

export interface DisplaySettings {
  show_stock_listing: boolean
  show_stock_detail: boolean
  show_sku_barcode_listing: boolean
  show_sku_barcode_detail: boolean
  show_category_listing: boolean
  show_category_detail: boolean
  show_pack_info_listing: boolean
  show_pack_info_detail: boolean
  show_price_listing: boolean
  show_price_detail: boolean
  /**
   * Migration 0093: prices only for signed-in customers with an active tier
   * (and reps/admins). See lib/price-access.ts. Off by default.
   */
  prices_require_tier: boolean
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  show_stock_listing: true,
  show_stock_detail: true,
  show_sku_barcode_listing: true,
  show_sku_barcode_detail: true,
  show_category_listing: true,
  show_category_detail: true,
  show_pack_info_listing: true,
  show_pack_info_detail: true,
  show_price_listing: true,
  show_price_detail: true,
  prices_require_tier: false,
}

// Shared across requests for an hour (lib/shared-cache.ts); the admin save
// (/admin/api/display-settings) drops it at once, so a change, above all
// prices_require_tier, shows on the next view. Throws on a failed read so a
// failure (and the all-on defaults it would mean) is never cached.
const readDisplaySettings = sharedCache(async (): Promise<DisplaySettings> => {
  const { data, error } = await supabase.from('display_settings').select('*').eq('id', 1).single()
  if (error || !data) throw new Error(`display_settings: ${error?.message ?? 'no row'}`)
  return { ...DEFAULT_DISPLAY_SETTINGS, ...data }
}, ['display-settings-v1'], { tags: [CACHE_TAGS.displaySettings], revalidate: 3600 })

// React.cache dedupes this per request — ProductCard calls it once per card
// but a grid of 50 products still only costs one DB round trip. Falls back to
// all-on defaults if the row (or table, pre-migration) is missing so the
// storefront never breaks because of this optional table.
export const getDisplaySettings = cache(async (): Promise<DisplaySettings> => {
  try {
    return await readDisplaySettings()
  } catch {
    const { data } = await supabase.from('display_settings').select('*').eq('id', 1).single()
    if (!data) return DEFAULT_DISPLAY_SETTINGS
    return { ...DEFAULT_DISPLAY_SETTINGS, ...data }
  }
})
