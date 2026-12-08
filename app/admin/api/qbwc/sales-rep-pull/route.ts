import { NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { requestSalesRepPull } from '@/lib/qb-sales-reps'

export const dynamic = 'force-dynamic'

// POST -> ask Web Connector to pull QuickBooks' sales rep list now (migration
// 0108, lib/qb-sales-reps.ts); it runs on the next poll. It also runs by
// itself weekly. Under /admin, so middleware.ts already requires the admin role.
export async function POST() {
  try {
    const actor = await getActorEmail()
    const r = await requestSalesRepPull(getAdminClient(), { by: actor })
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status })
    await logAudit({ action: 'qb_sales_rep_pull_requested', entity_type: 'qb_sales_rep_pull', entity_id: '1', new_value: 'requested', performed_by: actor })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/qbwc/sales-rep-pull]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not request it.' }, { status: 500 })
  }
}
