import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { MAX_SET, refreshErplyCustomers, setCustomerTiers, tierChoice, type TierGroup } from '@/lib/customer-tiers'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/customer-tiers
//   { action: 'refresh' }                        re-read every Erply customer (~40s)
//   { action: 'set', customerIds: [...], tier }  set Erply group + lyusa.app tier,
//                                                 at most MAX_SET per call
// See lib/customer-tiers.ts for the order of writes.

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { action?: unknown; customerIds?: unknown; tier?: unknown } | null
  const { getAdminClient } = await import('@/lib/supabase')
  const db = getAdminClient()
  try {
    if (body?.action === 'refresh') {
      return NextResponse.json({ ok: true, ...(await refreshErplyCustomers(db)) })
    }
    if (body?.action === 'set') {
      const tier = typeof body.tier === 'string' ? body.tier : ''
      if (!tierChoice(tier)) return NextResponse.json({ error: 'Pick a tier' }, { status: 400 })
      const ids = Array.isArray(body.customerIds) ? body.customerIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : []
      if (ids.length === 0) return NextResponse.json({ error: 'Select at least one customer' }, { status: 400 })
      if (ids.length > MAX_SET) return NextResponse.json({ error: `At most ${MAX_SET} customers at a time` }, { status: 400 })
      const performedBy = (await getSessionUser())?.email ?? 'admin'
      const result = await setCustomerTiers(db, ids, tier as TierGroup, performedBy)
      return NextResponse.json({ ok: result.failed.length === 0, ...result })
    }
    return NextResponse.json({ error: 'Send { action: "refresh" } or { action: "set", customerIds, tier }' }, { status: 400 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed'
    console.error('[admin/customer-tiers]', message)
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
