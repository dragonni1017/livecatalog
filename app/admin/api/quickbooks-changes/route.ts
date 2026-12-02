import { NextRequest, NextResponse } from 'next/server'
import { parseChangeBody, pricesFromCase } from '@/lib/qb-changes'
import { getActorEmail } from '@/lib/auth-server'

// Lives under /admin, so middleware.ts already requires the admin login.
//
// POST /admin/api/quickbooks-changes
//   { id, action: 'approve' }        price: write Erply + catalog from the new
//                                    case price; other kinds: mark reviewed
//   { id, action: 'skip' }           leave it
//   { id, action: 'flag', note }     park it with a note (stays open)
//   { id, action: 'reopen' }         skipped/flagged -> pending
//
// Approving a price change, in this order (docs/memory/project-case-price-tiers-20261201.md):
//   1. audit_log row (a failure stops everything)
//   2. Erply price lists: Wholesale/Distribution-Chain/Exclusive (case x
//      multiplier, up to the nickel) and Retail (case x2, up to the quarter)
//   3. Erply product price (priceWithVAT) = the CASE price, read back. Since
//      2026-12-02 Erply's product price is the case price: ly-usa.com stores
//      what Erply sends and shows it x2.4 (its tier-pricing plugin).
//   4. catalog: case_price_cents, price_cents = retail, hold cleared
// The lists go before the product price so no customer group is ever priced
// off a half-written product.

function isMockMode(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ''
  return !url || url === 'your-supabase-url' || url.includes('placeholder')
}

const OPEN = ['pending', 'flagged']

export async function POST(request: NextRequest) {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }
  const req = parseChangeBody(body)
  if ('error' in req) return NextResponse.json({ error: req.error }, { status: 400 })
  if (isMockMode()) return NextResponse.json({ ok: true, mock: true })

  try {
    const { getAdminClient } = await import('@/lib/supabase')
    const db = getAdminClient()
    const actor = (await getActorEmail().catch(() => null)) ?? 'admin'

    const { data: item, error: itemErr } = await db
      .from('qb_change_review_items')
      .select('id, sku, kind, status, old_value, new_value, old_case_cents, new_case_cents, product_id')
      .eq('id', req.id)
      .maybeSingle()
    if (itemErr) throw itemErr
    if (!item) return NextResponse.json({ error: 'Row not found' }, { status: 404 })
    const now = new Date().toISOString()

    // Status-only moves, each guarded on the status it expects.
    const move = async (from: string[], patch: Record<string, unknown>) => {
      const { data, error } = await db.from('qb_change_review_items').update(patch).eq('id', item.id).in('status', from).select('id')
      if (error) throw error
      return !!data?.length
    }
    if (req.action === 'reopen') {
      if (!['skipped', 'flagged'].includes(item.status)) return NextResponse.json({ error: 'Only a skipped or flagged row can be reopened.' }, { status: 409 })
      return (await move(['skipped', 'flagged'], { status: 'pending', decided_at: null }))
        ? NextResponse.json({ ok: true })
        : NextResponse.json({ error: 'It changed meanwhile. Refresh.' }, { status: 409 })
    }
    if (!OPEN.includes(item.status)) return NextResponse.json({ error: `Already ${item.status}.` }, { status: 409 })
    if (req.action === 'skip' || req.action === 'flag') {
      const patch = req.action === 'skip'
        ? { status: 'skipped', decided_at: now, ...(req.note ? { note: req.note } : {}) }
        : { status: 'flagged', note: req.note }
      return (await move(OPEN, patch)) ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'It changed meanwhile. Refresh.' }, { status: 409 })
    }

    // Approve: anything but a price change is "reviewed", nothing written.
    if (item.kind !== 'price') {
      return (await move(OPEN, { status: 'approved', decided_at: now, result: 'Reviewed (nothing written).' }))
        ? NextResponse.json({ ok: true })
        : NextResponse.json({ error: 'It changed meanwhile. Refresh.' }, { status: 409 })
    }

    const caseCents = Number(item.new_case_cents)
    if (!(caseCents > 0)) return NextResponse.json({ error: 'QuickBooks has no price for it ($0). Skip or flag it.' }, { status: 409 })
    if (!item.product_id) return NextResponse.json({ error: 'No catalog product with this SKU. Skip or flag it.' }, { status: 409 })

    const { data: tiers, error: tErr } = await db.from('price_tiers').select('code, case_multiplier, active')
    if (tErr) throw tErr
    const multipliers: Record<string, number> = {}
    for (const t of (tiers ?? []) as { code: string; case_multiplier: number | string | null; active: boolean }[]) {
      const m = Number(t.case_multiplier)
      if (t.active && m > 0) multipliers[t.code] = m
    }
    const erply = await import('@/lib/erply')
    const lists = Object.entries(multipliers).filter(([code]) => erply.ERPLY_TIER_PRICE_LISTS[code])
    if (!lists.length) return NextResponse.json({ error: 'No case-priced tiers found (migration 0084).' }, { status: 500 })
    const prices = pricesFromCase(caseCents, multipliers)

    const ep = await erply.getErplyProductByCode(item.sku)
    if (!ep) return NextResponse.json({ error: `${item.sku} isn't in Erply (or Erply isn't reachable). Skip or flag it.` }, { status: 409 })

    const summary = `case ${(caseCents / 100).toFixed(2)}, retail ${(prices.retail / 100).toFixed(2)}; ` + lists.map(([code]) => `${code} ${(prices.tiers[code] / 100).toFixed(2)}`).join(', ')
    // 1. Audit first: a failure here stops the change (logAudit would swallow it).
    const { error: aErr } = await db.from('audit_log').insert({
      action: 'qb_change_price_approved', entity_type: 'product', entity_id: item.product_id, entity_label: item.sku,
      old_value: `QuickBooks case ${item.old_value ?? 'none'}; Erply price ${ep.price}`,
      new_value: `QuickBooks case ${(caseCents / 100).toFixed(2)} -> ${summary}`,
      performed_by: `${actor} (written before apply)`,
    })
    if (aErr) throw aErr

    // 2. Price lists (tiers and retail), then 3. the product price = case.
    for (const [code] of lists) await erply.saveErplyPriceListPrice(erply.ERPLY_TIER_PRICE_LISTS[code], ep.productId, prices.tiers[code] / 100)
    await erply.saveErplyPriceListPrice(erply.ERPLY_RETAIL_PRICE_LIST, ep.productId, prices.retail / 100)
    await erply.saveErplyProductPrice(ep.productId, caseCents / 100)
    const back = await erply.getErplyProductByCode(item.sku)
    if (!back || Math.round(Number(back.price) * 100) !== caseCents) {
      return NextResponse.json({ error: `Erply price reads ${back?.price ?? '?'} after saving the case price ${(caseCents / 100).toFixed(2)}. The price lists were written; check ${item.sku} in Erply.` }, { status: 502 })
    }

    // 4. Catalog.
    const { data: upd, error: uErr } = await db
      .from('products')
      .update({ case_price_cents: caseCents, price_cents: prices.retail, held_price_cents: null, updated_at: now })
      .eq('id', item.product_id)
      .select('id')
    if (uErr) throw uErr
    if (!upd?.length) return NextResponse.json({ error: 'Erply is updated but the catalog product is gone. The nightly sync will carry the retail.' }, { status: 409 })

    await move(OPEN, { status: 'approved', decided_at: now, result: `Erply + catalog: ${summary}` })
    return NextResponse.json({ ok: true, retail: prices.retail, tiers: prices.tiers })
  } catch (err) {
    console.error('[admin/quickbooks-changes] error:', err)
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Failed to save' }, { status: 500 })
  }
}
