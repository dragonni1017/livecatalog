import { NextRequest, NextResponse } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/purchase-orders { items: [{ productId, cases }] }
//   -> a new draft order (lib/purchase-orders-db.ts). Cases are pieces for a
//   product without a case size. Nothing leaves the app.
export async function POST(request: NextRequest) {
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const raw = (body as { items?: unknown })?.items
  if (!Array.isArray(raw)) return NextResponse.json({ error: 'items is required.' }, { status: 400 })
  const items = raw
    .filter((i): i is { productId: string; cases: unknown } => typeof i?.productId === 'string')
    .map((i) => ({ productId: i.productId.slice(0, 40), cases: Number(i.cases) || 0 }))
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { createDraft } = await import('@/lib/purchase-orders-db')
    const actor = (await getActorEmail().catch(() => null)) ?? 'admin'
    const r = await createDraft(getAdminClient(), items, actor)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 409 })
    return NextResponse.json(r)
  } catch (err) {
    console.error('[admin/purchase-orders] create failed:', err)
    return NextResponse.json({ error: 'Could not create the order.' }, { status: 500 })
  }
}
