import { beforeEach, describe, expect, it, vi } from 'vitest'

// A stand-in for Next's data cache that behaves like the real one where it
// matters: a resolved result is kept per key; a thrown one is not.
const store = vi.hoisted(() => new Map<string, unknown>())
const db = vi.hoisted(() => ({ fail: false, row: { prices_require_tier: true, show_stock_listing: false } as Record<string, unknown> | null, reads: 0 }))
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, key: string[]) => async (...a: unknown[]) => {
    const k = JSON.stringify([key, a])
    if (store.has(k)) return store.get(k)
    const v = await fn(...a)
    store.set(k, v)
    return v
  },
  revalidateTag: () => { store.clear() },
}))
vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), cache: <T,>(f: T) => f }))
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ single: async () => { db.reads++; return db.fail ? { data: null, error: { message: 'timeout' } } : { data: db.row, error: null } } }) }) }),
  },
}))
const { getDisplaySettings, DEFAULT_DISPLAY_SETTINGS } = await import('../lib/display-settings')
const { expireTag, CACHE_TAGS } = await import('../lib/shared-cache')

beforeEach(() => { store.clear(); db.fail = false; db.reads = 0; db.row = { prices_require_tier: true, show_stock_listing: false } })

describe('shared cache: display settings', () => {
  it('a good read is shared: the second view does not hit the database', async () => {
    expect((await getDisplaySettings()).prices_require_tier).toBe(true)
    await getDisplaySettings()
    expect(db.reads).toBe(1)
  })
  it('a failed read is NOT cached: that view gets the old fallback, the next view reads again', async () => {
    db.fail = true
    expect(await getDisplaySettings()).toEqual(DEFAULT_DISPLAY_SETTINGS) // old behaviour for that one view
    db.fail = false
    expect((await getDisplaySettings()).prices_require_tier).toBe(true) // not stuck on the defaults
    expect(store.size).toBe(1)
  })
  it('the admin save (expireTag) makes the next view read the new value', async () => {
    await getDisplaySettings()
    db.row = { prices_require_tier: false }
    expect((await getDisplaySettings()).prices_require_tier).toBe(true) // still cached
    expireTag(CACHE_TAGS.displaySettings)
    expect((await getDisplaySettings()).prices_require_tier).toBe(false)
  })
})
