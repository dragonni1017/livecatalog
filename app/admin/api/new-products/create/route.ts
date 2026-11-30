import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { getActorEmail } from '@/lib/auth-server'
import { logAudit } from '@/lib/audit'
import { erplyGroupForCategory } from '@/lib/catalog-erply-group'
import {
  createErplyProduct,
  getErplyProductByBarcode,
  getErplyProductByCode,
  getErplyProductGroups,
  isConfigured as isErplyConfigured,
} from '@/lib/erply'
import { implausibleCaseMeasurement } from '@/lib/measurements'
import { checkCreateRows, proposedName, type CreateRow } from '@/lib/new-product-proposal'

export const dynamic = 'force-dynamic'

// POST { rows: CreateRow[] } — create reviewed products from /admin/new-products.
//
// Same end state as the Receiving screen's Create + Add to catalog and as
// scripts/apply-qb-product-create.ts: the product is created in ERPLY first
// (the master; the nightly sync copies name/price/barcode from it), then
// inserted into the catalog hidden, at $0, awaiting a price and flagged for a
// photo. No `id` is sent: products.id comes from next_product_id() (0080).
//
// The whole batch is checked before anything is created -- in the catalog
// (lib/new-product-proposal.ts checkCreateRows) and in Erply (SKU or barcode
// already there) -- because an Erply product can't be un-created from here.
// Then one product at a time, so one failure doesn't take the rest down.
export async function POST(request: NextRequest) {
  try {
    if (!isErplyConfigured()) {
      return NextResponse.json({ error: 'Erply is not configured here, so nothing can be created. Nothing was changed.' }, { status: 503 })
    }
    const body = await request.json()
    const rows: CreateRow[] = Array.isArray(body.rows) ? body.rows : []
    if (rows.length === 0) return NextResponse.json({ error: 'Nothing to create.' }, { status: 400 })
    if (rows.length > 100) return NextResponse.json({ error: 'Up to 100 products at a time.' }, { status: 400 })
    for (const r of rows) {
      r.sku = String(r.sku ?? '').trim()
      r.descriptor = String(r.descriptor ?? '').trim()
      r.barcode = r.barcode ? String(r.barcode).replace(/\D/g, '') || null : null
    }

    const db = getAdminClient()
    const [{ data: cats, error: catErr }, products] = await Promise.all([
      db.from('categories').select('id, name'),
      fetchSkusAndBarcodes(db),
    ])
    if (catErr) throw catErr
    const catIdByName = new Map((cats ?? []).map((c) => [String(c.name).toLowerCase(), String(c.id)]))
    const problems = checkCreateRows(rows, {
      catalogSkus: new Set(products.map((p) => p.sku.toUpperCase())),
      catalogBarcodes: new Map(products.filter((p) => p.barcode).map((p) => [String(p.barcode).replace(/\D/g, ''), p.sku])),
      categories: (cats ?? []).map((c) => String(c.name)),
    })
    for (const r of rows) {
      if (r.caseLengthIn != null) {
        const bad = implausibleCaseMeasurement({ case_length_in: r.caseLengthIn, case_width_in: r.caseWidthIn, case_height_in: r.caseHeightIn, case_weight_lb: r.caseWeightLb })
        if (bad) problems.push(`${r.sku}: carton ${bad}`)
      }
    }

    const groups = await getErplyProductGroups()
    if (groups.length === 0) {
      return NextResponse.json({ error: 'Erply returned no product groups, so no category could be resolved. Nothing was changed.' }, { status: 502 })
    }
    const groupFor = new Map(rows.map((r) => [r.sku, r.category ? erplyGroupForCategory(r.category, groups) : null]))
    for (const r of rows) {
      if (r.category && !groupFor.get(r.sku)) problems.push(`${r.sku}: category "${r.category}" has no Erply product group to create it in.`)
      const inErply = await getErplyProductByCode(r.sku).catch(() => null)
      if (inErply) problems.push(`${r.sku}: already in Erply ("${inErply.name}"); the nightly sync will add it to the catalog.`)
      if (r.barcode) {
        const holder = await getErplyProductByBarcode(r.barcode).catch(() => null)
        if (holder && holder.sku.toUpperCase() !== r.sku.toUpperCase()) problems.push(`${r.sku}: barcode ${r.barcode} is already on ${holder.sku} in Erply.`)
      }
    }
    if (problems.length > 0) {
      return NextResponse.json({ error: `Nothing was created — fix these first:\n${problems.join('\n')}`, problems }, { status: 400 })
    }

    const actor = await getActorEmail()
    const results: { sku: string; ok: boolean; message: string; catalogId?: string }[] = []
    for (const r of rows) {
      const name = proposedName(r)!
      const group = groupFor.get(r.sku)!
      let erplyId: number
      try {
        erplyId = (await createErplyProduct({ sku: r.sku, name, barcode: r.barcode, groupId: Number(group.id), priceDollars: 0 })).productId
      } catch (err) {
        results.push({ sku: r.sku, ok: false, message: `Erply create failed: ${err instanceof Error ? err.message : String(err)}` })
        continue
      }
      const back = await getErplyProductByCode(r.sku).catch(() => null)
      const warn = !back
        ? 'Erply did not read the product back.'
        : back.barcode !== (r.barcode ?? null) && r.barcode
          ? `Erply stored barcode "${back.barcode ?? ''}".`
          : ''

      const hasCase = r.caseLengthIn != null
      const { data, error } = await db
        .from('products')
        .insert({
          sku: r.sku,
          barcode: r.barcode,
          name,
          description: null,
          price_cents: 0,
          stock_qty: 0,
          is_active: true,
          manually_hidden: true, // a visible $0 product is orderable
          awaiting_price: true, // migration 0067
          needs_photo: true,
          category_id: catIdByName.get(r.category.toLowerCase()) ?? null,
          image_url: null,
          image_urls: [],
          case_length_in: hasCase ? r.caseLengthIn : null,
          case_width_in: hasCase ? r.caseWidthIn : null,
          case_height_in: hasCase ? r.caseHeightIn : null,
          case_weight_lb: r.caseWeightLb ?? null,
          measurements_source: hasCase || r.caseWeightLb != null ? 'manual' : null,
          measurements_updated_by: hasCase || r.caseWeightLb != null ? `new-products:${actor}` : null,
          measurements_updated_at: hasCase || r.caseWeightLb != null ? new Date().toISOString() : null,
        })
        .select('id')
        .single()
      if (error) {
        results.push({ sku: r.sku, ok: false, message: `Created in Erply (#${erplyId}) but the catalog insert failed: ${error.message}. The nightly sync will add it.` })
        continue
      }
      await logAudit({
        action: 'product_created',
        entity_type: 'product',
        entity_id: data.id,
        entity_label: r.sku,
        new_value: `${name} (Erply #${erplyId}, hidden at $0${r.barcode ? `, barcode ${r.barcode}` : ''})`,
        performed_by: actor,
      })
      results.push({ sku: r.sku, ok: true, message: warn || `Created (Erply #${erplyId}).`, catalogId: data.id })
    }

    return NextResponse.json({ results, created: results.filter((r) => r.ok).length })
  } catch (err) {
    console.error('[new-products/create]', err)
    return NextResponse.json({ error: 'Create failed unexpectedly; check which products exist before retrying.' }, { status: 500 })
  }
}

async function fetchSkusAndBarcodes(db: ReturnType<typeof getAdminClient>) {
  const all: { sku: string; barcode: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('products').select('sku, barcode').order('id', { ascending: true }).range(from, from + 999)
    if (error) throw error
    all.push(...((data ?? []) as typeof all).filter((p) => p.sku))
    if ((data ?? []).length < 1000) break
  }
  return all
}
