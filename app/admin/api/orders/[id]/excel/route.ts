import { NextResponse } from 'next/server'
import * as XLSX from 'xlsx'
import { getAdminClient } from '@/lib/supabase'
import type { OrderItemRecord, OrderRequest } from '@/lib/types'
import { orderTaxLine, TAX_ESTIMATE_NOTE } from '@/lib/sales-tax'
import { formatQty } from '@/lib/order-units'
import { loadCasePrices, paidPrice } from '@/lib/order-line-price'

export const dynamic = 'force-dynamic'

// Lives under /admin, so middleware gates it behind the admin cookie.

function dollars(cents: number): number {
  return Number((cents / 100).toFixed(2))
}

// GET /admin/api/orders/<id>/excel — one sales order as an .xlsx file:
// a header block (order + customer details) followed by the line-item table.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const db = getAdminClient()

    const { data: order } = await db
      .from('order_requests')
      .select('*')
      .eq('id', id)
      .single<OrderRequest>()
    if (!order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    const { data: itemData } = await db
      .from('order_items')
      .select('*')
      .eq('order_id', id)
      .order('sku')
    const items = (itemData ?? []) as OrderItemRecord[]
    const taxLine = orderTaxLine(order)
    // The price actually paid per piece (lib/order-line-price.ts), not the
    // catalog price stored with the line. A case-break line is two rows, the
    // full cases at the case price and the extras, as QuickBooks gets it.
    const casePrices = await loadCasePrices(db, items.map((it) => it.sku))
    const itemRows = items.flatMap((it) => {
      const paid = paidPrice(it, casePrices.get(it.sku))
      const orderedAs = formatQty(it.qty, it.order_unit, it.unit_size)
      if (paid.parts.length === 1) return [[it.sku, it.name, dollars(paid.unitCents), it.qty, dollars(it.line_total_cents), orderedAs]]
      return paid.parts.map((p, i) => [
        it.sku,
        `${it.name} (${p.isCase ? 'case price' : 'extras'})`,
        dollars(p.rateCents),
        p.qty,
        dollars(p.qty * p.rateCents),
        i === 0 ? orderedAs : '',
      ])
    })

    // Build the sheet as an array of rows (arrays). Header block, then a blank
    // row, then the line-item table with a subtotal.
    const rows: (string | number)[][] = [
      ['L & Y USA — Sales Order'],
      ['Reference', order.reference_code],
      ['Date', order.created_at ? new Date(order.created_at).toLocaleString('en-US') : ''],
      ['Status', order.status],
      ['Entered in QuickBooks', order.entered_in_qb ? 'yes' : 'no'],
      [],
      ['Customer', order.customer_name],
      ['Company', order.customer_company ?? ''],
      ['Email', order.customer_email],
      ['Phone', order.customer_phone ?? ''],
      ['Placed by (rep)', order.placed_by_rep ?? ''],
      ['PO #', order.po_number ?? ''],
      ['Notes', order.notes ?? ''],
      [],
      // Qty stays pieces (what QuickBooks gets); "Ordered as" shows packs/cases.
      ['SKU', 'Item', 'Unit Price', 'Qty', 'Line Total', 'Ordered as'],
      ...itemRows,
      [],
      ['', '', '', 'Subtotal', dollars(order.subtotal_cents)],
      ...(taxLine
        ? [
            ['', '', '', taxLine.label, dollars(taxLine.cents)],
            ['', '', '', 'Estimated total', dollars(order.subtotal_cents + taxLine.cents)],
            ['', '', '', TAX_ESTIMATE_NOTE],
          ]
        : []),
    ]

    const ws = XLSX.utils.aoa_to_sheet(rows)
    ws['!cols'] = [{ wch: 16 }, { wch: 48 }, { wch: 12 }, { wch: 8 }, { wch: 12 }]

    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Sales Order')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${order.reference_code}.xlsx"`,
      },
    })
  } catch (err) {
    console.error('[admin/orders/excel] error:', err)
    return NextResponse.json({ error: 'Excel export failed' }, { status: 500 })
  }
}
