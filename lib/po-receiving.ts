import type { getAdminClient } from '@/lib/supabase'
import { allocateReceipt, leadTimeDays, medianDays, OPEN_STATUSES, orderStatus, type OpenLine, type PoStatus } from '@/lib/purchase-orders'

type Db = ReturnType<typeof getAdminClient>

// Receiving -> purchase orders (docs/PURCHASE-ORDERS-PLAN.md phase 4).
// An applied container's received pieces are credited to open order lines
// with the same SKU, oldest sent order first (allocateReceipt). Writes only
// the purchase-order tables: never Erply, never the shipment. Runs after the
// apply route's Erply write, best-effort; "Match received containers" on
// /admin/purchase-orders re-runs it, and a receipt is unique per (order line,
// shipment line) so running it twice adds nothing.

export interface MatchResult {
  shipments: number
  receipts: number
  pieces: number
  /** Order refs that received something. */
  orders: string[]
}

interface OrderRow { id: string; ref: string; status: PoStatus; sent_at: string | null; expected_at: string | null }

async function openLines(db: Db): Promise<{ lines: OpenLine[]; orders: Map<string, OrderRow>; lineOrder: Map<string, string> }> {
  const { data: orders, error } = await db.from('purchase_orders').select('id, ref, status, sent_at, expected_at').in('status', [...OPEN_STATUSES])
  if (error) throw new Error(error.message)
  const byId = new Map(((orders ?? []) as OrderRow[]).map((o) => [o.id, o]))
  const lines: OpenLine[] = []
  const lineOrder = new Map<string, string>()
  const ids = [...byId.keys()]
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error: e } = await db.from('purchase_order_lines').select('id, po_id, sku, pieces, received_pieces, closed_short_at').in('po_id', ids.slice(i, i + 100))
    if (e) throw new Error(e.message)
    for (const l of data ?? []) {
      const o = byId.get(l.po_id)!
      lineOrder.set(l.id, l.po_id)
      lines.push({ lineId: l.id, sku: l.sku, status: o.status, sentAt: o.sent_at, expectedAt: o.expected_at, pieces: l.pieces, receivedPieces: l.received_pieces, closedShort: !!l.closed_short_at })
    }
  }
  return { lines, orders: byId, lineOrder }
}

/** Credits applied shipments to open orders. Idempotent. */
export async function matchShipments(db: Db, shipmentIds: string[]): Promise<MatchResult> {
  const out: MatchResult = { shipments: 0, receipts: 0, pieces: 0, orders: [] }
  if (shipmentIds.length === 0) return out
  const { lines, orders, lineOrder } = await openLines(db)
  if (lines.length === 0) return out
  const touchedOrders = new Set<string>()
  const touchedLines = new Set<string>()
  // Oldest container first, so lines fill in arrival order.
  const ships: { id: string; applied_at: string | null }[] = []
  for (let i = 0; i < shipmentIds.length; i += 100) {
    const { data, error } = await db.from('shipments').select('id, applied_at').in('id', shipmentIds.slice(i, i + 100)).eq('status', 'applied')
    if (error) throw new Error(error.message)
    ships.push(...(data ?? []))
  }
  ships.sort((a, b) => (a.applied_at ?? '').localeCompare(b.applied_at ?? ''))
  for (const s of ships) {
    const { data: sl, error: le } = await db.from('shipment_lines').select('id, sku, qty_received').eq('shipment_id', s.id).not('applied_at', 'is', null).gt('qty_received', 0)
    if (le) throw new Error(le.message)
    // Must succeed: without it, pieces already credited could be credited
    // again to a different (newer) order line.
    const { data: done, error: de } = await db.from('purchase_order_receipts').select('shipment_line_id').eq('shipment_id', s.id)
    if (de) throw new Error(de.message)
    const allocations = allocateReceipt(
      (sl ?? []).map((l) => ({ shipmentLineId: l.id, sku: l.sku, pieces: l.qty_received })),
      lines,
      new Set((done ?? []).map((d) => d.shipment_line_id)),
      s.applied_at,
    )
    out.shipments++
    if (allocations.length === 0) continue
    // Every row carries every key (CLAUDE.md: bulk insert column lists).
    const rows = allocations.map((a) => ({ po_line_id: a.lineId, shipment_id: s.id, shipment_line_id: a.shipmentLineId, pieces: a.pieces, received_at: s.applied_at ?? new Date().toISOString() }))
    const { data: inserted, error: ie } = await db.from('purchase_order_receipts').upsert(rows, { onConflict: 'po_line_id,shipment_line_id', ignoreDuplicates: true }).select('po_line_id, pieces')
    if (ie) throw new Error(ie.message)
    for (const r of inserted ?? []) {
      out.receipts++
      out.pieces += r.pieces
      touchedLines.add(r.po_line_id)
      // Keep the in-memory lines current for the next container.
      const l = lines.find((x) => x.lineId === r.po_line_id)
      if (l) l.receivedPieces += r.pieces
    }
  }
  // received_pieces = the sum of the line's receipts (recomputed, not added).
  for (const lineId of touchedLines) {
    const { data: rs } = await db.from('purchase_order_receipts').select('pieces').eq('po_line_id', lineId)
    const sum = (rs ?? []).reduce((n, r) => n + r.pieces, 0)
    const { error: ue } = await db.from('purchase_order_lines').update({ received_pieces: sum }).eq('id', lineId)
    if (ue) throw new Error(ue.message)
    touchedOrders.add(lineOrder.get(lineId)!)
  }
  const now = new Date().toISOString()
  for (const poId of touchedOrders) {
    const o = orders.get(poId)!
    const { data: ls } = await db.from('purchase_order_lines').select('pieces, received_pieces, closed_short_at').eq('po_id', poId)
    const next = orderStatus(o.status, (ls ?? []).map((l) => ({ pieces: l.pieces, receivedPieces: l.received_pieces, closedShort: !!l.closed_short_at })))
    await db.from('purchase_orders').update({ status: next, updated_at: now }).eq('id', poId).in('status', [...OPEN_STATUSES])
    out.orders.push(o.ref)
  }
  return out
}

/**
 * "Match received containers": every container applied since the oldest
 * open order was sent. Catches anything the apply route's best-effort step
 * missed.
 */
export async function matchRecentShipments(db: Db): Promise<MatchResult> {
  const { data: oldest } = await db.from('purchase_orders').select('sent_at').in('status', [...OPEN_STATUSES]).not('sent_at', 'is', null).order('sent_at').limit(1).maybeSingle()
  if (!oldest?.sent_at) return { shipments: 0, receipts: 0, pieces: 0, orders: [] }
  const { data: ships, error } = await db.from('shipments').select('id').eq('status', 'applied').gte('applied_at', oldest.sent_at).limit(200)
  if (error) throw new Error(error.message)
  return matchShipments(db, (ships ?? []).map((s) => s.id))
}

export interface ReceiptView {
  shipment_id: string
  container: string
  pieces: number
  received_at: string
}

/** Receipts per order line, with the container's name, for the order page. */
export async function receiptsFor(db: Db, lineIds: string[]): Promise<Map<string, ReceiptView[]>> {
  const out = new Map<string, ReceiptView[]>()
  if (lineIds.length === 0) return out
  const { data, error } = await db.from('purchase_order_receipts').select('po_line_id, shipment_id, pieces, received_at').in('po_line_id', lineIds).order('received_at')
  if (error) return out
  const shipIds = [...new Set((data ?? []).map((r) => r.shipment_id))]
  const names = new Map<string, string>()
  if (shipIds.length) {
    const { data: ships } = await db.from('shipments').select('id, container_ref, file_name').in('id', shipIds)
    for (const s of ships ?? []) names.set(s.id, s.container_ref || s.file_name)
  }
  for (const r of data ?? []) {
    out.set(r.po_line_id, [...(out.get(r.po_line_id) ?? []), { shipment_id: r.shipment_id, container: names.get(r.shipment_id) ?? 'container', pieces: r.pieces, received_at: r.received_at }])
  }
  return out
}

/** Measured lead time: sent -> first receipt, per order line. */
export async function measuredLeadTime(db: Db): Promise<{ medianDays: number | null; lines: number }> {
  const { data: rs, error } = await db.from('purchase_order_receipts').select('po_line_id, received_at').order('received_at').limit(5000)
  if (error || !rs?.length) return { medianDays: null, lines: 0 }
  const first = new Map<string, string>()
  for (const r of rs) if (!first.has(r.po_line_id)) first.set(r.po_line_id, r.received_at)
  const lineIds = [...first.keys()]
  const sent = new Map<string, string | null>()
  for (let i = 0; i < lineIds.length; i += 200) {
    const { data: ls } = await db.from('purchase_order_lines').select('id, po_id').in('id', lineIds.slice(i, i + 200))
    const poIds = [...new Set((ls ?? []).map((l) => l.po_id))]
    const { data: os } = poIds.length ? await db.from('purchase_orders').select('id, sent_at').in('id', poIds) : { data: [] }
    const poSent = new Map((os ?? []).map((o) => [o.id, o.sent_at as string | null]))
    for (const l of ls ?? []) sent.set(l.id, poSent.get(l.po_id) ?? null)
  }
  const days = lineIds.map((id) => leadTimeDays(sent.get(id) ?? null, first.get(id)!)).filter((d): d is number => d != null)
  return { medianDays: medianDays(days), lines: days.length }
}
