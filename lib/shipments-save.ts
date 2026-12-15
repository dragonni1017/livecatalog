// Saves an order's packages (migration 0116): the one path for the office's
// shipment form (app/admin/api/orders/shipments) and a label bought through
// Shippo (app/admin/api/orders/[id]/shipping/label). Converted orders only.
// shipped_at is set the first time there is a package and cleared when all
// are removed. New packages email the buyer (unless notify is false) and fire
// order.shipped. Nothing here touches stock, QuickBooks or the status.

import type { getAdminClient } from './supabase'
import { logAudit } from './audit'
import { notifyShipped } from './order-emails'
import { newShipments, type Shipment } from './shipments'
import { emitOrderEventLater } from './webhooks'

type Db = ReturnType<typeof getAdminClient>

export type SaveShipmentsResult =
  | { ok: true; shipments: Shipment[]; shippedAt: string | null; added: number; emailed: boolean }
  | { ok: false; status: number; error: string }

/** The order's current packages and status, for a caller that appends one. */
export async function readShipments(db: Db, id: string): Promise<{ status: string; shipments: Shipment[] } | { error: string; httpStatus: number }> {
  const { data, error } = await db.from('order_requests').select('status, shipments').eq('id', id).maybeSingle()
  if (error) return { error: 'Shipment tracking isn’t set up yet (migration 0116).', httpStatus: 409 }
  if (!data) return { error: 'Order not found', httpStatus: 404 }
  return { status: data.status, shipments: (Array.isArray(data.shipments) ? data.shipments : []) as Shipment[] }
}

export async function saveShipments(db: Db, id: string, next: Shipment[], notify: boolean, auditNote = ''): Promise<SaveShipmentsResult> {
  const { data: current, error: readError } = await db
    .from('order_requests')
    .select('status, shipments, shipped_at')
    .eq('id', id)
    .maybeSingle()
  if (readError) {
    // Before migration 0116 the columns don't exist.
    return { ok: false, status: 409, error: 'Shipment tracking isn’t set up yet (migration 0116).' }
  }
  if (!current) return { ok: false, status: 404, error: 'Order not found' }
  if (current.status !== 'converted') {
    return { ok: false, status: 409, error: 'Mark the order Converted before adding shipments.' }
  }

  const prev = (Array.isArray(current.shipments) ? current.shipments : []) as Shipment[]
  const added = newShipments(prev, next)
  const now = new Date().toISOString()
  const shippedAt = next.length ? (current.shipped_at ?? now) : null
  const { error } = await db
    .from('order_requests')
    .update({ shipments: next, shipped_at: shippedAt, updated_at: now })
    .eq('id', id)
  if (error) {
    console.error('[shipments-save] update failed:', error.message)
    return { ok: false, status: 500, error: 'Could not save' }
  }

  await logAudit({
    action: 'order_shipments',
    entity_type: 'order',
    entity_id: id,
    old_value: JSON.stringify(prev),
    new_value: JSON.stringify(next) + (added.length && !notify ? ' (no customer email)' : '') + auditNote,
  })

  let emailed = false
  if (added.length) {
    if (notify) {
      await notifyShipped({ orderId: id, packages: added, first: prev.length === 0, db })
      emailed = true
    }
    emitOrderEventLater(db, 'order.shipped', id, { shipments: next })
  }
  return { ok: true, shipments: next, shippedAt, added: added.length, emailed }
}
