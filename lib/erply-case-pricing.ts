import type { getAdminClient } from '@/lib/supabase'
import { pricesFromCase } from '@/lib/qb-changes'
import {
  ERPLY_RETAIL_PRICE_LIST,
  ERPLY_TIER_PRICE_LISTS,
  getErplyProductByCode,
  saveErplyPriceListPrice,
  saveErplyProductPrice,
} from '@/lib/erply'

// Writing a product's prices into Erply from its CASE price
// (docs/memory/project-case-price-tiers-20261201.md), shared by the QuickBooks
// changes approval and product creation so they can't drift apart:
//   price lists first (Wholesale 7 / Distribution-Chain 9 / Exclusive 10 at
//   case x multiplier up to the nickel, Retail 8 at case x2 up to the quarter),
//   then the product price = the case price, read back.
// ly-usa.com stores what Erply sends and shows it x2.4 (its mu-plugin).

type Db = ReturnType<typeof getAdminClient>

/** price_tiers.case_multiplier for the active tiers that have an Erply list. */
export async function loadCaseMultipliers(db: Db): Promise<Record<string, number>> {
  const { data, error } = await db.from('price_tiers').select('code, case_multiplier, active')
  if (error) throw error
  const out: Record<string, number> = {}
  for (const t of (data ?? []) as { code: string; case_multiplier: number | string | null; active: boolean }[]) {
    const m = Number(t.case_multiplier)
    if (t.active && m > 0 && ERPLY_TIER_PRICE_LISTS[t.code]) out[t.code] = m
  }
  return out
}

export function caseSummary(caseCents: number, multipliers: Record<string, number>): string {
  const p = pricesFromCase(caseCents, multipliers)
  return `case ${(caseCents / 100).toFixed(2)}, retail ${(p.retail / 100).toFixed(2)}; ` + Object.keys(p.tiers).map((c) => `${c} ${(p.tiers[c] / 100).toFixed(2)}`).join(', ')
}

/**
 * Writes the lists and the product price, then reads the product price back.
 * The caller writes its audit row first. Throws on an Erply error; returns
 * ok:false when the read-back doesn't match.
 */
export async function writeErplyCasePrices(
  productId: number,
  sku: string,
  caseCents: number,
  multipliers: Record<string, number>,
): Promise<{ ok: true; retail: number; tiers: Record<string, number> } | { ok: false; error: string }> {
  if (!(caseCents > 0)) return { ok: false, error: `No case price for ${sku}.` }
  if (!Object.keys(multipliers).length) return { ok: false, error: 'No case-priced tiers found (migration 0084).' }
  const prices = pricesFromCase(caseCents, multipliers)
  for (const code of Object.keys(multipliers)) await saveErplyPriceListPrice(ERPLY_TIER_PRICE_LISTS[code], productId, prices.tiers[code] / 100)
  await saveErplyPriceListPrice(ERPLY_RETAIL_PRICE_LIST, productId, prices.retail / 100)
  await saveErplyProductPrice(productId, caseCents / 100)
  const back = await getErplyProductByCode(sku)
  if (!back || Math.round(Number(back.price) * 100) !== caseCents) {
    return { ok: false, error: `Erply price reads ${back?.price ?? '?'} after saving the case price ${(caseCents / 100).toFixed(2)}. The price lists were written; check ${sku} in Erply.` }
  }
  return { ok: true, ...prices }
}

/** The QuickBooks case price for a SKU: one active item with a price, else null. */
export async function qbCaseCentsForSku(db: Db, sku: string): Promise<number | null> {
  const { data, error } = await db.from('qb_item_directory').select('sales_price, is_active').ilike('sku', sku.replace(/[%_\\]/g, (m) => `\\${m}`))
  if (error) throw error
  const live = ((data ?? []) as { sales_price: number | string | null; is_active: boolean | null }[]).filter((r) => r.is_active !== false)
  if (live.length !== 1) return null
  const cents = Math.round(Number(live[0].sales_price) * 100)
  return cents > 0 ? cents : null
}
