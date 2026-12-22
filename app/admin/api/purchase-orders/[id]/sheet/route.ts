import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware gates it behind the admin login.
//
// GET /admin/api/purchase-orders/<id>/sheet: the order as an .xlsx for the
// supplier (lib/purchase-orders-db.ts orderSheetXlsx). Read-only.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const { loadOrder, orderSheetXlsx } = await import('@/lib/purchase-orders-db')
    const found = await loadOrder(getAdminClient(), id)
    if (!found) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    const buf = orderSheetXlsx(found.order, found.lines)
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${found.order.ref}.xlsx"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/purchase-orders/sheet] error:', err)
    return NextResponse.json({ error: 'Export failed' }, { status: 500 })
  }
}
