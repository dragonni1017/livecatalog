import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { loadCustomerReps } from '@/lib/customer-reps'
import { loadActivity } from '@/lib/customer-activity'
import { parseDays, quietCsv, quietRows } from '@/lib/gone-quiet'

export const dynamic = 'force-dynamic'

// GET ?days=60|90&code=&q= -> CSV of customers gone quiet (lib/gone-quiet.ts),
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
    const rows = quietRows(data.customers, activity.byId, { days, code: sp.get('code') || undefined, q: sp.get('q') ?? '' })
    return new NextResponse(quietCsv(rows), {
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
