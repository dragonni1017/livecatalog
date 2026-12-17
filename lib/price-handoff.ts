import * as XLSX from 'xlsx'
import type { getAdminClient } from '@/lib/supabase'
import { needsErplyPrice } from '@/lib/needs-pricing'
import { fetchQbItemsBySku, type QbDirectoryRow } from '@/lib/qb-item-directory'

type Db = ReturnType<typeof getAdminClient>

// "Download for pricing" on /admin/cleanup?issue=pricing: every active product
// with no price, as a spreadsheet for whoever sets prices (pricing is not the
// admin user's call). Replaces the one built by hand 2026-12-16
// (data/price-handoff-20261216.mts). Products with a photo come first: they
// show on the site as soon as they're priced. Read-only.

export interface HandoffProduct {
  sku: string
  name: string
  category: string
  hasPhoto: boolean
  casePieces: number | null
  barcode: string | null
}

export type HandoffRow = Record<string, string | number>

/** One spreadsheet row per product, photo first, then category and SKU. Pure. */
export function priceHandoffRows(products: HandoffProduct[], qbBySku: Map<string, QbDirectoryRow[]>): HandoffRow[] {
  return [...products]
    .sort((a, b) => Number(b.hasPhoto) - Number(a.hasPhoto) || a.category.localeCompare(b.category) || a.sku.localeCompare(b.sku))
    .map((p) => {
      const items = qbBySku.get(p.sku.toUpperCase()) ?? []
      const price = items.length ? Math.max(...items.map((i) => Number(i.sales_price) || 0)) : null
      return {
        SKU: p.sku,
        Name: p.name,
        Category: p.category,
        'Has photo': p.hasPhoto ? 'Yes: shows once priced' : 'No',
        'QuickBooks item': items.map((i) => i.full_name).join(' / ') || 'not in QuickBooks',
        'QuickBooks description': items.map((i) => i.sales_desc ?? '').filter(Boolean).join(' / '),
        'QuickBooks price now': price === null ? '' : price,
        'Pieces per case': p.casePieces ?? '',
        Barcode: p.barcode ?? '',
        'Case price per piece (fill in)': '',
      }
    })
}

const HOW_TO = [
  ['How to use'],
  ['Every active product with no price. Products with a photo are listed first: they show on the site as soon as they have a price.'],
  ['Enter the case price per piece on each QuickBooks item (the price a full case sells at, per piece).'],
  ['From that case price: Wholesale x1.2, Distribution Chain x1.1, Exclusive x1.5, retail x2.'],
  ['After the office Web Connector pulls the change, approve it on /admin/quickbooks-changes; the catalog updates and the product shows after the nightly sync.'],
]

/** The .xlsx file (two tabs). Pure. */
export function priceHandoffXlsx(rows: HandoffRow[]): Buffer {
  const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{ SKU: 'Nothing waiting for a price.' }])
  ws['!cols'] = [14, 44, 22, 22, 24, 44, 12, 10, 15, 18].map((wch) => ({ wch }))
  if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] }
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'Needs price')
  const how = XLSX.utils.aoa_to_sheet(HOW_TO)
  how['!cols'] = [{ wch: 120 }]
  XLSX.utils.book_append_sheet(wb, how, 'How to use')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

/** Active products with no price (same rule as the "Price in Erply" list), with their QuickBooks items. */
export async function loadPriceHandoff(db: Db): Promise<HandoffRow[]> {
  type P = { id: string; sku: string | null; name: string; is_active: boolean; price_cents: number | null; image_url: string | null; category_id: string | null; case_pieces: number | null; barcode: string | null }
  const products: P[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from('products')
      .select('id, sku, name, is_active, price_cents, image_url, category_id, case_pieces, barcode')
      .eq('is_active', true)
      .or('price_cents.lte.0,price_cents.is.null')
      .order('id')
      .range(from, from + 999)
    if (error) throw new Error(error.message)
    products.push(...((data ?? []) as P[]))
    if (!data || data.length < 1000) break
  }
  const unpriced = products.filter((p) => p.sku && needsErplyPrice({ sku: p.sku, is_active: p.is_active, manually_hidden: null, price_cents: p.price_cents }))
  const { data: cats } = await db.from('categories').select('id, name')
  const catName = new Map(((cats ?? []) as { id: string; name: string }[]).map((c) => [String(c.id), c.name]))
  const qb = await fetchQbItemsBySku(db, unpriced.map((p) => p.sku as string))
  return priceHandoffRows(
    unpriced.map((p) => ({
      sku: p.sku as string,
      name: p.name,
      category: catName.get(String(p.category_id)) ?? '',
      hasPhoto: !!p.image_url,
      casePieces: p.case_pieces,
      barcode: p.barcode,
    })),
    qb,
  )
}
