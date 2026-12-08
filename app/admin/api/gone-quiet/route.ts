import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { loadCustomerReps } from '@/lib/customer-reps'
import { loadActivity } from '@/lib/customer-activity'
import { parseDays, quietCsv, quietRows } from '@/lib/gone-quiet'
import { calledWithin, loadLatestFollowups, OUTCOME_LABEL, RECENT_DAYS } from '@/lib/followups'

export const dynamic = 'force-dynamic'

// GET ?days=60|90&code=&q=&contacted=hide -> CSV of customers gone quiet (lib/gone-quiet.ts),
// the same list /admin/gone-quiet shows. Under /admin, so middleware.ts
// already requires the admin role.
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams
  const days = parseDays(sp.get('days') ?? undefined)
  try {
    const db = getAdminClient()
    const data = await loadCustomerReps(db)
    const activity = await loadActivity(db, data.customers.map((c) => c.listId))
    if (!activity.ready) return NextResponse.json({ error: 'No invoice history yet: pull it on QuickBooks → Customers.' }, { status: 409 })
    const all = quietRows(data.customers, activity.byId, { days, code: sp.get('code') || undefined, q: sp.get('q') ?? '' })
    const calls = await loadLatestFollowups(db, all.map((r) => r.listId))
    const rows = sp.get('contacted') === 'hide' ? all.filter((r) => !calledWithin(calls.byId.get(r.listId), RECENT_DAYS)) : all
    const lastCall = calls.available
      ? (id: string) => {
          const f = calls.byId.get(id)
          return f ? { date: f.logged_at.slice(0, 10), outcome: OUTCOME_LABEL[f.outcome], by: f.logged_by, note: f.note ?? '' } : null
        }
      : undefined
    return new NextResponse(quietCsv(rows, lastCall), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="gone-quiet-${days}d-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/gone-quiet csv]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not build the list.' }, { status: 500 })
  }
}
