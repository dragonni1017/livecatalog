import type { getAdminClient } from '@/lib/supabase'

type Db = ReturnType<typeof getAdminClient>

// A Converted order takes its lines off Erply stock (docs/STOCK-COUNT-PLAN.md
// phase 4, owner 2026-12-17). Erply is the master for stock and the nightly
// sync copies it over the catalog, so the catalog-only decrement on Converted
// (adjust_stock, migration 0037) used to be undone every night: counted
// stock would drift up with every wholesale shipment.
//
// Runs once per order, inside the same guard as the catalog decrement
// (order_requests.stock_decremented_at, set atomically with the status
// change). Best-effort: an Erply problem never fails the status change; it is
// recorded in audit_log ('order_erply_stock_failed') to check by hand, and
// not retried (a retry after an ambiguous error could take the stock twice).
// Quantities are pieces (order_items.qty is always pieces). Reason: the Erply
// write-off reason named "Wholesale shipment" once the owner adds it, else 4.
// Off with ORDER_ERPLY_WRITEOFF=off.

export interface OrderErplyDeps {
  stockByCodes: (codes: string[]) => Promise<Map<string, { productId: number; stockQty: number }>>
  writeOff: (items: { productId: number; removeQty: number }[], reasonId: number) => Promise<unknown>
  reasonId: () => Promise<number>
}

async function realDeps(): Promise<OrderErplyDeps> {
  const e = await import('@/lib/erply')
  return {
    stockByCodes: (c) => e.getErplyStockByCodes(c),
    writeOff: (i, r) => e.saveInventoryWriteOff(i, r),
    reasonId: () => e.writeOffReasonId(e.ORDER_SHIPMENT_REASON_NAME, e.ORDER_SHIPMENT_FALLBACK_REASON_ID),
  }
}

export interface OrderErplyResult { status: 'written' | 'nothing' | 'off' | 'failed'; written: { sku: string; qty: number }[]; notInErply: string[]; error?: string }

/** Pieces per Erply product for an order's lines (same SKU twice = one line). Pure. */
export function orderWriteOffLines(items: { sku: string; qty: number }[], erply: Map<string, { productId: number }>): { lines: { sku: string; productId: number; qty: number }[]; notInErply: string[] } {
  const bySku = new Map<string, { sku: string; productId: number; qty: number }>()
  const notInErply: string[] = []
  for (const it of items) {
    if (!(it.qty > 0)) continue
    const k = it.sku.trim().toUpperCase()
    const e = erply.get(k)
    if (!e) { if (!notInErply.includes(it.sku)) notInErply.push(it.sku); continue }
    const cur = bySku.get(k)
    if (cur) cur.qty += it.qty
    else bySku.set(k, { sku: it.sku, productId: e.productId, qty: it.qty })
  }
  return { lines: [...bySku.values()], notInErply }
}

export async function writeOffOrderInErply(db: Db, orderId: string, reference: string, actor: string, deps?: OrderErplyDeps): Promise<OrderErplyResult> {
  if (process.env.ORDER_ERPLY_WRITEOFF === 'off') return { status: 'off', written: [], notInErply: [] }
  const { data: items } = await db.from('order_items').select('sku, qty').eq('order_id', orderId)
  const its = ((items ?? []) as { sku: string; qty: number }[]).filter((i) => i.sku)
  if (!its.length) return { status: 'nothing', written: [], notInErply: [] }
  try {
    const d = deps ?? (await realDeps())
    const erply = await d.stockByCodes(its.map((i) => i.sku))
    const { lines, notInErply } = orderWriteOffLines(its, erply)
    if (!lines.length) {
      await db.from('audit_log').insert({ action: 'order_erply_stock_skipped', entity_type: 'order', entity_id: orderId, entity_label: reference, new_value: `No line is in Erply: ${notInErply.join(', ')}`, performed_by: actor })
      return { status: 'nothing', written: [], notInErply }
    }
    const reasonId = await d.reasonId()
    const summary = lines.map((l) => `${l.sku} -${l.qty} (Erply had ${erply.get(l.sku.trim().toUpperCase())?.stockQty ?? '?'})`).join(', ')
    // Audit first: if Erply then fails, the row says what was attempted.
    await db.from('audit_log').insert({
      action: 'order_erply_stock_written', entity_type: 'order', entity_id: orderId, entity_label: reference,
      new_value: `Erply write-off (reason ${reasonId}): ${summary}${notInErply.length ? `; not in Erply: ${notInErply.join(', ')}` : ''}`.slice(0, 2000),
      performed_by: actor,
    })
    await d.writeOff(lines.map((l) => ({ productId: l.productId, removeQty: l.qty })), reasonId)
    return { status: 'written', written: lines.map((l) => ({ sku: l.sku, qty: l.qty })), notInErply }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`[order-erply-stock] ${reference}: Erply write-off failed:`, msg)
    await db.from('audit_log').insert({
      action: 'order_erply_stock_failed', entity_type: 'order', entity_id: orderId, entity_label: reference,
      new_value: `Erply write-off failed (not retried; check Erply stock for this order's items): ${msg}`.slice(0, 2000),
      performed_by: actor,
    })
    return { status: 'failed', written: [], notInErply: [], error: msg }
  }
}
