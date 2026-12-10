import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { DUP_DISMISS, DUP_REOPEN, isGroupId } from '@/lib/duplicates'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/duplicates { group, action: 'dismiss' | 'reopen' }
//   dismiss  "Not duplicates": the group leaves /admin/duplicates
//   reopen   put it back
// Hiding one of the products isn't here: it's PATCH /admin/api/products
// { manually_hidden: true }, which is audited on its own. The decision IS the
// audit row (latest of the two wins), so no table is needed; it's written
// directly so a failure is reported, not swallowed.

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { group?: unknown; action?: unknown; label?: unknown } | null
  const group = body?.group
  const action = body?.action
  if (!isGroupId(group) || (action !== 'dismiss' && action !== 'reopen')) {
    return NextResponse.json({ error: 'Send { group, action: "dismiss" | "reopen" }' }, { status: 400 })
  }
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()
    const ids = group.split('+')
    const { data: found, error: pErr } = await db.from('products').select('id, sku').in('id', ids)
    if (pErr) throw pErr
    if ((found ?? []).length !== ids.length) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    const { error } = await db.from('audit_log').insert({
      action: action === 'dismiss' ? DUP_DISMISS : DUP_REOPEN,
      entity_type: 'product_group',
      entity_id: group,
      entity_label: (found ?? []).map((p) => p.sku).sort().join(', ').slice(0, 500),
      old_value: null,
      new_value: action === 'dismiss' ? 'not duplicates' : 'back on Possible duplicates',
      performed_by: (await getSessionUser())?.email ?? 'admin',
    })
    if (error) throw error
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/api/duplicates] error:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to save' }, { status: 500 })
  }
}
