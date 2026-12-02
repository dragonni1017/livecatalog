import { NextRequest, NextResponse } from 'next/server'
import { getActorEmail } from '@/lib/auth-server'
import { checkNewBarcode, checkNewSku } from '@/lib/product-identifiers'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/products/identifiers  { id, sku?, barcode? }
// Changes a product's SKU and/or barcode. Erply is the master (SKU = Erply
// `code`, barcode = `code2`; the sync reads both back), so it is written
// FIRST and read back, then the catalog; ly-usa.com follows through Erply's
// WooCommerce integration. Before anything is written:
//   - the product must be in Erply (found by its current SKU);
//   - the new SKU / barcode must not be on another product, in the catalog or
//     in Erply (Erply also enforces this itself);
//   - the audit row is written (a failure stops everything).
// QuickBooks is NOT changed: a new SKU needs renaming there too, or its price
// changes stop matching (the response says so).

const escapeLike = (s: string) => s.replace(/[%_\\]/g, (m) => `\\${m}`)

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  const id = typeof body.id === 'string' ? body.id : ''
  if (!id) return NextResponse.json({ error: 'Missing product id' }, { status: 400 })
  const wantSku = 'sku' in body ? checkNewSku(body.sku) : null
  const wantBarcode = 'barcode' in body ? checkNewBarcode(body.barcode) : null
  if (wantSku && 'error' in wantSku) return NextResponse.json({ error: wantSku.error }, { status: 400 })
  if (wantBarcode && 'error' in wantBarcode) return NextResponse.json({ error: wantBarcode.error }, { status: 400 })

  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const erply = await import('@/lib/erply')
    const db = getAdminClient()
    const { data: p, error } = await db.from('products').select('id, sku, barcode').eq('id', id).maybeSingle()
    if (error) throw error
    if (!p?.sku) return NextResponse.json({ error: 'Product not found.' }, { status: 404 })

    const newSku = wantSku && wantSku.sku !== p.sku ? wantSku.sku : null
    const newBarcode = wantBarcode && wantBarcode.barcode !== (p.barcode ?? '') ? wantBarcode.barcode : null
    if (!newSku && !newBarcode) return NextResponse.json({ ok: true, unchanged: true })
    if (!erply.isConfigured()) return NextResponse.json({ error: 'Erply is not configured here, so nothing was changed.' }, { status: 503 })

    const ep = await erply.getErplyProductByCode(p.sku)
    if (!ep) return NextResponse.json({ error: `${p.sku} isn't in Erply, so its SKU/barcode can't be changed from here. Nothing was changed.` }, { status: 409 })

    // Conflicts, in the catalog and in Erply.
    if (newSku) {
      const { data: clash } = await db.from('products').select('id, sku').ilike('sku', escapeLike(newSku)).neq('id', p.id)
      if (clash?.length) return NextResponse.json({ error: `${newSku} is already the SKU of another catalog product (${clash[0].sku}).` }, { status: 409 })
      const other = await erply.getErplyProductByCode(newSku)
      if (other && other.productId !== ep.productId) return NextResponse.json({ error: `${newSku} is already a product in Erply ("${other.name}").` }, { status: 409 })
    }
    if (newBarcode) {
      const { data: clash } = await db.from('products').select('id, sku').eq('barcode', newBarcode).neq('id', p.id)
      if (clash?.length) return NextResponse.json({ error: `Barcode ${newBarcode} is already on ${clash[0].sku}.` }, { status: 409 })
      const holder = await erply.getErplyProductByBarcode(newBarcode)
      if (holder && holder.productId !== ep.productId) return NextResponse.json({ error: `Barcode ${newBarcode} is already on ${holder.sku} in Erply.` }, { status: 409 })
    }

    // Audit first.
    const actor = await getActorEmail()
    const { error: aErr } = await db.from('audit_log').insert({
      action: 'product_identifiers_changed', entity_type: 'product', entity_id: p.id, entity_label: p.sku,
      old_value: `sku ${p.sku}${newBarcode ? `, barcode ${p.barcode ?? '(none)'}` : ''}`,
      new_value: `${newSku ? `sku ${newSku}` : `sku ${p.sku}`}${newBarcode ? `, barcode ${newBarcode}` : ''} (Erply #${ep.productId})`,
      performed_by: `${actor} (written before apply)`,
    })
    if (aErr) throw aErr

    // Erply, then read back by the (new) SKU.
    if (newSku) await erply.saveErplyProductCode(ep.productId, newSku)
    if (newBarcode) await erply.saveErplyProductBarcode(ep.productId, newBarcode)
    const back = await erply.getErplyProductByCode(newSku ?? p.sku)
    if (!back || back.productId !== ep.productId || (newBarcode && back.barcode !== newBarcode)) {
      return NextResponse.json({ error: `Erply did not read back as expected (SKU ${newSku ?? p.sku}, barcode ${back?.barcode ?? '?'}). Check it in Erply; the catalog was not changed.` }, { status: 502 })
    }

    // Catalog, guarded on the SKU it had.
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (newSku) patch.sku = newSku
    if (newBarcode) patch.barcode = newBarcode
    const { data: upd, error: uErr } = await db.from('products').update(patch).eq('id', p.id).eq('sku', p.sku).select('id')
    if (uErr) throw uErr
    if (!upd?.length) return NextResponse.json({ error: 'Erply is updated, but the catalog product changed meanwhile. Refresh; the nightly sync will carry it.' }, { status: 409 })

    return NextResponse.json({
      ok: true,
      warning: newSku ? `QuickBooks still has ${p.sku}. Rename the item there too, or its price changes won't reach ${newSku}.` : undefined,
    })
  } catch (err) {
    console.error('[admin/products/identifiers]', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Save failed' }, { status: 500 })
  }
}
