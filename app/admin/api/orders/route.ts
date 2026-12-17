import { NextRequest, NextResponse } from 'next/server'
import type { OrderStatus } from '@/lib/types'
import { logAudit } from '@/lib/audit'
import { getActorEmail } from '@/lib/auth-server'
import { notifyOrderStatusChange } from '@/lib/order-emails'
import { HELD_MESSAGE, loadHold } from '@/lib/manager-approval'
import { emitOrderEventLater } from '@/lib/webhooks'

// This route lives under /admin, so middleware.ts already gates it behind the
// admin auth cookie — no extra auth check needed here.

const VALID: OrderStatus[] = ['new', 'contacted', 'converted', 'lost']

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

// PATCH /admin/api/orders — change an order's status and/or its
// "entered in QuickBooks" flag. Accepts { id, status? } and/or { id, enteredInQb? }.
// { notify: false } with a status skips ONLY the customer email (closing old
// quotes handled outside the site); QuickBooks queueing and stock are unchanged.
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json()
    const id: string = body.id
    const hasStatus = body.status !== undefined
    const hasEntered = body.enteredInQb !== undefined
    if (body.notify !== undefined && typeof body.notify !== 'boolean') {
      return NextResponse.json({ error: 'notify must be true or false' }, { status: 400 })
    }
    const notify = body.notify !== false

    if (!id || (!hasStatus && !hasEntered)) {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 })
    }
    if (hasStatus && !VALID.includes(body.status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()
    const now = new Date().toISOString()

    // Rep custom prices waiting for a manager (migration 0112): no Converted
    // (which queues QuickBooks) and no "entered in QuickBooks" until approved.
    // Checked before anything is written. Its own query (lib/manager-approval
    // loadHold), so before 0112 it reads "not held" and nothing changes.
    if ((hasStatus && body.status === 'converted') || (hasEntered && Boolean(body.enteredInQb))) {
      const hold = await loadHold(db, id)
      if (hold.held) return NextResponse.json({ error: HELD_MESSAGE }, { status: 409 })
    }

    // Fetch current values before updating so we can record old_value in the audit log
    const { data: current } = await db
      .from('order_requests')
      .select('status, entered_in_qb, reference_code, stock_decremented_at, first_response_at')
      .eq('id', id)
      .single()

    // Whether to decrement stock this call — decided from `current` (fetched
    // above), before the update below changes it. Tracked as its own
    // one-way fact (stock_decremented_at, migration 0037), NOT by comparing
    // against the previous status: status can be flipped back and forth
    // (converted -> contacted -> converted again is a real admin workflow),
    // and comparing old/new status only blocks an exact repeated PATCH while
    // already 'converted' — confirmed live that a converted -> contacted ->
    // converted round trip slips past that check and double-decrements the
    // same order's stock.
    const shouldDecrementStock = hasStatus && body.status === 'converted' && !current?.stock_decremented_at

    const patch: Record<string, unknown> = { updated_at: now }
    if (hasStatus) {
      patch.status = body.status as OrderStatus
      // Single shared admin login — no per-user identity to record.
      patch.status_changed_by = 'admin'
      patch.status_changed_at = now
      // First time the order leaves 'new' (migration 0069, order follow-up
      // part 3). Recorded once and never moved; nothing else reads it here, so
      // the email/stock/QuickBooks side effects below are unchanged.
      if (body.status !== 'new' && current?.status === 'new' && !current?.first_response_at) {
        patch.first_response_at = now
      }
    }
    if (hasEntered) {
      patch.entered_in_qb = Boolean(body.enteredInQb)
      patch.entered_in_qb_at = body.enteredInQb ? now : null
    }
    // Set atomically with the status write (not after attempting the RPC
    // calls below) so a partial adjust_stock() failure can never leave the
    // guard open for a retry to double-count the items that did succeed.
    if (shouldDecrementStock) {
      patch.stock_decremented_at = now
    }

    const { error } = await db.from('order_requests').update(patch).eq('id', id)
    if (error) throw error

    await logAudit({
      action: hasStatus ? 'order_status_change' : 'order_qb_toggle',
      entity_type: 'order',
      entity_id: id,
      old_value: hasStatus ? (current?.status ?? undefined) : (current != null ? String(current.entered_in_qb) : undefined),
      new_value: hasStatus ? (notify ? body.status : `${body.status} (no customer email)`) : String(body.enteredInQb),
    })

    // Best-effort customer notification — never blocks the response
    if (notify && hasStatus && (body.status === 'contacted' || body.status === 'converted' || body.status === 'lost')) {
      await notifyOrderStatusChange({ orderId: id, status: body.status, db })
    }

    // Outbound webhooks (migration 0113): only a real change, after the response.
    if (hasStatus && current?.status !== body.status) {
      emitOrderEventLater(db, 'order.status_changed', id, { previous_status: current?.status ?? null })
    }

    // Converting an order automatically queues it for QuickBooks Web
    // Connector sync (app/api/qbwc/route.ts drains qb_sync_queue). The
    // unique constraint on order_id + ON CONFLICT DO NOTHING makes this
    // idempotent — re-saving "converted" on an already-queued order never
    // creates a duplicate sync attempt. Best-effort: a failure here must
    // never fail the status-change response itself.
    if (hasStatus && body.status === 'converted') {
      const { error: queueError } = await db.from('qb_sync_queue').insert({ order_id: id })
      if (queueError && queueError.code !== '23505') {
        console.error('[admin/orders PATCH] qb_sync_queue enqueue failed:', queueError.message)
      } else if (!queueError) {
        await logAudit({ action: 'order_qb_enqueued', entity_type: 'order', entity_id: id })
      }
    }

    // Converting is also the moment stock actually leaves the building (see
    // docs/LIVE-INVENTORY-COUNT-HANDOFF.md) — decrement each line item via
    // adjust_stock() (atomic delta + its own stock_adjustments audit row,
    // migration 0018), same primitive the single/bulk stock-edit endpoints
    // already use.
    if (shouldDecrementStock) {
      const { data: items } = await db
        .from('order_items')
        .select('sku, qty')
        .eq('order_id', id)
      const reason = `order fulfilled: ${current?.reference_code ?? id}`
      const results = await Promise.allSettled(
        (items ?? []).map((item) =>
          db.rpc('adjust_stock', {
            p_sku: item.sku,
            p_delta: -item.qty,
            p_reason: reason,
            p_changed_by_email: 'admin',
          }),
        ),
      )
      const failed = results.filter((r) => r.status === 'rejected')
      if (failed.length > 0) {
        console.error('[admin/orders PATCH] stock decrement failed for some items:', failed)
      }
      // And off Erply stock, the master the nightly sync copies back
      // (lib/order-erply-stock.ts): once, under the same guard. Never throws;
      // an Erply problem is recorded in audit_log, the status change stands.
      const { writeOffOrderInErply } = await import('@/lib/order-erply-stock')
      const actor = (await getActorEmail().catch(() => null)) ?? 'admin'
      await writeOffOrderInErply(db, id, current?.reference_code ?? id, actor)
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/orders PATCH] error:', err)
    return NextResponse.json({ error: 'Failed to update order' }, { status: 500 })
  }
}
