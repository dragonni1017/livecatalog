import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getPriceAudience } from '@/lib/price-access'
import { getSessionUser } from '@/lib/auth-server'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

// POST { ids: string[] } -> { audience, prices: { [id]: { price_cents, case_price_cents, volume_tiers } } }
//
// Prices for catalog pages while "Show prices only to approved customers" is
// on (migration 0093). Those pages are cached and carry no prices, so a priced
// visitor's browser asks here (lib/use-gated-prices.ts batches one call per
// page). Every /api/* route is public: the session decides (lib/price-access.ts),
// and anyone not 'priced' gets an empty map. Only products the catalog shows.

const MAX_IDS = 200
const limiter = createRateLimiter({ name: 'prices', limit: 120, windowMs: 60_000, shared: false })

export async function POST(request: NextRequest) {
  if (!(await limiter.hit(clientIp(request)))) return NextResponse.json({ error: 'Too many requests.' }, { status: 429 })
  const body = await request.json().catch(() => ({}))
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x: unknown): x is string => typeof x === 'string' && x.length <= 64))] : []
  if (ids.length > MAX_IDS) return NextResponse.json({ error: `At most ${MAX_IDS} products per request.` }, { status: 400 })

  const db = getAdminClient()
  const user = await getSessionUser()
  const audience = await getPriceAudience(db, { user })
  if (audience !== 'priced' || ids.length === 0) return NextResponse.json({ audience, prices: {} })

  let query = db.from('products').select('id, price_cents, case_price_cents, volume_tiers').in('id', ids)
  // An admin's "show all products" view lists hidden ones too.
  if (user?.app_metadata?.role !== 'admin') query = query.eq('is_active', true).eq('manually_hidden', false)
  const { data, error } = await query
  if (error) {
    console.error('[api/prices]', error.message)
    return NextResponse.json({ error: 'Could not load prices.' }, { status: 500 })
  }
  const prices: Record<string, { price_cents: number; case_price_cents: number | null; volume_tiers: unknown }> = {}
  for (const p of data ?? []) prices[p.id] = { price_cents: p.price_cents, case_price_cents: p.case_price_cents ?? null, volume_tiers: p.volume_tiers ?? null }
  return NextResponse.json({ audience, prices }, { headers: { 'Cache-Control': 'private, no-store' } })
}
