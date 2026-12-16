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
import { caseSummary, loadCaseMultipliers, qbCaseCentsForSku, writeErplyCasePrices } from '@/lib/erply-case-pricing'
import { isMissingAwaitingPhoto } from '@/lib/photo-release'

export const dynamic = 'force-dynamic'

// POST { rows: CreateRow[], checkOnly? } — create reviewed products from /admin/new-products.
//
// The page sends a big selection in batches of 10 (one request each): one
// request for 51+ products ran past the 300 s function limit on 2026-12-16
// (each product is several Erply calls, ~2-8 s), cutting off after 43 with
// one product left in Erply but not the catalog. checkOnly runs the checks
// below for the whole selection first and creates nothing.
//
// A SKU already in Erply at $0 but not in the catalog is what a cut-off
// create leaves behind: it's FINISHED here (Erply price set, catalog row
// added) instead of refused. In Erply with a real price is still refused.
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
    // In Erply at $0 and not in the catalog (checkCreateRows refuses a catalog
    // SKU): left by a cut-off create, finished below rather than refused.
    const leftInErply = new Map<string, number>()
    for (const r of rows) {
      if (r.category && !groupFor.get(r.sku)) problems.push(`${r.sku}: category "${r.category}" has no Erply product group to create it in.`)
      const inErply = await getErplyProductByCode(r.sku).catch(() => null)
      if (inErply && !(inErply.price > 0)) leftInErply.set(r.sku, inErply.productId)
      else if (inErply) problems.push(`${r.sku}: already in Erply ("${inErply.name}"); the nightly sync will add it to the catalog.`)
      if (r.barcode) {
        const holder = await getErplyProductByBarcode(r.barcode).catch(() => null)
        if (holder && holder.sku.toUpperCase() !== r.sku.toUpperCase()) problems.push(`${r.sku}: barcode ${r.barcode} is already on ${holder.sku} in Erply.`)
      }
    }
    if (problems.length > 0) {
      return NextResponse.json({ error: `Nothing was created — fix these first:\n${problems.join('\n')}`, problems }, { status: 400 })
    }
    if (body.checkOnly === true) return NextResponse.json({ ok: true, checked: rows.length, finishing: [...leftInErply.keys()] })

    const actor = await getActorEmail()
    // Case-priced tiers (0084). A failure here only means no pricing at creation.
    const multipliers = await loadCaseMultipliers(db).catch(() => ({}) as Record<string, number>)
    const results: { sku: string; ok: boolean; message: string; catalogId?: string }[] = []
    for (const r of rows) {
      const name = proposedName(r)!
      const group = groupFor.get(r.sku)!
      let erplyId: number
      const finishing = leftInErply.get(r.sku)
      if (finishing) {
        erplyId = finishing // already created in Erply by a cut-off request
      } else {
        try {
          erplyId = (await createErplyProduct({ sku: r.sku, name, barcode: r.barcode, groupId: Number(group.id), priceDollars: 0 })).productId
        } catch (err) {
          results.push({ sku: r.sku, ok: false, message: `Erply create failed: ${err instanceof Error ? err.message : String(err)}` })
          continue
        }
      }
      const back = await getErplyProductByCode(r.sku).catch(() => null)
      const warn = !back
        ? 'Erply did not read the product back.'
        : back.barcode !== (r.barcode ?? null) && r.barcode
          ? `Erply stored barcode "${back.barcode ?? ''}".`
          : ''

      // Price it at creation when QuickBooks has its case price (2026-12-02):
      // Erply product price = case, plus the Retail and tier list rows
      // (lib/erply-case-pricing.ts); the catalog gets retail = case x2. It
      // still starts hidden, for a photo. No QuickBooks price: $0, as before.
      let priced: { caseCents: number; retail: number } | null = null
      let priceNote = ''
      const caseCents = back ? await qbCaseCentsForSku(db, r.sku).catch(() => null) : null
      if (caseCents && Object.keys(multipliers).length) {
        const { error: aErr } = await db.from('audit_log').insert({
          action: 'erply_price_set', entity_type: 'product', entity_id: String(erplyId), entity_label: r.sku,
          old_value: 'new product ($0)', new_value: caseSummary(caseCents, multipliers), performed_by: `${actor} (new product, written before apply)`,
        })
        if (aErr) priceNote = ' Not priced: the audit row failed.'
        else {
          try {
            const w = await writeErplyCasePrices(erplyId, r.sku, caseCents, multipliers)
            if (w.ok) priced = { caseCents, retail: w.retail }
            else priceNote = ` Not priced: ${w.error}`
          } catch (err) {
            priceNote = ` Not priced: ${err instanceof Error ? err.message : String(err)}`
          }
        }
      }

      const hasCase = r.caseLengthIn != null
      const { data, error } = await db
        .from('products')
        .insert({
          sku: r.sku,
          barcode: r.barcode,
          name,
          description: null,
          price_cents: priced?.retail ?? 0,
          case_price_cents: priced?.caseCents ?? null,
          stock_qty: 0,
          is_active: true,
          manually_hidden: true, // a visible $0 product is orderable; a priced one still needs a photo
          awaiting_price: !priced, // migration 0067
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
      // Hidden until it has a photo (migration 0104): shown by itself once a
      // photo and a price are both in (lib/photo-release.ts). Separate from the
      // insert so a missing column (0104 not applied) can't fail the create.
      const { error: flagError } = await db.from('products').update({ awaiting_photo: true }).eq('id', data.id)
      if (flagError && !isMissingAwaitingPhoto(flagError)) console.error('[new-products/create] awaiting_photo not set:', flagError.message)
      await logAudit({
        action: 'product_created',
        entity_type: 'product',
        entity_id: data.id,
        entity_label: r.sku,
        new_value: `${name} (Erply #${erplyId}${finishing ? ', finished: was already in Erply' : ''}, hidden at ${priced ? `retail $${(priced.retail / 100).toFixed(2)}, case $${(priced.caseCents / 100).toFixed(2)}` : '$0'}${r.barcode ? `, barcode ${r.barcode}` : ''})`,
        performed_by: actor,
      })
      // Close its "New item" row on /admin/quickbooks-changes, if there is one.
      await db
        .from('qb_change_review_items')
        .update({ status: 'approved', decided_at: new Date().toISOString(), product_id: data.id, result: `Created as a product (Erply #${erplyId})${priced ? `, ${caseSummary(priced.caseCents, multipliers)}` : ', not priced'}.` })
        .eq('kind', 'new_item')
        .ilike('sku', r.sku.replace(/[%_\\]/g, (m) => `\\${m}`))
        .in('status', ['pending', 'flagged'])
      const priceMsg = priced ? ` Priced: retail $${(priced.retail / 100).toFixed(2)} (case $${(priced.caseCents / 100).toFixed(2)}).` : priceNote || ' No QuickBooks price: hidden at $0.'
      const done = finishing ? `Finished: it was already in Erply (#${erplyId}) from an earlier create; added to the catalog.` : `Created (Erply #${erplyId}).`
      results.push({ sku: r.sku, ok: true, message: (warn || done) + priceMsg, catalogId: data.id })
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
