import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { loadSkuMatch, skuMatchCsv, type CsvPart } from '@/lib/sku-match'

export const dynamic = 'force-dynamic'

// GET /admin/api/sku-match?part=missing|hidden|suggestions -> CSV of one list
// of the SKU match report (lib/sku-match.ts). Under /admin: admin login + 2FA.
export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get('part')
  const part: CsvPart = raw === 'hidden' || raw === 'suggestions' ? raw : 'missing'
  try {
    const report = await loadSkuMatch(getAdminClient())
    if (!report) return NextResponse.json({ error: 'No invoice lines yet: run Pull invoice history first.' }, { status: 409 })
    const day = new Date().toISOString().slice(0, 10)
    return new NextResponse(skuMatchCsv(report, part), {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sku-match-${part}-${day}.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/sku-match CSV]', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not build the report.' }, { status: 500 })
  }
}
