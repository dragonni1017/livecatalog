import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { notifyCustomerOfReturnDecision } from '@/lib/return-emails'

export const dynamic = 'force-dynamic'

// Decide a return request (migration 0091). Under /admin, so middleware.ts
// already requires the admin role. Recording only: nothing goes to QuickBooks;
// "credit" just records that someone issued the credit memo there by hand.
//
// PATCH { id, action: 'approve' | 'decline', note?, notify?: boolean }
// PATCH { id, action: 'credit' | 'uncredit' }   (approved requests only)
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const id = typeof body.id === 'string' ? body.id : ''
    const action = body.action
    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })
    if (!['approve', 'decline', 'credit', 'uncredit'].includes(action)) {
      return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
    }

    const db = getAdminClient()
    const { data: existing } = await db
      .from('return_requests')
      .select('id, rma_number, order_id, status, credit_issued_at')
      .eq('id', id)
      .maybeSingle()
    if (!existing) return NextResponse.json({ error: 'Return request not found.' }, { status: 404 })
    const actor = await getActorEmail()
    const now = new Date().toISOString()

    if (action === 'credit' || action === 'uncredit') {
      if (existing.status !== 'approved') return NextResponse.json({ error: 'Only approved returns get a credit.' }, { status: 400 })
      const credit = action === 'credit'
      const { error } = await db
        .from('return_requests')
        .update({ credit_issued_at: credit ? now : null, credit_issued_by: credit ? actor : null })
        .eq('id', id)
      if (error) throw new Error(error.message)
      await logAudit({
        action: credit ? 'return_credit_issued' : 'return_credit_cleared',
        entity_type: 'return_request',
        entity_id: id,
        entity_label: existing.rma_number,
        old_value: existing.credit_issued_at ? 'credit issued' : 'no credit',
        new_value: credit ? 'credit issued' : 'no credit',
        performed_by: actor,
      })
      return NextResponse.json({ ok: true, credit_issued_at: credit ? now : null, credit_issued_by: credit ? actor : null })
    }

    // approve / decline: only from 'requested', so an email never goes out twice.
    if (existing.status !== 'requested') {
      return NextResponse.json({ error: `This request was already ${existing.status}.` }, { status: 409 })
    }
    const status = action === 'approve' ? 'approved' : 'declined'
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1000) || null : null
    const { data: updated, error } = await db
      .from('return_requests')
      .update({ status, decided_at: now, decided_by: actor, decision_note: note })
      .eq('id', id)
      .eq('status', 'requested') // two admins clicking at once: only one wins
      .select('id')
      .maybeSingle()
    if (error) throw new Error(error.message)
    if (!updated) return NextResponse.json({ error: 'Someone else just decided this request. Reload the page.' }, { status: 409 })

    await logAudit({
      action: `return_${status}`,
      entity_type: 'return_request',
      entity_id: id,
      entity_label: existing.rma_number,
      old_value: 'requested',
      new_value: status,
      performed_by: actor,
    })

    let emailed = false
    if (body.notify !== false) {
      const [{ data: order }, { data: items }] = await Promise.all([
        db
          .from('order_requests')
          .select('reference_code, customer_name, customer_email, customer_company, access_token, placed_by_rep, assigned_rep_email')
          .eq('id', existing.order_id)
          .single(),
        db.from('return_request_items').select('order_item_id, sku, name, unit_price_cents, qty').eq('return_id', id),
      ])
      if (order) {
        await notifyCustomerOfReturnDecision({ rmaNumber: existing.rma_number, order, status, note, items: items ?? [] })
        emailed = true
      }
    }
    return NextResponse.json({ ok: true, status, decided_at: now, decided_by: actor, decision_note: note, emailed })
  } catch (err) {
    console.error('[admin/returns PATCH] error:', err)
    return NextResponse.json({ error: 'Could not update the return request.' }, { status: 500 })
  }
}
