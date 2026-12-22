import { revalidateTag, unstable_cache } from 'next/cache'

// Rarely-changing catalog data shared across requests and server instances
// (Next's data cache via unstable_cache: still the supported API for database
// reads without the app-wide Cache Components switch, and it persists across
// deployments). Plan 4 of docs/SITE-IMPROVEMENTS-PLAN.md.
//
// Rules:
//  - The cached function THROWS on a failed read, so a failure is never
//    stored. Callers catch and fall back to their old uncached behaviour for
//    that one view (a cached "defaults" row would, for display settings, show
//    prices to everyone for an hour).
//  - Outside a Next request (tests, scripts) there is no cache: the function
//    just runs.
//  - An admin save that changes cached data calls expireTag, which drops it
//    everywhere at once.

export const CACHE_TAGS = {
  displaySettings: 'display-settings',
  priceTiers: 'price-tiers',
  categories: 'categories',
  categoryCounts: 'category-counts',
  /** Admin reorder report's 12-month sales sums (lib/reorder-load.ts). */
  reorderSales: 'reorder-sales',
} as const

export function sharedCache<A extends unknown[], R>(
  fn: (...args: A) => Promise<R>,
  key: string[],
  opts: { tags: string[]; revalidate: number },
): (...args: A) => Promise<R> {
  const cached = unstable_cache(fn, key, opts)
  return async (...args: A) => {
    try {
      return await cached(...args)
    } catch (err) {
      if (err instanceof Error && /incrementalCache missing/.test(err.message)) return fn(...args)
      throw err
    }
  }
}

/** Drop a tag's cached data now (not stale-while-revalidate). Never throws. */
export function expireTag(tag: string): void {
  try {
    revalidateTag(tag, { expire: 0 })
  } catch {
    // no Next request context (scripts, tests)
  }
}
