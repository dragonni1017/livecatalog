// SKU match report (/admin/sku-match): how well QuickBooks invoice lines
// (qb_invoice_lines, 0111) match catalog products by SKU, which limits every
// sales feature (Best Sellers, also ordered, Usually buys, Due to reorder,
// slow movers). Three lists, report only:
//   missing      sold in QuickBooks, no catalog product with that SKU
//   hidden       matched, but the product is hidden or inactive
//   suggestions  missing SKUs that match a product once case, spaces, dashes
//                and a unit suffix (-PK, -CS, ...) are ignored
// Matching is the same as lib/sales-stats.ts: trimmed, upper-cased SKU, a
// storefront product winning over a hidden duplicate.

import type { getAdminClient } from '@/lib/supabase'
import { readPages } from '@/lib/paged'

type Db = ReturnType<typeof getAdminClient>

export interface LineIn { customer_list_id: string; txn_id: string; txn_date: string; sku: string | null; item_full_name: string | null; amount_cents: number | null }
export interface ProductIn { id: string; sku: string | null; name: string; is_active: boolean; manually_hidden: boolean }

const exact = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()
const UNIT_SUFFIX = /(PK|CS|EA|BX|PC|PCS|DZ)$/
/** Loose key: letters and digits only, a trailing unit word dropped. Pure. */
export function looseSku(s: string | null | undefined): string {
  const k = exact(s).replace(/[^A-Z0-9]/g, '')
  const stripped = k.replace(UNIT_SUFFIX, '')
  return stripped.length >= 3 ? stripped : k
}

interface Sales { stores: Set<string>; invoices: Set<string>; amountCents: number; lastSold: string; fullName: string | null }

export interface MissingRow { sku: string; fullName: string | null; description: string | null; stores: number; invoices: number; amountCents: number; lastSold: string; suggestion: { productId: string; sku: string; name: string } | null }
export interface HiddenRow { productId: string; sku: string; name: string; visibility: 'hidden' | 'inactive'; stores: number; invoices: number; amountCents: number; lastSold: string }
export interface SkuMatchReport {
  totals: { lines: number; amountCents: number; matchedCents: number; matchedShare: number | null; missingSkus: number; hiddenProducts: number }
  missing: MissingRow[]
  hidden: HiddenRow[]
}

const byRank = <T extends { stores: number; invoices: number; amountCents: number }>(a: T, b: T) => b.stores - a.stores || b.invoices - a.invoices || b.amountCents - a.amountCents

/** The three lists from the lines and products. Descriptions are filled in later. Pure. */
export function skuMatchReport(lines: LineIn[], products: ProductIn[]): SkuMatchReport {
  const visible = (p: ProductIn) => p.is_active && !p.manually_hidden
  const ordered = [...products].sort((a, b) => Number(!visible(a)) - Number(!visible(b)))
  const bySku = new Map<string, ProductIn>()
  for (const p of ordered) { const k = exact(p.sku); if (k && !bySku.has(k)) bySku.set(k, p) }
  // Loose keys only count when they point at one product.
  const looseCount = new Map<string, number>()
  for (const p of products) { const k = looseSku(p.sku); if (k) looseCount.set(k, (looseCount.get(k) ?? 0) + 1) }
  const byLoose = new Map<string, ProductIn>()
  for (const p of ordered) { const k = looseSku(p.sku); if (k && looseCount.get(k) === 1) byLoose.set(k, p) }

  const unmatched = new Map<string, Sales>()
  const matched = new Map<string, Sales>()
  let amountCents = 0
  let matchedCents = 0
  const add = (m: Map<string, Sales>, key: string, l: LineIn) => {
    let s = m.get(key)
    if (!s) m.set(key, (s = { stores: new Set(), invoices: new Set(), amountCents: 0, lastSold: l.txn_date, fullName: l.item_full_name }))
    s.stores.add(l.customer_list_id)
    s.invoices.add(l.txn_id)
    s.amountCents += l.amount_cents ?? 0
    if (l.txn_date > s.lastSold) s.lastSold = l.txn_date
  }
  for (const l of lines) {
    const k = exact(l.sku)
    if (!k) continue
    const cents = l.amount_cents ?? 0
    amountCents += cents
    const p = bySku.get(k)
    if (p) {
      matchedCents += cents
      add(matched, p.id, l)
    } else {
      add(unmatched, k, l)
    }
  }

  const missing: MissingRow[] = [...unmatched.entries()]
    .map(([sku, s]) => {
      const sug = byLoose.get(looseSku(sku))
      return {
        sku,
        fullName: s.fullName,
        description: null,
        stores: s.stores.size,
        invoices: s.invoices.size,
        amountCents: s.amountCents,
        lastSold: s.lastSold,
        suggestion: sug ? { productId: sug.id, sku: sug.sku ?? '', name: sug.name } : null,
      }
    })
    .sort(byRank)

  const productById = new Map(products.map((p) => [p.id, p]))
  const hidden: HiddenRow[] = [...matched.entries()]
    .map(([id, s]) => ({ p: productById.get(id)!, s }))
    .filter(({ p }) => !visible(p))
    .map(({ p, s }) => ({
      productId: p.id,
      sku: p.sku ?? '',
      name: p.name,
      visibility: (p.is_active ? 'hidden' : 'inactive') as 'hidden' | 'inactive',
      stores: s.stores.size,
      invoices: s.invoices.size,
      amountCents: s.amountCents,
      lastSold: s.lastSold,
    }))
    .sort(byRank)

  return {
    totals: {
      lines: lines.length,
      amountCents,
      matchedCents,
      matchedShare: amountCents > 0 ? matchedCents / amountCents : null,
      missingSkus: missing.length,
      hiddenProducts: hidden.length,
    },
    missing,
    hidden,
  }
}

export type CsvPart = 'missing' | 'hidden' | 'suggestions'

/** CSV for one list (dollars, not cents). Pure. */
export function skuMatchCsv(r: SkuMatchReport, part: CsvPart): string {
  const cell = (v: string | number | null) => { const s = v === null ? '' : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const $ = (c: number) => (c / 100).toFixed(2)
  const rows: (string | number | null)[][] =
    part === 'hidden'
      ? [['sku', 'name', 'on_site', 'stores', 'invoices', 'invoiced', 'last_sold'], ...r.hidden.map((h) => [h.sku, h.name, h.visibility, h.stores, h.invoices, $(h.amountCents), h.lastSold])]
      : part === 'suggestions'
        ? [['quickbooks_sku', 'quickbooks_name', 'possible_catalog_sku', 'catalog_name', 'stores', 'invoices', 'invoiced'], ...r.missing.filter((m) => m.suggestion).map((m) => [m.sku, m.fullName, m.suggestion!.sku, m.suggestion!.name, m.stores, m.invoices, $(m.amountCents)])]
        : [['sku', 'quickbooks_name', 'description', 'stores', 'invoices', 'invoiced', 'last_sold', 'possible_catalog_sku'], ...r.missing.map((m) => [m.sku, m.fullName, m.description, m.stores, m.invoices, $(m.amountCents), m.lastSold, m.suggestion?.sku ?? null])]
  return rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n'
}

/** null = no invoice lines yet (or before 0111). Throws on a read error. */
export async function loadSkuMatch(db: Db): Promise<SkuMatchReport | null> {
  const [lines, products] = await Promise.all([
    readPages<LineIn>((a, b) => db.from('qb_invoice_lines').select('customer_list_id, txn_id, txn_date, sku, item_full_name, amount_cents').order('txn_id').order('line_no').range(a, b)),
    readPages<ProductIn>((a, b) => db.from('products').select('id, sku, name, is_active, manually_hidden').order('id').range(a, b)),
  ])
  if (lines.error) {
    if (lines.error.code === 'PGRST205' || lines.error.code === '42P01') return null
    throw new Error(lines.error.message ?? 'could not read invoice lines')
  }
  if (products.error) throw new Error(products.error.message ?? 'could not read products')
  if (lines.rows.length === 0) return null
  const report = skuMatchReport(lines.rows, products.rows)
  // QuickBooks' own description for the missing SKUs (item directory, 0050/0051).
  const want = report.missing.slice(0, 1000).map((m) => m.sku)
  const desc = new Map<string, string>()
  for (let i = 0; i < want.length; i += 200) {
    const { data } = await db.from('qb_item_directory').select('sku_norm, sales_desc').in('sku_norm', want.slice(i, i + 200))
    for (const d of (data ?? []) as { sku_norm: string; sales_desc: string | null }[]) if (d.sales_desc) desc.set(d.sku_norm, d.sales_desc)
  }
  for (const m of report.missing) m.description = desc.get(m.sku) ?? null
  return report
}
