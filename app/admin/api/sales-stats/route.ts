import { NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { rebuildSalesStats } from '@/lib/sales-stats'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

// POST /admin/api/sales-stats: rebuild the sales summaries (lib/sales-stats.ts,
// migration 0115) now, instead of waiting for the nightly job after an
// invoice pull. Under /admin: admin login and two-factor.
export async function POST() {
  const db = getAdminClient()
  const r = await rebuildSalesStats(db)
  await logAudit({ action: 'sales_stats_rebuilt', entity_type: 'sales_stats', entity_label: r.ok ? 'rebuilt' : 'failed', new_value: r.message, performed_by: await getActorEmail() })
  return NextResponse.json(r, { status: r.ok ? 200 : 409 })
}
