import * as XLSX from 'xlsx'
import type { getAdminClient } from '@/lib/supabase'
import { casesToPieces, nextPoRef, orderStatus, remainingPieces, type PoStatus } from '@/lib/purchase-orders'

type Db = ReturnType<typeof getAdminClient>

// Purchase orders, database side (docs/PURCHASE-ORDERS-PLAN.md phase 2):
// drafts from the reorder report, editing, Mark sent, close short, cancel,
// and the order sheet for the supplier. In the app only: nothing here talks
// to QuickBooks or Erply. Receiving fills received_pieces in phase 4.

export const STATUS_LABEL: Record<PoStatus, string> = {
  draft: 'Draft', sent: 'Sent', partly_received: 'Partly received', received: 'Received', cancelled: 'Cancelled',
}

export interface PoLine {
  id: string
  product_id: string
  sku: string
  name: string
  case_pieces: number | null
  /** Price per case (per piece without a case size), typed on the order. */
  unit_price_cents: number | null
  cases: number | null
  pieces: number
  received_pieces: number
  closed_short_at: string | null
  remaining: number
  image_url: string | null
  case_length_in: number | null
  case_width_in: number | null
  case_height_in: number | null
  case_weight_lb: number | null
}

export interface PoOrder {
  id: string
  ref: string
  supplier: string
  status: PoStatus
  sent_at: string | null
  expected_at: string | null
  notes: string
  created_by: string
  created_at: string
  updated_at: string
}

export interface PoSummary extends PoOrder {
  lineCount: number
  pieces: number
  received: number
  remaining: number
}

const ORDER_COLS = 'id, ref, supplier, status, sent_at, expected_at, notes, created_by, created_at, updated_at'
const LINE_COLS = 'id, po_id, product_id, sku, name, case_pieces, unit_price_cents, cases, pieces, received_pieces, closed_short_at'

type LineRow = Omit<PoLine, 'remaining' | 'image_url' | 'case_length_in' | 'case_width_in' | 'case_height_in' | 'case_weight_lb'> & { po_id: string }

const lineState = (l: { pieces: number; received_pieces: number; closed_short_at: string | null }) =>
  ({ pieces: l.pieces, receivedPieces: l.received_pieces, closedShort: !!l.closed_short_at })

export async function listOrders(db: Db): Promise<PoSummary[]> {
  const { data: orders, error } = await db.from('purchase_orders').select(ORDER_COLS).order('created_at', { ascending: false }).limit(500)
  if (error) throw new Error(error.message)
  const ids = (orders ?? []).map((o) => o.id)
  const lines: LineRow[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error: e } = await db.from('purchase_order_lines').select(LINE_COLS).in('po_id', ids.slice(i, i + 100))
    if (e) throw new Error(e.message)
    lines.push(...((data ?? []) as LineRow[]))
  }
  return ((orders ?? []) as PoOrder[]).map((o) => {
    const mine = lines.filter((l) => l.po_id === o.id)
    return {
      ...o,
      lineCount: mine.length,
      pieces: mine.reduce((n, l) => n + l.pieces, 0),
      received: mine.reduce((n, l) => n + l.received_pieces, 0),
      remaining: mine.reduce((n, l) => n + remainingPieces(lineState(l)), 0),
    }
  })
}

export async function loadOrder(db: Db, id: string): Promise<{ order: PoOrder; lines: PoLine[] } | null> {
  const { data: order, error } = await db.from('purchase_orders').select(ORDER_COLS).eq('id', id).maybeSingle()
  if (error) throw new Error(error.message)
  if (!order) return null
  const { data: rows, error: e } = await db.from('purchase_order_lines').select(LINE_COLS).eq('po_id', id).order('created_at').order('sku')
  if (e) throw new Error(e.message)
  const lines = (rows ?? []) as LineRow[]
  const info = new Map<string, Record<string, unknown>>()
  const pids = lines.map((l) => l.product_id)
  for (let i = 0; i < pids.length; i += 300) {
    const { data } = await db.from('products').select('id, image_url, case_length_in, case_width_in, case_height_in, case_weight_lb').in('id', pids.slice(i, i + 300))
    for (const p of data ?? []) info.set(p.id, p)
  }
  return {
    order: order as PoOrder,
    lines: lines.map((l) => {
      const p = info.get(l.product_id) ?? {}
      const num = (k: string) => (p[k] == null ? null : Number(p[k]))
      return {
        ...l, remaining: remainingPieces(lineState(l)), image_url: (p.image_url as string | null) ?? null,
        case_length_in: num('case_length_in'), case_width_in: num('case_width_in'), case_height_in: num('case_height_in'), case_weight_lb: num('case_weight_lb'),
      }
    }),
  }
}

/** Last price typed on an earlier order (cancelled ones too: still the latest quote), per product. */
async function lastPrices(db: Db, productIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (let i = 0; i < productIds.length; i += 200) {
    const { data } = await db.from('purchase_order_lines').select('product_id, unit_price_cents, created_at')
      .in('product_id', productIds.slice(i, i + 200)).not('unit_price_cents', 'is', null).order('created_at', { ascending: false })
    for (const r of data ?? []) if (!out.has(r.product_id)) out.set(r.product_id, r.unit_price_cents as number)
  }
  return out
}

async function lineRowsFor(db: Db, items: { productId: string; cases: number }[]): Promise<{ rows: Record<string, unknown>[]; missing: string[] }> {
  const ids = [...new Set(items.map((i) => i.productId))]
  const products = new Map<string, { id: string; sku: string; name: string; case_pieces: number | null }>()
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await db.from('products').select('id, sku, name, case_pieces').in('id', ids.slice(i, i + 300))
    if (error) throw new Error(error.message)
    for (const p of data ?? []) products.set(p.id, p)
  }
  const prices = await lastPrices(db, ids)
  const seen = new Set<string>()
  const rows: Record<string, unknown>[] = []
  const missing: string[] = []
  for (const it of items) {
    const p = products.get(it.productId)
    if (!p) { missing.push(it.productId); continue }
    if (seen.has(p.id)) continue
    seen.add(p.id)
    const cp = p.case_pieces && p.case_pieces > 0 ? p.case_pieces : null
    const n = Math.max(0, Math.floor(it.cases))
    // Every row carries every key (CLAUDE.md: bulk insert column lists).
    rows.push({ product_id: p.id, sku: p.sku, name: p.name, case_pieces: cp, unit_price_cents: prices.get(p.id) ?? null, cases: cp ? n : null, pieces: casesToPieces(n, cp) })
  }
  return { rows, missing }
}

/** New draft from products and cases (pieces when there's no case size). */
export async function createDraft(db: Db, items: { productId: string; cases: number }[], actor: string): Promise<{ id: string; ref: string } | { error: string }> {
  if (items.length === 0) return { error: 'Pick at least one product.' }
  if (items.length > 500) return { error: 'At most 500 products per order.' }
  const { rows, missing } = await lineRowsFor(db, items)
  if (rows.length === 0) return { error: `Products not found: ${missing.slice(0, 5).join(', ')}` }
  const year = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }).slice(0, 4))
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: refs } = await db.from('purchase_orders').select('ref').like('ref', `PO-${year}-%`)
    const ref = nextPoRef((refs ?? []).map((r) => r.ref), year)
    const { data: o, error } = await db.from('purchase_orders').insert({ ref, created_by: actor }).select('id, ref').single()
    if (error) {
      if (error.code === '23505') continue // two drafts at once took the same number
      throw new Error(error.message)
    }
    const { error: le } = await db.from('purchase_order_lines').insert(rows.map((r) => ({ ...r, po_id: o.id })))
    if (le) {
      await db.from('purchase_orders').delete().eq('id', o.id)
      throw new Error(le.message)
    }
    return { id: o.id, ref: o.ref }
  }
  return { error: 'Could not pick an order number. Try again.' }
}

export interface LineEdit { id: string; cases?: number | null; pieces?: number | null; unitPriceCents?: number | null }

export type PoAction =
  | { action: 'save'; supplier?: string; expectedAt?: string | null; notes?: string; lines?: LineEdit[]; remove?: string[] }
  | { action: 'add'; sku: string }
  | { action: 'send' }
  | { action: 'cancel' }
  | { action: 'delete' }
  | { action: 'close_short'; lineId: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** One change to an order; returns an error a person can act on, or ok. */
export async function updateOrder(db: Db, id: string, a: PoAction): Promise<{ ok: true; deleted?: boolean } | { error: string }> {
  const found = await loadOrder(db, id)
  if (!found) return { error: 'Order not found.' }
  const { order, lines } = found
  const now = new Date().toISOString()
  const draft = order.status === 'draft'
  const touch = () => db.from('purchase_orders').update({ updated_at: now }).eq('id', id)

  if (a.action === 'save') {
    if (order.status === 'cancelled') return { error: 'This order is cancelled.' }
    if (a.expectedAt != null && a.expectedAt !== '' && !DATE_RE.test(a.expectedAt)) return { error: 'Expected date must be YYYY-MM-DD.' }
    if (!draft && ((a.lines?.length ?? 0) > 0 || (a.remove?.length ?? 0) > 0)) return { error: 'Lines can only change while the order is a draft.' }
    const head: Record<string, unknown> = { updated_at: now }
    if (a.supplier !== undefined) head.supplier = String(a.supplier).trim().slice(0, 120)
    if (a.expectedAt !== undefined) head.expected_at = a.expectedAt || null
    if (a.notes !== undefined) head.notes = String(a.notes).slice(0, 2000)
    const { error } = await db.from('purchase_orders').update(head).eq('id', id)
    if (error) throw new Error(error.message)
    for (const e of a.lines ?? []) {
      const l = lines.find((x) => x.id === e.id)
      if (!l) continue
      const upd: Record<string, unknown> = {}
      if (l.case_pieces && e.cases != null) {
        const n = Math.max(0, Math.floor(Number(e.cases) || 0))
        upd.cases = n
        upd.pieces = casesToPieces(n, l.case_pieces)
      } else if (!l.case_pieces && e.pieces != null) {
        upd.pieces = Math.max(0, Math.floor(Number(e.pieces) || 0))
      }
      if (e.unitPriceCents !== undefined) upd.unit_price_cents = e.unitPriceCents == null ? null : Math.max(0, Math.round(Number(e.unitPriceCents) || 0))
      if (Object.keys(upd).length) {
        const { error: le } = await db.from('purchase_order_lines').update(upd).eq('id', l.id).eq('po_id', id)
        if (le) throw new Error(le.message)
      }
    }
    const remove = (a.remove ?? []).filter((r) => lines.some((l) => l.id === r))
    if (remove.length) {
      const { error: re } = await db.from('purchase_order_lines').delete().in('id', remove).eq('po_id', id)
      if (re) throw new Error(re.message)
    }
    return { ok: true }
  }

  if (a.action === 'add') {
    if (!draft) return { error: 'Products can only be added to a draft.' }
    const sku = a.sku.trim()
    if (!sku) return { error: 'Type a SKU.' }
    // Case-insensitive exact match: escape ilike's wildcards.
    const { data: p } = await db.from('products').select('id, sku').ilike('sku', sku.replace(/[%_\\]/g, (c) => '\\' + c)).limit(1).maybeSingle()
    if (!p) return { error: `No product with SKU ${sku}.` }
    if (lines.some((l) => l.product_id === p.id)) return { error: `${p.sku} is already on this order.` }
    const { rows } = await lineRowsFor(db, [{ productId: p.id, cases: 1 }])
    const { error } = await db.from('purchase_order_lines').insert(rows.map((r) => ({ ...r, po_id: id })))
    if (error) throw new Error(error.message)
    await touch()
    return { ok: true }
  }

  if (a.action === 'send') {
    if (!draft) return { error: 'Only a draft can be marked sent.' }
    if (!lines.some((l) => l.pieces > 0)) return { error: 'Add at least one product with a quantity first.' }
    // Lines left at 0 would sit on the order forever: drop them.
    const zero = lines.filter((l) => l.pieces <= 0).map((l) => l.id)
    if (zero.length) await db.from('purchase_order_lines').delete().in('id', zero).eq('po_id', id)
    const { data, error } = await db.from('purchase_orders').update({ status: 'sent', sent_at: now, updated_at: now }).eq('id', id).eq('status', 'draft').select('id')
    if (error) throw new Error(error.message)
    return data?.length ? { ok: true } : { error: 'Someone else changed this order. Reload.' }
  }

  if (a.action === 'cancel') {
    if (order.status === 'cancelled' || order.status === 'received') return { error: `This order is already ${STATUS_LABEL[order.status].toLowerCase()}.` }
    if (lines.some((l) => l.received_pieces > 0)) return { error: 'Part of this order arrived: close the rest short line by line instead.' }
    const { error } = await db.from('purchase_orders').update({ status: 'cancelled', cancelled_at: now, updated_at: now }).eq('id', id)
    if (error) throw new Error(error.message)
    return { ok: true }
  }

  if (a.action === 'delete') {
    if (!draft) return { error: 'Only a draft can be deleted; cancel a sent order instead.' }
    const { error } = await db.from('purchase_orders').delete().eq('id', id).eq('status', 'draft')
    if (error) throw new Error(error.message)
    return { ok: true, deleted: true }
  }

  if (a.action === 'close_short') {
    if (order.status !== 'sent' && order.status !== 'partly_received') return { error: 'Only lines of a sent order can be closed short.' }
    const l = lines.find((x) => x.id === a.lineId)
    if (!l) return { error: 'Line not found.' }
    if (l.closed_short_at) return { ok: true }
    const { error } = await db.from('purchase_order_lines').update({ closed_short_at: now }).eq('id', l.id).eq('po_id', id)
    if (error) throw new Error(error.message)
    const next = orderStatus(order.status, lines.map((x) => lineState(x.id === l.id ? { ...x, closed_short_at: now } : x)))
    await db.from('purchase_orders').update({ status: next, updated_at: now }).eq('id', id)
    return { ok: true }
  }

  return { error: 'Unknown action.' }
}

const dims = (l: PoLine) => (l.case_length_in && l.case_width_in && l.case_height_in ? `${l.case_length_in} x ${l.case_width_in} x ${l.case_height_in}` : '')

/** The sheet sent to the supplier. Pure. Photos are links (SheetJS can't embed pictures). */
export function orderSheetXlsx(order: PoOrder, lines: PoLine[]): Buffer {
  const head = [
    ['Purchase order', order.ref],
    ['Supplier', order.supplier],
    ['Date', (order.sent_at ?? order.created_at).slice(0, 10)],
    ['Wanted by', order.expected_at ?? ''],
    ...(order.notes ? [['Notes', order.notes]] : []),
    [],
  ]
  const cols = ['SKU', 'Name', 'Cases', 'Pieces', 'Pieces per case', 'Price per case (USD)', 'Carton L x W x H (in)', 'Carton weight (lb)', 'Photo']
  const body = lines.filter((l) => l.pieces > 0).map((l) => [
    l.sku, l.name, l.cases ?? '', l.pieces, l.case_pieces ?? '',
    l.unit_price_cents == null ? '' : l.unit_price_cents / 100,
    dims(l), l.case_weight_lb ?? '', l.image_url ? 'Photo' : '',
  ])
  const total = ['', 'Total', body.reduce((n, r) => n + (Number(r[2]) || 0), 0), body.reduce((n, r) => n + (Number(r[3]) || 0), 0)]
  const ws = XLSX.utils.aoa_to_sheet([...head, cols, ...body, [], total])
  const first = head.length + 1 // first data row (0-based)
  lines.filter((l) => l.pieces > 0).forEach((l, i) => {
    if (!l.image_url) return
    const cell = ws[XLSX.utils.encode_cell({ r: first + i, c: 8 })] as { l?: { Target: string } } | undefined
    if (cell) cell.l = { Target: l.image_url }
  })
  ws['!cols'] = [16, 48, 8, 9, 14, 18, 22, 18, 8].map((wch) => ({ wch }))
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, order.ref)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
