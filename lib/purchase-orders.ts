// Purchase orders (docs/PURCHASE-ORDERS-PLAN.md phase 1): the pure rules the
// pages, the reorder report and receiving share, so they can't disagree.
// Tables: purchase_orders / purchase_order_lines / purchase_order_receipts
// (0124). In the app only: nothing here talks to QuickBooks or Erply.

export type PoStatus = 'draft' | 'sent' | 'partly_received' | 'received' | 'cancelled'

/** Orders whose open lines count as stock on the way. Drafts don't. */
export const OPEN_STATUSES: readonly PoStatus[] = ['sent', 'partly_received']

export interface PoLineState {
  pieces: number
  receivedPieces: number
  closedShort: boolean
}

/** Pieces still to come on a line: none once closed short or fully received. */
export function remainingPieces(l: PoLineState): number {
  return l.closedShort ? 0 : Math.max(0, l.pieces - l.receivedPieces)
}

/** Whole cases to pieces; without a known case size the number is pieces already. */
export function casesToPieces(cases: number, casePieces: number | null): number {
  const n = Math.max(0, Math.floor(cases))
  return casePieces && casePieces > 0 ? n * casePieces : n
}

/**
 * Status after a change to its lines. Draft and cancelled are set by a person
 * and stay; a sent order is received once nothing is left to come, partly
 * received once anything arrived. Every line closed short with nothing ever
 * received is a cancelled order, not a received one.
 */
export function orderStatus(current: PoStatus, lines: PoLineState[]): PoStatus {
  if (current === 'draft' || current === 'cancelled') return current
  if (lines.length > 0 && lines.every((l) => remainingPieces(l) === 0)) return lines.some((l) => l.receivedPieces > 0) ? 'received' : 'cancelled'
  return lines.some((l) => l.receivedPieces > 0) ? 'partly_received' : 'sent'
}

export interface OpenLine extends PoLineState {
  lineId: string
  sku: string
  status: PoStatus
  /** The order's sent date: oldest is filled first. */
  sentAt: string | null
  expectedAt: string | null
}

export interface OnOrder {
  pieces: number
  /** Earliest expected date among the open lines, when any has one. */
  expectedAt: string | null
}

/** Pieces on the way per SKU (upper-cased), from sent / partly received orders. */
export function onOrderBySku(lines: OpenLine[]): Map<string, OnOrder> {
  const out = new Map<string, OnOrder>()
  for (const l of lines) {
    if (!OPEN_STATUSES.includes(l.status)) continue
    const left = remainingPieces(l)
    if (left <= 0) continue
    const k = l.sku.trim().toUpperCase()
    const cur = out.get(k) ?? { pieces: 0, expectedAt: null }
    cur.pieces += left
    if (l.expectedAt && (!cur.expectedAt || l.expectedAt < cur.expectedAt)) cur.expectedAt = l.expectedAt
    out.set(k, cur)
  }
  return out
}

export interface ReceivedLine {
  shipmentLineId: string
  sku: string
  pieces: number
}

export interface Allocation {
  lineId: string
  shipmentLineId: string
  pieces: number
}

/**
 * Credits a shipment's received pieces to open order lines with the same SKU,
 * oldest sent order first, never past what a line still expects. Pieces left
 * over are stock nobody ordered through the app (fine: no allocation).
 * `alreadyMatched` = shipment line ids with receipts: matching the same
 * shipment again allocates nothing new. `receivedAt` = when the container
 * arrived: an order sent after that can't have been filled by it.
 */
export function allocateReceipt(received: ReceivedLine[], open: OpenLine[], alreadyMatched: ReadonlySet<string> = new Set(), receivedAt: string | null = null): Allocation[] {
  const queue = new Map<string, { line: OpenLine; left: number }[]>()
  const sorted = open
    .filter((l) => OPEN_STATUSES.includes(l.status) && remainingPieces(l) > 0 && !(receivedAt && l.sentAt && Date.parse(l.sentAt) > Date.parse(receivedAt)))
    .sort((a, b) => (a.sentAt ?? '').localeCompare(b.sentAt ?? '') || a.lineId.localeCompare(b.lineId))
  for (const l of sorted) {
    const k = l.sku.trim().toUpperCase()
    queue.set(k, [...(queue.get(k) ?? []), { line: l, left: remainingPieces(l) }])
  }
  const out: Allocation[] = []
  for (const r of received) {
    if (alreadyMatched.has(r.shipmentLineId)) continue
    let pieces = Math.max(0, Math.floor(r.pieces))
    for (const q of queue.get(r.sku.trim().toUpperCase()) ?? []) {
      if (pieces <= 0) break
      const take = Math.min(pieces, q.left)
      if (take <= 0) continue
      out.push({ lineId: q.line.lineId, shipmentLineId: r.shipmentLineId, pieces: take })
      q.left -= take
      pieces -= take
    }
  }
  return out
}

const DAY_MS = 86_400_000

/** Whole days from sending an order to a receipt (null when either is missing). */
export function leadTimeDays(sentAt: string | null, receivedAt: string | null): number | null {
  if (!sentAt || !receivedAt) return null
  const d = Math.round((Date.parse(receivedAt) - Date.parse(sentAt)) / DAY_MS)
  return Number.isFinite(d) && d >= 0 ? d : null
}

/** Median of measured lead times, null with none. */
export function medianDays(days: number[]): number | null {
  if (days.length === 0) return null
  const s = [...days].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

/** Next readable order number for the year: PO-2026-001, -002, ... */
export function nextPoRef(existing: string[], year: number): string {
  const re = new RegExp(`^PO-${year}-(\\d+)$`)
  let max = 0
  for (const r of existing) {
    const m = re.exec(r)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `PO-${year}-${String(max + 1).padStart(3, '0')}`
}
