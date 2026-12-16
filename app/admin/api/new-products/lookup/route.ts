import { NextRequest, NextResponse } from 'next/server'
import { getAdminClient } from '@/lib/supabase'
import { fetchQbItemsBySku } from '@/lib/qb-item-directory'
import { getErplyProductByCode, isConfigured as isErplyConfigured } from '@/lib/erply'
import { proposeNewProduct, type LookupRow } from '@/lib/new-product-proposal'
import { parseNewProductLines } from '@/lib/new-product-lines'

export const dynamic = 'force-dynamic'

// POST { text } — READ-ONLY. For each SKU pasted on /admin/new-products
// ("SKU" or "SKU<tab/space>barcode" per line), say whether it already exists
// (catalog / Erply) and propose a name, pack size, category, barcode and
// carton size for the ones that don't (lib/new-product-proposal.ts). Nothing
// is written; /admin/api/new-products/create does that after review.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const lines = parseNewProductLines(typeof body.text === 'string' ? body.text : '')
    if (lines.length === 0) return NextResponse.json({ error: 'Paste at least one SKU.' }, { status: 400 })
    if (lines.length > 100) return NextResponse.json({ error: 'Up to 100 SKUs at a time.' }, { status: 400 })

    const db = getAdminClient()
    const [products, { data: cats, error: catErr }] = await Promise.all([
      fetchAllProducts(db),
      db.from('categories').select('id, name'),
    ])
    if (catErr) throw catErr
    const catName = new Map((cats ?? []).map((c) => [String(c.id), String(c.name)]))
    const bySku = new Map(products.map((p) => [p.sku.toUpperCase(), p]))
    const byBarcode = new Map(products.filter((p) => p.barcode).map((p) => [String(p.barcode).replace(/\D/g, ''), p.sku]))
    const neighbours = products.map((p) => ({ sku: p.sku, name: p.name, category: p.category_id ? catName.get(p.category_id) ?? null : null }))

    const skus = lines.map((l) => l.sku)
    const qb = await fetchQbItemsBySku(db, skus)
    const { data: shipLines } = await db
      .from('shipment_lines')
      .select('sku, barcode_from_file, pieces_per_case, case_length_in, case_width_in, case_height_in, case_weight_lb, id')
      .in('sku', skus)
      .order('id', { ascending: false })
    const latestLine = new Map<string, NonNullable<typeof shipLines>[number]>()
    for (const l of shipLines ?? []) if (!latestLine.has(String(l.sku).toUpperCase())) latestLine.set(String(l.sku).toUpperCase(), l)

    const erplyOn = isErplyConfigured()
    const rows: LookupRow[] = []
    for (const line of lines) {
      const S = line.sku.toUpperCase()
      const inCatalog = bySku.get(S)
      if (inCatalog) {
        rows.push({ sku: line.sku, status: 'in-catalog', existingName: inCatalog.name, barcodeTakenBy: null, proposal: null })
        continue
      }
      const inErply = erplyOn ? await getErplyProductByCode(line.sku).catch(() => null) : null
      // The nightly sync brings an Erply product into the catalog by itself.
      // In Erply at $0 but not the catalog is a create that was cut off
      // (2026-12-16): proposed like a new one, and Create finishes it.
      if (inErply && inErply.price > 0) {
        rows.push({ sku: line.sku, status: 'in-erply', existingName: inErply.name, barcodeTakenBy: null, proposal: null })
        continue
      }
      const q = qb.get(S)?.[0]
      const s = latestLine.get(S)
      const proposal = proposeNewProduct({
        sku: line.sku,
        givenBarcode: line.barcode,
        qb: q ? { salesDesc: q.sales_desc, fullName: q.full_name, salesPrice: q.sales_price, barcode: q.barcode ?? null } : null,
        shipmentLine: s
          ? {
              barcode: s.barcode_from_file,
              piecesPerCase: s.pieces_per_case,
              caseLengthIn: s.case_length_in,
              caseWidthIn: s.case_width_in,
              caseHeightIn: s.case_height_in,
              caseWeightLb: s.case_weight_lb,
            }
          : null,
        neighbours,
      })
      rows.push({
        sku: line.sku,
        status: 'new',
        existingName: null,
        barcodeTakenBy: proposal.barcode ? byBarcode.get(proposal.barcode) ?? null : null,
        proposal,
      })
    }

    return NextResponse.json({
      rows,
      categories: [...catName.values()].sort((a, b) => a.localeCompare(b)),
      erplyConfigured: erplyOn,
    })
  } catch (err) {
    console.error('[new-products/lookup]', err)
    return NextResponse.json({ error: 'Lookup failed.' }, { status: 500 })
  }
}

async function fetchAllProducts(db: ReturnType<typeof getAdminClient>) {
  const all: { sku: string; name: string; barcode: string | null; category_id: string | null }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('products')
      .select('sku, name, barcode, category_id')
      .order('id', { ascending: true })
      .range(from, from + 999)
    if (error) throw error
    all.push(...((data ?? []) as typeof all).filter((p) => p.sku))
    if ((data ?? []).length < 1000) break
  }
  return all
}
