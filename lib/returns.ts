// Return requests (RMA, migration 0091). Rules shared by the order page, the
// public /api/order-return route and /admin/returns. Recording only: nothing
// here touches QuickBooks (credit memos are issued there by hand).

export const RETURN_WINDOW_DAYS = 30
export const RETURN_PHOTO_BUCKET = 'return-photos'
export const RETURN_PHOTO_MAX = 4
export const RETURN_PHOTO_MAX_BYTES = 10 * 1024 * 1024
export const RETURN_DETAILS_MAX = 2000
export const RETURN_PHOTO_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

export const RETURN_REASONS = {
  damaged: 'Damaged in shipping',
  defective: 'Defective',
  wrong_item: 'Wrong item sent',
  short: 'Missing / short shipped',
  not_as_described: 'Not as described',
  other: 'Other',
} as const
export type ReturnReason = keyof typeof RETURN_REASONS

export const RETURN_STATUSES = ['requested', 'approved', 'declined'] as const
export type ReturnStatus = (typeof RETURN_STATUSES)[number]
export const RETURN_STATUS_LABEL: Record<ReturnStatus, string> = {
  requested: 'Waiting for review',
  approved: 'Approved',
  declined: 'Declined',
}

export interface ReturnRequestItem {
  order_item_id: string | null
  sku: string
  name: string
  unit_price_cents: number
  qty: number
}

export interface ReturnRequest {
  id: string
  rma_number: string
  order_id: string
  status: ReturnStatus
  reason: ReturnReason
  details: string | null
  photo_paths: string[]
  requested_by: string | null
  created_at: string
  decided_at: string | null
  decided_by: string | null
  decision_note: string | null
  credit_issued_at: string | null
  credit_issued_by: string | null
  items: ReturnRequestItem[]
}

const DAY = 24 * 60 * 60 * 1000

/**
 * Whether the order can take a new return request. Only converted orders
 * (keyed into QuickBooks), for RETURN_WINDOW_DAYS after they were converted.
 * status_changed_at is when it became converted (statuses move forward);
 * created_at is the fallback for rows from before that column was filled.
 */
export function returnWindow(
  order: { status: string; status_changed_at: string | null; created_at: string },
  now = Date.now(),
): { open: true; closesAt: string } | { open: false; why: 'not_converted' | 'expired'; closedAt?: string } {
  if (order.status !== 'converted') return { open: false, why: 'not_converted' }
  const from = Date.parse(order.status_changed_at ?? order.created_at)
  const closes = from + RETURN_WINDOW_DAYS * DAY
  const closesAt = new Date(closes).toISOString()
  return now <= closes ? { open: true, closesAt } : { open: false, why: 'expired', closedAt: closesAt }
}

/**
 * Units of each order line still free to request: ordered qty minus what open
 * or approved requests already claim. Declined requests give units back.
 */
export function remainingQty(
  orderItems: { id: string; qty: number }[],
  existing: { status: string; items: { order_item_id: string | null; qty: number }[] }[],
): Map<string, number> {
  const left = new Map(orderItems.map((i) => [i.id, i.qty]))
  for (const r of existing) {
    if (r.status === 'declined') continue
    for (const it of r.items) {
      if (it.order_item_id && left.has(it.order_item_id)) left.set(it.order_item_id, Math.max(0, left.get(it.order_item_id)! - it.qty))
    }
  }
  return left
}

/** '<order id>/<uuid>.<ext>': the only shape a return photo may have. */
export function isReturnPhotoPath(orderId: string, path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith(`${orderId}/`)) return false
  return /^[0-9a-f-]{36}\.(jpe?g|png|webp)$/.test(path.slice(orderId.length + 1))
}

export type ValidReturn = {
  reason: ReturnReason
  details: string | null
  photoPaths: string[]
  lines: ReturnRequestItem[]
}

/**
 * Checks a submitted request against the order. `orderItems` are the order's
 * own lines (never trust names/prices from the client); `remaining` comes
 * from remainingQty().
 */
export function validateReturnRequest(
  body: { reason?: unknown; details?: unknown; lines?: unknown; photos?: unknown },
  ctx: {
    orderId: string
    orderItems: { id: string; sku: string; name: string; unit_price_cents: number; qty: number; line_total_cents?: number }[]
    remaining: Map<string, number>
  },
): { ok: true; value: ValidReturn } | { ok: false; error: string } {
  const reason = body.reason
  if (typeof reason !== 'string' || !(reason in RETURN_REASONS)) return { ok: false, error: 'Choose a reason for the return.' }

  const details = typeof body.details === 'string' ? body.details.trim() : ''
  if (details.length > RETURN_DETAILS_MAX) return { ok: false, error: `Keep the details under ${RETURN_DETAILS_MAX} characters.` }
  if (reason === 'other' && !details) return { ok: false, error: 'Tell us what is wrong in the details box.' }

  if (!Array.isArray(body.lines) || body.lines.length === 0) return { ok: false, error: 'Choose at least one item to return.' }
  const seen = new Set<string>()
  const lines: ReturnRequestItem[] = []
  for (const raw of body.lines as unknown[]) {
    const id = (raw as { order_item_id?: unknown })?.order_item_id
    const qty = (raw as { qty?: unknown })?.qty
    const item = typeof id === 'string' ? ctx.orderItems.find((i) => i.id === id) : undefined
    if (!item || seen.has(item.id)) return { ok: false, error: 'One of the items is not on this order.' }
    seen.add(item.id)
    if (typeof qty !== 'number' || !Number.isInteger(qty) || qty < 1) return { ok: false, error: `Enter a whole number to return for ${item.sku}.` }
    const left = ctx.remaining.get(item.id) ?? 0
    if (qty > left) {
      return { ok: false, error: left === 0 ? `${item.sku} already has a return request for every unit.` : `You can return at most ${left} of ${item.sku}.` }
    }
    // Valued at what was paid per piece (line total / qty, lib/order-line-price.ts):
    // order_items.unit_price_cents is the catalog price, and tier, case or
    // $300 pricing only lowered the line total.
    const paid = item.line_total_cents != null && item.qty > 0 ? Math.round(item.line_total_cents / item.qty) : item.unit_price_cents
    lines.push({ order_item_id: item.id, sku: item.sku, name: item.name, unit_price_cents: paid, qty })
  }

  const photos = body.photos === undefined ? [] : body.photos
  if (!Array.isArray(photos)) return { ok: false, error: 'Invalid photos.' }
  if (photos.length > RETURN_PHOTO_MAX) return { ok: false, error: `Attach at most ${RETURN_PHOTO_MAX} photos.` }
  if (!photos.every((p) => isReturnPhotoPath(ctx.orderId, p))) return { ok: false, error: 'Invalid photo upload.' }
  const photoPaths = [...new Set(photos as string[])]

  return { ok: true, value: { reason: reason as ReturnReason, details: details || null, photoPaths, lines } }
}

export function returnTotalCents(items: { unit_price_cents: number; qty: number }[]): number {
  return items.reduce((sum, i) => sum + i.unit_price_cents * i.qty, 0)
}
