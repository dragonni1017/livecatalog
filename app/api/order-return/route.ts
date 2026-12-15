import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getSessionUser } from '@/lib/auth-server'
import { canAccessOrder } from '@/lib/order-access'
import { clientIp, createRateLimiter } from '@/lib/rate-limit'
import {
  RETURN_PHOTO_BUCKET,
  RETURN_PHOTO_MAX_BYTES,
  RETURN_PHOTO_TYPES,
  remainingQty,
  returnWindow,
  validateReturnRequest,
} from '@/lib/returns'
import { loadReturnsForOrder } from '@/lib/returns-db'
import { notifyStaffOfReturn } from '@/lib/return-emails'

export const dynamic = 'force-dynamic'

// A customer's return request for one order (migration 0091, lib/returns.ts).
// Every /api/* route is public, so this takes the same proof as viewing the
// order (the emailed link's token or a matching session: lib/order-access.ts),
// never the guessable reference alone. Missing and forbidden answer the same.
//
// POST { reference, token?, action: 'prepare', filename }  -> { path, token }
//   Signed upload URL for one photo, straight to the private bucket (avoids
//   Vercel's 4.5 MB body cap). The folder is the order's id.
// POST { reference, token?, action: 'submit', reason, details?, lines: [{ order_item_id, qty }], photos?: [path] }
//   -> { rma_number }

const prepareLimiter = createRateLimiter({ name: 'return-photo', limit: 30, windowMs: 60 * 60_000 })
const submitLimiter = createRateLimiter({ name: 'return-submit', limit: 10, windowMs: 60 * 60_000 })

const NOT_FOUND = () => NextResponse.json({ error: 'Order not found.' }, { status: 404 })

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}))
    const action = body.action
    if (action !== 'prepare' && action !== 'submit') return NextResponse.json({ error: 'Unknown action.' }, { status: 400 })
    const limiter = action === 'prepare' ? prepareLimiter : submitLimiter
    if (!(await limiter.hit(clientIp(request)))) {
      return NextResponse.json({ error: 'Too many requests. Please wait a while and try again.' }, { status: 429 })
    }

    const reference = typeof body.reference === 'string' ? body.reference.trim().toUpperCase() : ''
    const token = typeof body.token === 'string' ? body.token : null
    if (!reference || reference.length > 64) return NOT_FOUND()

    const db = getAdminClient()
    const { data: order } = await db
      .from('order_requests')
      .select('id, reference_code, status, status_changed_at, created_at, customer_name, customer_email, customer_company, access_token, rep_user_id, placed_by_rep, assigned_rep_email')
      .eq('reference_code', reference)
      .maybeSingle()
    const user = await getSessionUser()
    if (!order || !canAccessOrder(order, { token, user })) return NOT_FOUND()

    const win = returnWindow(order)
    if (!win.open) {
      return NextResponse.json(
        { error: win.why === 'expired' ? 'Returns are closed for this order. Send us a message below instead.' : 'Returns open once the order is confirmed.' },
        { status: 400 },
      )
    }

    if (action === 'prepare') {
      const filename = typeof body.filename === 'string' ? body.filename : ''
      const ext = (filename.split('.').pop() ?? '').toLowerCase()
      if (!RETURN_PHOTO_TYPES[ext]) return NextResponse.json({ error: 'Photos must be JPG, PNG or WebP.' }, { status: 400 })
      const { data, error } = await db.storage.from(RETURN_PHOTO_BUCKET).createSignedUploadUrl(`${order.id}/${randomUUID()}.${ext}`)
      if (error || !data) {
        console.error('[order-return prepare]', error?.message)
        return NextResponse.json({ error: 'Could not prepare the upload. Please try again.' }, { status: 500 })
      }
      return NextResponse.json({ path: data.path, token: data.token })
    }

    // submit
    const { data: orderItems, error: itemsError } = await db
      .from('order_items')
      .select('id, sku, name, unit_price_cents, qty, line_total_cents')
      .eq('order_id', order.id)
    if (itemsError) throw new Error(itemsError.message)
    const existing = await loadReturnsForOrder(db, order.id)
    const checked = validateReturnRequest(body, {
      orderId: order.id,
      orderItems: orderItems ?? [],
      remaining: remainingQty(orderItems ?? [], existing),
    })
    if (!checked.ok) return NextResponse.json({ error: checked.error }, { status: 400 })
    const { reason, details, photoPaths, lines } = checked.value

    // The signed URLs only allowed these exact paths; confirm each upload
    // finished and is within the size cap before recording it.
    if (photoPaths.length) {
      const { data: listed, error: listError } = await db.storage.from(RETURN_PHOTO_BUCKET).list(order.id, { limit: 1000 })
      if (listError) throw new Error(listError.message)
      for (const p of photoPaths) {
        const obj = listed?.find((o) => o.name === p.slice(order.id.length + 1))
        if (!obj) return NextResponse.json({ error: 'A photo did not finish uploading. Please try again.' }, { status: 400 })
        if (Number((obj.metadata as { size?: number } | null)?.size ?? 0) > RETURN_PHOTO_MAX_BYTES) {
          return NextResponse.json({ error: 'Each photo must be under 10 MB.' }, { status: 400 })
        }
      }
    }

    const { data: created, error: insertError } = await db
      .from('return_requests')
      .insert({
        order_id: order.id,
        reason,
        details,
        photo_paths: photoPaths,
        requested_by: user?.email?.toLowerCase() ?? 'order link',
      })
      .select('id, rma_number')
      .single()
    if (insertError || !created) throw new Error(insertError?.message ?? 'insert failed')

    const { error: linesError } = await db.from('return_request_items').insert(lines.map((l) => ({ ...l, return_id: created.id })))
    if (linesError) {
      // No half-saved request: drop the header if its lines failed.
      await db.from('return_requests').delete().eq('id', created.id)
      throw new Error(linesError.message)
    }

    await notifyStaffOfReturn({ rmaNumber: created.rma_number, order, reason, details, items: lines, photoCount: photoPaths.length })
    return NextResponse.json({ rma_number: created.rma_number })
  } catch (err) {
    console.error('[order-return] error:', err)
    return NextResponse.json({ error: 'Could not send the return request. Please try again.' }, { status: 500 })
  }
}
