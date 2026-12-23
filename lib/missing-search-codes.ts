import type { getAdminClient } from '@/lib/supabase'
import { searchedTerm, type DemandEvent } from '@/lib/hidden-search-demand'
import { readAll } from '@/lib/read-all'

type Db = ReturnType<typeof getAdminClient>

// Codes customers searched for that no catalog product has (2026-12-23), for
// /admin/zero-results: an item QuickBooks sells but the catalog doesn't list,
// or one of L & Y's own barcodes (737879...) no product carries. Hidden
// products are the "Hidden products customers searched for" list instead.
// Read-only.

export const LY_BARCODE = /^737879\d{5,8}$/

export interface QbItem { full_name: string; sku: string | null; barcode: string | null; sales_desc: string | null; is_active: boolean | null }

export interface MissingCodeRow {
  code: string
  times: number
  lastSearched: string
  /**
   * quickbooks: QuickBooks sells it, the catalog doesn't list it (add it).
   * other_barcode: the catalog has that QuickBooks item, with a different
   *   barcode than the one searched (report only: existing barcodes are left
   *   alone, owner 2026-11-30).
   * ly_barcode: an L&Y barcode (737879...) nobody has.
   */
  kind: 'quickbooks' | 'other_barcode' | 'ly_barcode'
  qb: QbItem | null
  /** The catalog SKU, for other_barcode. */
  catalogSku: string | null
}

/** A search that looks like a code: one word, has a digit, 5+ characters. */
export const looksLikeCode = (t: string) => t.length >= 5 && !/\s/.test(t) && /\d/.test(t)

/**
 * Pure: searched codes no catalog product has, that QuickBooks knows or that
 * are L&Y barcodes; most searched first. `catalogCodes` = every catalog SKU
 * and barcode (lower-cased); `catalogSkus` = SKU -> the catalog's SKU as written.
 */
export function missingCodeDemand(events: DemandEvent[], catalogCodes: ReadonlySet<string>, qbItems: QbItem[], catalogSkus: ReadonlyMap<string, string> = new Map()): MissingCodeRow[] {
  const qbBy = new Map<string, QbItem>()
  for (const i of qbItems) {
    for (const k of [i.sku, i.full_name, i.barcode]) if (k?.trim()) qbBy.set(k.trim().toLowerCase(), i)
  }
  const rows = new Map<string, MissingCodeRow>()
  for (const e of events) {
    const code = searchedTerm(e.term)
    if (!looksLikeCode(code) || catalogCodes.has(code)) continue
    const qb = qbBy.get(code) ?? null
    if (!qb && !LY_BARCODE.test(code)) continue
    const sku = qb ? catalogSkus.get(String(qb.sku || qb.full_name).trim().toLowerCase()) ?? null : null
    const kind: MissingCodeRow['kind'] = !qb ? 'ly_barcode' : sku ? 'other_barcode' : 'quickbooks'
    const r = rows.get(code) ?? { code, times: 0, lastSearched: e.created_at, kind, qb, catalogSku: sku }
    r.times++
    if (e.created_at > r.lastSearched) r.lastSearched = e.created_at
    rows.set(code, r)
  }
  return [...rows.values()].sort((a, b) => b.times - a.times || b.lastSearched.localeCompare(a.lastSearched))
}

/** Loads it for the page. Null when something can't be read (the section is then left out). */
export async function loadMissingCodeDemand(db: Db, events: DemandEvent[]): Promise<MissingCodeRow[] | null> {
  try {
    const products = await readAll<{ id: string; sku: string; barcode: string | null }>((a, b) => db.from('products').select('id, sku, barcode').order('id').range(a, b))
    const catalog = new Set<string>()
    for (const p of products) for (const k of [p.sku, p.barcode]) if (k?.trim()) catalog.add(k.trim().toLowerCase())
    const skus = new Map(products.filter((p) => p.sku?.trim()).map((p) => [p.sku.trim().toLowerCase(), p.sku.trim()]))
    const qb = await readAll<QbItem & { qb_item_list_id: string }>((a, b) =>
      db.from('qb_item_directory').select('qb_item_list_id, full_name, sku, barcode, sales_desc, is_active').order('qb_item_list_id').range(a, b))
    return missingCodeDemand(events, catalog, qb, skus)
  } catch (err) {
    console.error('[missing-search-codes]', err instanceof Error ? err.message : err)
    return null
  }
}
