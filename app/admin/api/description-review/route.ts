import { NextRequest, NextResponse } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { parseDescriptionReviewBody } from '@/lib/description-review'
import { meaningfulDescription } from '@/lib/product-description'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/description-review
//   { id, action: 'approve', description }  write the description
//   { id, action: 'skip' }                  leave the product without one
//   { id, action: 'reopen' }                put a skipped row back
//
// Approve writes products.description only while the product still has no
// real description (blank or a copy of its name), and only if the stored
// value is still the one read here, so a description written meanwhile is
// never overwritten. An audit row with the old and new value is written
// BEFORE the change, as in scripts/data description applies. Descriptions are
// catalog-owned: the Erply sync never updates them.

export const dynamic = 'force-dynamic'

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  const req = parseDescriptionReviewBody(body)
  if ('error' in req) return NextResponse.json({ error: req.error }, { status: 400 })
  if (isMockMode()) return NextResponse.json({ ok: true, mock: true })

  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()

    const { data: item, error: itemErr } = await db
      .from('description_review_items')
      .select('id, batch, product_id, sku, status')
      .eq('id', req.id)
      .maybeSingle()
    if (itemErr) throw itemErr
    if (!item) return NextResponse.json({ error: 'Row not found' }, { status: 404 })

    if (req.action === 'reopen') {
      if (item.status !== 'skipped') return NextResponse.json({ error: 'Only a skipped row can be reopened.' }, { status: 409 })
      const { error } = await db.from('description_review_items').update({ status: 'pending', decided_at: null }).eq('id', item.id).eq('status', 'skipped')
      if (error) throw error
      return NextResponse.json({ ok: true })
    }

    if (item.status !== 'pending') return NextResponse.json({ error: 'This row was already decided. Reload the page.' }, { status: 409 })

    if (req.action === 'skip') {
      const { error } = await db
        .from('description_review_items')
        .update({ status: 'skipped', decided_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('status', 'pending')
      if (error) throw error
      await logAudit({ action: 'description_review_skipped', entity_type: 'product', entity_id: item.product_id, entity_label: item.sku, new_value: item.batch })
      return NextResponse.json({ ok: true })
    }

    // Approve.
    const { data: product, error: prodErr } = await db
      .from('products')
      .select('id, name, description')
      .eq('id', item.product_id)
      .maybeSingle()
    if (prodErr) throw prodErr
    if (!product) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    if (meaningfulDescription(product.description, product.name)) {
      return NextResponse.json(
        { error: 'This product already has a description (written since this list was made). Use Skip to keep it.' },
        { status: 409 },
      )
    }

    const to = req.description!
    const actor = await getActorEmail()
    const { error: auditErr } = await db.from('audit_log').insert({
      action: 'product_description_changed',
      entity_type: 'product',
      entity_id: item.product_id,
      entity_label: item.sku,
      old_value: product.description,
      new_value: to,
      performed_by: `${actor}: description review ${item.batch}`,
    })
    if (auditErr) throw auditErr

    // Guarded on the value just read: a write in between makes this a no-op.
    const write = db.from('products').update({ description: to }).eq('id', product.id)
    const { data: written, error: writeErr } = await (product.description === null
      ? write.is('description', null)
      : write.eq('description', product.description)
    ).select('id')
    if (writeErr) throw writeErr
    if (!written?.length) {
      return NextResponse.json({ error: 'The description changed while saving. Reload the page.' }, { status: 409 })
    }

    const { error: markErr } = await db
      .from('description_review_items')
      .update({ status: 'approved', decided_description: to, decided_at: new Date().toISOString() })
      .eq('id', item.id)
    if (markErr) throw markErr
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/description-review] error:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to save' }, { status: 500 })
  }
}
