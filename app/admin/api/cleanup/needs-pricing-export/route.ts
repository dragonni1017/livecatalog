import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware gates it behind the admin login.
//
// GET /admin/api/cleanup/needs-pricing-export: every active product with no
// price as an .xlsx for whoever sets prices (lib/price-handoff.ts). Read-only.
export async function GET() {
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { loadPriceHandoff, priceHandoffXlsx } = await import('@/lib/price-handoff')
    const buf = priceHandoffXlsx(await loadPriceHandoff(getAdminClient()))
    // The office's date (Pacific), not UTC, in the file name.
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="needs-price-${day}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/cleanup/needs-pricing-export] error:', err)
    return NextResponse.json({ error: 'Export failed' }, { status: 500 })
  }
}
