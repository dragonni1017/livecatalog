import { NextRequest, NextResponse } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/stock-count  { binId } | { categoryId } | { productIds, label }  ->  { id }
// ({ productIds, label } = a planned session from /admin/count/plan.)
// Opens a count (docs/STOCK-COUNT-PLAN.md): the bin's (or the category's
// unbinned) active products, each with Erply's stock now. Writes nothing to Erply.
export async function POST(request: NextRequest) {
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const b = (body ?? {}) as Record<string, unknown>
  const binId = typeof b.binId === 'string' && /^[0-9a-f-]{36}$/i.test(b.binId) ? b.binId : null
  const categoryId = typeof b.categoryId === 'string' && /^[\w-]{1,40}$/.test(b.categoryId) ? b.categoryId : null
  const productIds = Array.isArray(b.productIds) && b.productIds.length > 0 && b.productIds.length <= 200 && b.productIds.every((x) => typeof x === 'string' && /^[\w-]{1,40}$/.test(x))
    ? (b.productIds as string[]) : null
  const label = typeof b.label === 'string' ? b.label.slice(0, 80) : ''
  if ([binId, categoryId, productIds].filter(Boolean).length !== 1) return NextResponse.json({ error: 'Pick a bin, a category or a planned session.' }, { status: 400 })
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { startCount } = await import('@/lib/stock-count-db')
    const actor = (await getActorEmail().catch(() => null)) ?? 'admin'
    const r = await startCount(getAdminClient(), binId ? { binId } : productIds ? { productIds, label } : { categoryId: categoryId! }, actor)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 400 })
    return NextResponse.json(r)
  } catch (err) {
    console.error('[admin/stock-count] start failed:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not start the count.' }, { status: 500 })
  }
}
