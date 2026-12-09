import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { loadSlowMovers, parseFilters, slowCsv } from '@/lib/slow-movers'

export const dynamic = 'force-dynamic'

// GET /admin/api/slow-movers?sales=&show=&dept=&placeholder=  -> CSV of the
// slow-moving stock report with the same filters as /admin/slow-movers (all
// rows, not just the first 500). Under /admin: admin login and two-factor.
export async function GET(request: NextRequest) {
  const sp = Object.fromEntries(request.nextUrl.searchParams)
  try {
    const data = await loadSlowMovers(getAdminClient(), parseFilters(sp))
    if (!data.built) return NextResponse.json({ error: 'No sales data yet: pull invoice history and rebuild the sales summaries first.' }, { status: 409 })
    const day = new Date().toISOString().slice(0, 10)
    return new NextResponse(slowCsv(data.report.rows), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="slow-moving-stock-${day}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/slow-movers CSV]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not build the report.' }, { status: 500 })
  }
}
