import { NextRequest, NextResponse } from 'next/server'
import type { LineEdit, PoAction } from '@/lib/purchase-orders-db'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/purchase-orders/<id>
//   { action: 'save', supplier?, expectedAt?, notes?, lines?: [{ id, cases?, pieces?, unitPriceCents? }], remove?: [lineId] }
//   { action: 'add', sku }            add a product to a draft
//   { action: 'send' }                draft -> sent: now counts as stock on order
//   { action: 'cancel' }              nothing received yet -> cancelled
//   { action: 'delete' }              drafts only
//   { action: 'close_short', lineId } the rest of a line won't come
// In the app only: nothing here talks to QuickBooks or Erply.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const b = (body ?? {}) as Record<string, unknown>
  let a: PoAction
  if (b.action === 'save') {
    a = {
      action: 'save',
      supplier: typeof b.supplier === 'string' ? b.supplier : undefined,
      expectedAt: typeof b.expectedAt === 'string' || b.expectedAt === null ? (b.expectedAt as string | null) : undefined,
      notes: typeof b.notes === 'string' ? b.notes : undefined,
      lines: Array.isArray(b.lines) ? (b.lines as LineEdit[]).filter((l) => typeof l?.id === 'string').slice(0, 500) : undefined,
      remove: Array.isArray(b.remove) ? b.remove.filter((r): r is string => typeof r === 'string').slice(0, 500) : undefined,
    }
  } else if (b.action === 'add') {
    if (typeof b.sku !== 'string') return NextResponse.json({ error: 'sku is required.' }, { status: 400 })
    a = { action: 'add', sku: b.sku.slice(0, 60) }
  } else if (b.action === 'close_short') {
    if (typeof b.lineId !== 'string') return NextResponse.json({ error: 'lineId is required.' }, { status: 400 })
    a = { action: 'close_short', lineId: b.lineId }
  } else if (b.action === 'send' || b.action === 'cancel' || b.action === 'delete') {
    a = { action: b.action }
  } else {
    return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
  }
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { updateOrder } = await import('@/lib/purchase-orders-db')
    const r = await updateOrder(getAdminClient(), id, a)
    if ('error' in r) return NextResponse.json({ error: r.error }, { status: 409 })
    return NextResponse.json(r)
  } catch (err) {
    console.error('[admin/purchase-orders/id] failed:', err)
    return NextResponse.json({ error: 'Could not save.' }, { status: 500 })
  }
}
