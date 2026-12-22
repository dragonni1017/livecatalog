import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware gates it behind the admin login.
//
// GET /admin/api/count/plan-export: the count plan as an .xlsx to print for
// the floor (lib/count-plan-xlsx.ts). Read-only.
export async function GET() {
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { loadCountPlan } = await import('@/lib/count-plan-load')
    const { planXlsx } = await import('@/lib/count-plan-xlsx')
    const plan = await loadCountPlan(getAdminClient())
    // The office's date (Pacific), not UTC, in the file name.
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    const buf = planXlsx({ ...plan, day })
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="count-plan-${day}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/count/plan-export] error:', err)
    return NextResponse.json({ error: 'Export failed' }, { status: 500 })
  }
}
