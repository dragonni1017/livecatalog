import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth-server'
import { refreshProductPage } from '@/lib/product-page-cache'
import {
  CASE_MEASUREMENT_FIELDS,
  CASE_MEASUREMENT_LABELS,
  implausibleCaseMeasurement,
  parseMeasurementInput,
} from '@/lib/measurements'
import { touchesZeroPriceRule, zeroPriceBlock, ZERO_PRICE_BLOCK_TEXT } from '@/lib/visibility-guard'
import { auditJson, productChange } from '@/lib/product-audit'
import { isMissingAwaitingPhoto, releasePhotoHolds } from '@/lib/photo-release'

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

const PRODUCT_COLUMNS = 'id, sku, name, image_url, is_active, manually_hidden'

// GET /admin/api/products?q=term — list products for the admin table
export async function GET(request: NextRequest) {
  try {
    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true, products: [] })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()

    const q = request.nextUrl.searchParams.get('q')?.trim()

    let query = db.from('products').select(PRODUCT_COLUMNS)

    if (q) {
      query = query.or(`name.ilike.%${q}%,sku.ilike.%${q}%`)
    }

    const { data, error } = await query.order('name')
    if (error) throw error

    return NextResponse.json({ products: data ?? [] })
  } catch (err) {
    console.error('[admin/products GET] error:', err)
    return NextResponse.json({ error: 'Failed to load products' }, { status: 500 })
  }
}

// PATCH /admin/api/products — update a single product.
// Accepts any subset of: manually_hidden (visibility toggle), name, description,
// image_url (inline edit). Only the provided fields are written.
// NOTE: these write directly to products, so a later Excel/Erply re-import (which
// upserts by SKU) will overwrite them — this is a between-imports override.
// Exceptions: the Erply sync never overwrites description or category on an
// existing product (insert-only skipFields in app/api/sync and
// app/admin/api/sync), so those two edits survive the sync. An Excel import
// (app/api/import) still overwrites both.
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json()
    const id: string = body.id
    if (!id) {
      return NextResponse.json({ error: 'Missing product id' }, { status: 400 })
    }

    // Build the update from only the fields actually provided.
    const updates: Record<string, unknown> = {}
    if (typeof body.manually_hidden === 'boolean') {
      updates.manually_hidden = body.manually_hidden
      // A hand-set visibility is a choice, so it is no longer "hidden only for
      // want of a price" (migration 0067): a product hidden here must never
      // come back under the cleanup tab's Ready to show.
      updates.awaiting_price = false
      // Same for a photo (migration 0104): never shown by itself after this.
      updates.awaiting_photo = false
    }
    if (typeof body.name === 'string') {
      const name = body.name.trim()
      if (!name) return NextResponse.json({ error: 'Name cannot be empty' }, { status: 400 })
      updates.name = name
    }
    if (typeof body.description === 'string') updates.description = body.description.trim() || null
    if (typeof body.image_url === 'string') updates.image_url = body.image_url.trim() || null
    if ('price_cents' in body) {
      const val = body.price_cents
      if (!Number.isInteger(val) || (val as number) < 0) {
        return NextResponse.json({ error: 'price_cents must be a non-negative integer' }, { status: 400 })
      }
      updates.price_cents = val
    }
    if ('unit_type' in body) {
      const val = body.unit_type
      const ALLOWED_UNIT_TYPES = ['pc', 'case', 'box', 'pack']
      if (typeof val !== 'string' || !ALLOWED_UNIT_TYPES.includes(val)) {
        return NextResponse.json({ error: 'unit_type must be one of: pc, case, box, pack' }, { status: 400 })
      }
      updates.unit_type = val
    }
    if ('image_urls' in body) {
      const raw = body.image_urls
      if (!Array.isArray(raw)) {
        return NextResponse.json({ error: 'image_urls must be an array' }, { status: 400 })
      }
      const cleaned = (raw as unknown[])
        .filter((u) => typeof u === 'string' && u.trim() !== '')
        .map((u) => (u as string).trim())
      updates.image_urls = cleaned
    }
    if ('volume_tiers' in body) {
      const raw = body.volume_tiers
      if (raw === null) {
        updates.volume_tiers = null
      } else if (Array.isArray(raw)) {
        const tiers = raw as { min_qty: unknown; price_cents: unknown }[]
        for (const t of tiers) {
          if (!Number.isInteger(t.min_qty) || (t.min_qty as number) < 1) {
            return NextResponse.json({ error: 'Each tier min_qty must be a positive integer' }, { status: 400 })
          }
          if (!Number.isInteger(t.price_cents) || (t.price_cents as number) < 0) {
            return NextResponse.json({ error: 'Each tier price_cents must be a non-negative integer' }, { status: 400 })
          }
        }
        updates.volume_tiers = tiers.length > 0 ? tiers : null
      } else {
        return NextResponse.json({ error: 'volume_tiers must be an array or null' }, { status: 400 })
      }
    }
    // category_ids replaces the product's full category set (a product can
    // now belong to more than one -- see product_categories, migration
    // 0038). products.category_id is kept in sync as the first of the
    // selected categories, "primary" -- Erply sync / Excel import still
    // read/write only that single column and never touch product_categories
    // on update, so this is the one write path responsible for keeping both
    // in agreement once an admin edits a product's categories.
    let newCategoryIds: string[] | null = null
    if ('category_ids' in body) {
      const raw = body.category_ids
      if (!Array.isArray(raw) || !raw.every((v) => typeof v === 'string' && v.trim())) {
        return NextResponse.json({ error: 'category_ids must be an array of strings' }, { status: 400 })
      }
      newCategoryIds = [...new Set(raw.map((v) => v.trim()))]
      updates.category_id = newCategoryIds[0] ?? null
    }
    if ('low_stock_threshold' in body) {
      const val = body.low_stock_threshold
      if (val === null) {
        updates.low_stock_threshold = null
      } else if (typeof val === 'number' && Number.isInteger(val) && val >= 0) {
        updates.low_stock_threshold = val
      } else {
        return NextResponse.json({ error: 'low_stock_threshold must be a non-negative integer or null' }, { status: 400 })
      }
    }

    // Carton measurements (migration 0045), for warehouse bin capacity.
    // INCHES AND POUNDS -- nothing is converted here; see lib/measurements.ts.
    //
    // Unlike the fields above, a value edited here is marked
    // measurements_source='manual', which makes
    // scripts/backfill-product-measurements.mjs skip the row from then on. So
    // this is NOT a between-imports override like the rest of this route --
    // it's the one write path whose result outranks the Erply/Woo backfill and
    // survives it. That matters because Erply's own values drift (it reported
    // dimensions for ~200 products and length="0" for the same products 20
    // minutes later on 2026-09-11).
    const measurementUpdates: Record<string, number | null> = {}
    let touchedMeasurements = false
    for (const field of CASE_MEASUREMENT_FIELDS) {
      if (!(field in body)) continue
      touchedMeasurements = true
      const raw = body[field]
      // An explicit null clears a measurement -- needed to retract a bad
      // value. Anything else goes through the same parser the xlsx importer
      // uses, so '12 in' works in the form too.
      if (raw === null) {
        measurementUpdates[field] = null
        continue
      }
      const { value, error } = parseMeasurementInput(raw)
      if (error) {
        return NextResponse.json({ error: `${CASE_MEASUREMENT_LABELS[field]}: ${error}` }, { status: 400 })
      }
      measurementUpdates[field] = value
    }

    // In mock mode there's no row to merge against, so the submitted fields
    // are all that can be checked. The write is a no-op anyway below.
    if (touchedMeasurements && isMockMode()) {
      const reason = implausibleCaseMeasurement(measurementUpdates)
      if (reason) {
        return NextResponse.json({ error: `That can't be a real carton: ${reason}` }, { status: 400 })
      }
      Object.assign(updates, measurementUpdates)
      touchedMeasurements = false
    }

    if (touchedMeasurements) {
      // Validate the merged result, not just the submitted fields: sending a
      // weight alone has to be judged against the dimensions already stored,
      // or a partial edit could slip past the plausibility rule.
      const { getAdminClient } = await import('@/lib/supabase')
      // Literal select string, not CASE_MEASUREMENT_FIELDS.join() -- a
      // computed one leaves the typed client unable to infer the row shape
      // and it falls back to GenericStringError.
      const { data: current, error: currentError } = await getAdminClient()
        .from('products')
        .select('case_length_in, case_width_in, case_height_in, case_weight_lb')
        .eq('id', id)
        .maybeSingle()
      if (currentError) throw currentError
      if (!current) {
        return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      }

      const merged: Record<string, number | null> = {}
      for (const field of CASE_MEASUREMENT_FIELDS) {
        const existing = (current as Record<string, unknown>)[field]
        merged[field] = field in measurementUpdates
          ? measurementUpdates[field]
          : existing == null ? null : Number(existing)
      }

      const reason = implausibleCaseMeasurement(merged)
      if (reason) {
        return NextResponse.json({ error: `That can't be a real carton: ${reason}` }, { status: 400 })
      }

      Object.assign(updates, measurementUpdates)

      // Only claim a hand measurement when something is actually set. Clearing
      // every field back to null is a retraction, so the row goes back to
      // unmeasured and becomes eligible for the backfill again.
      const anySet = CASE_MEASUREMENT_FIELDS.some((f) => merged[f] != null)
      const sessionUser = await getSessionUser()
      updates.measurements_source = anySet ? 'manual' : null
      updates.measurements_updated_at = anySet ? new Date().toISOString() : null
      updates.measurements_updated_by = anySet ? (sessionUser?.email ?? 'admin') : null
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })
    }

    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()

    // Never leave a product visible at $0 (lib/visibility-guard.ts).
    const guarded = touchesZeroPriceRule(updates)
    if (guarded) {
      const { data: current, error: currentError } = await db
        .from('products')
        .select('manually_hidden, price_cents')
        .eq('id', id)
        .maybeSingle()
      if (currentError) throw currentError
      if (!current) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      const block = zeroPriceBlock(current, updates)
      if (block) return NextResponse.json({ error: ZERO_PRICE_BLOCK_TEXT[block] }, { status: 400 })
    }

    // The current values of what's being edited, for the audit entry below
    // (lib/product-audit.ts). Literal select so the typed client keeps the row shape.
    const { data: before, error: beforeError } = await db
      .from('products')
      .select('sku, name, manually_hidden, price_cents, description, image_url, image_urls, category_id, unit_type, volume_tiers, low_stock_threshold, case_length_in, case_width_in, case_height_in, case_weight_lb')
      .eq('id', id)
      .maybeSingle()
    if (beforeError) throw beforeError

    updates.updated_at = new Date().toISOString()
    const runWrite = () => {
      let write = db.from('products').update(updates).eq('id', id)
      // The check above read the row; these filters make the UPDATE hold to it
      // if the sync re-zeroed or someone unhid the product in between.
      if (guarded && !(typeof updates.price_cents === 'number' && updates.price_cents > 0)) {
        write = updates.manually_hidden === false ? write.gt('price_cents', 0) : write.eq('manually_hidden', true)
      }
      return write.select('id')
    }
    let { data: written, error } = await runWrite()
    if (isMissingAwaitingPhoto(error) && 'awaiting_photo' in updates) {
      // Migration 0104 not applied yet: save the edit without that flag.
      delete updates.awaiting_photo
      ;({ data: written, error } = await runWrite())
    }
    if (error) throw error
    if (!written || written.length === 0) {
      if (!guarded) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
      return NextResponse.json(
        { error: 'The product changed while saving (price or visibility). Reload and try again.' },
        { status: 409 },
      )
    }
    refreshProductPage(id)

    // A product whose price is held for Erply (migration 0068) keeps its hold
    // in step with an edit here, or the next sync would put the old held
    // price back. Products without a hold are untouched.
    if (typeof updates.price_cents === 'number' && updates.price_cents > 0) {
      const { error: holdError } = await db
        .from('products')
        .update({ held_price_cents: updates.price_cents })
        .eq('id', id)
        .not('held_price_cents', 'is', null)
      if (holdError) throw holdError
    }

    // Log what changed. Best-effort (logAudit never throws): the edit is saved either way.
    if (before) {
      const { logAudit } = await import('@/lib/audit')
      const change = productChange(before as Record<string, unknown>, updates)
      const label = String((before as { sku?: string }).sku ?? id)
      const by = (await getSessionUser())?.email ?? 'admin'
      if (change.visibility) {
        await logAudit({ action: 'product_visibility_changed', entity_type: 'product', entity_id: id, entity_label: label, old_value: change.visibility.old, new_value: change.visibility.new, performed_by: by })
      }
      if (Object.keys(change.fields).length) {
        await logAudit({
          action: 'product_updated',
          entity_type: 'product',
          entity_id: id,
          entity_label: label,
          old_value: auditJson(Object.fromEntries(Object.entries(change.fields).map(([k, v]) => [k, v.old]))),
          new_value: auditJson(Object.fromEntries(Object.entries(change.fields).map(([k, v]) => [k, v.new]))),
          performed_by: by,
        })
      }
    }

    if (newCategoryIds !== null) {
      const { error: deleteError } = await db.from('product_categories').delete().eq('product_id', id)
      if (deleteError) throw deleteError
      if (newCategoryIds.length > 0) {
        const { error: insertError } = await db
          .from('product_categories')
          .insert(newCategoryIds.map((categoryId) => ({ product_id: id, category_id: categoryId })))
        if (insertError) throw insertError
      }
    }

    // A photo (or a price) added to a product hidden only for want of a photo
    // puts it on the storefront (lib/photo-release.ts). Never fails the edit.
    // photoHeld: the photo failed the automatic check (lib/photo-check.ts).
    let shown = false
    let photoHeld: string | null = null
    if ((typeof updates.image_url === 'string' && updates.image_url) || (typeof updates.price_cents === 'number' && updates.price_cents > 0)) {
      try {
        const by = (await getSessionUser())?.email ?? 'admin'
        const r = await releasePhotoHolds(db, { ids: [id], actor: by })
        shown = r.shown.length > 0
        photoHeld = r.held[0]?.reason ?? null
      } catch (err) {
        console.error('[admin/products PATCH] showing after photo failed (edit saved):', err instanceof Error ? err.message : err)
      }
    }

    return NextResponse.json({ ok: true, ...(shown ? { shown: true } : {}), ...(photoHeld ? { photoHeld } : {}) })
  } catch (err) {
    console.error('[admin/products PATCH] error:', err)
    return NextResponse.json({ error: 'Failed to update product' }, { status: 500 })
  }
}

// DELETE /admin/api/products?id=... — permanently remove a product.
// Safe by schema design: product_categories/back_in_stock rows cascade-delete,
// while order_items/stock_adjustments/analytics_events just set product_id to
// null (order/stock history is preserved, only the dead product link goes).
// NOTE: if this product still exists in Erply or the Excel import source, the
// next sync/import will simply re-create it (upsert by SKU) -- this only
// removes it here in between syncs, same caveat as the existing edit/hide
// actions on this route.
export async function DELETE(request: NextRequest) {
  try {
    const id = request.nextUrl.searchParams.get('id')
    if (!id) {
      return NextResponse.json({ error: 'Missing product id' }, { status: 400 })
    }

    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const { logAudit } = await import('@/lib/audit')
    const db = getAdminClient()

    const { data: product } = await db.from('products').select('name, sku').eq('id', id).maybeSingle()
    if (!product) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    }

    const { error } = await db.from('products').delete().eq('id', id)
    if (error) throw error

    await logAudit({
      action: 'product_deleted',
      entity_type: 'product',
      entity_id: id,
      entity_label: product.sku ? `${product.name} (${product.sku})` : product.name,
    })

    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[admin/products DELETE] error:', err)
    return NextResponse.json({ error: 'Failed to delete product' }, { status: 500 })
  }
}

// POST /admin/api/products — bulk visibility actions
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    // 'unhide_with_image' was removed 2026-10-26: it unhid every hidden product
    // with a photo, including ~1,200 hidden on purpose (see BulkVisibilityActions).
    const action: 'hide_imageless' = body.action

    if (isMockMode()) {
      return NextResponse.json({ ok: true, mock: true, affected: 0 })
    }

    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()

    if (action === 'hide_imageless') {
      const { data, error } = await db
        .from('products')
        .update({ manually_hidden: true, updated_at: new Date().toISOString() })
        .or('image_url.is.null,image_url.eq.')
        .select('id')
      if (error) throw error
      return NextResponse.json({ ok: true, affected: data?.length ?? 0 })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (err) {
    console.error('[admin/products POST] error:', err)
    return NextResponse.json({ error: 'Bulk action failed' }, { status: 500 })
  }
}
