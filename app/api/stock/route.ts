import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { isStaffRole } from '@/lib/stock-visibility'

export const dynamic = 'force-dynamic'

// POST /api/stock  { ids: string[] }  ->  { stock: { [productId]: qty } }
//
// Stock for signed-in reps and admins only (lib/stock-visibility.ts): the
// catalog pages carry no stock when it's hidden from customers, and a rep's
// browser asks here. Every /api/* route is public (middleware.ts), so this
// session + role check is the only guard: anyone else gets 403.
const MAX_IDS = 200

export async function POST(request: NextRequest) {
  const user = await getSessionUser().catch(() => null)
  if (!user || !isStaffRole(user.app_metadata?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid request' }, { status: 400 }) }
  const raw = (body as { ids?: unknown } | null)?.ids
  if (!Array.isArray(raw)) return NextResponse.json({ error: 'ids must be an array' }, { status: 400 })
  const ids = [...new Set(raw.filter((s): s is string => typeof s === 'string').map((s) => s.trim()).filter(Boolean))].slice(0, MAX_IDS)
  if (!ids.length) return NextResponse.json({ stock: {} })
  const { getAdminClient } = await import('@/lib/supabase')
  const { data, error } = await getAdminClient().from('products').select('id, stock_qty').in('id', ids)
  if (error) return NextResponse.json({ error: 'Lookup failed' }, { status: 500 })
  const stock: Record<string, number> = {}
  for (const p of (data ?? []) as { id: string; stock_qty: number | null }[]) stock[String(p.id)] = p.stock_qty ?? 0
  return NextResponse.json({ stock }, { headers: { 'Cache-Control': 'private, no-store' } })
}
