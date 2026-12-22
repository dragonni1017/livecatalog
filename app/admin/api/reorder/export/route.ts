import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware gates it behind the admin login.
//
// GET /admin/api/reorder/export?cat=<category>: the reorder report as an
// .xlsx for purchasing (lib/reorder-load.ts). Read-only.
export async function GET(req: Request) {
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { loadReorder, reorderXlsx } = await import('@/lib/reorder-load')
    const cat = new URL(req.url).searchParams.get('cat') ?? ''
    const { rows } = await loadReorder(getAdminClient())
    const buf = reorderXlsx(cat ? rows.filter((r) => r.category === cat) : rows)
    // The office's date (Pacific), not UTC, in the file name.
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="reorder-${day}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/reorder/export] error:', err)
    return NextResponse.json({ error: 'Export failed' }, { status: 500 })
  }
}
