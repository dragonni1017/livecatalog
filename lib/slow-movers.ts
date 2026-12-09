// Slow-moving stock report (/admin/slow-movers): products with stock on hand
// that QuickBooks shows little or no sale of in the last 12 months, biggest
// stock value first. Read-only: hiding or discounting stays a person's call.
//
// Sales come from product_sales_stats (lib/sales-stats.ts, migration 0115).
// Before the first summary every product would look unsold, so the report
// says "no sales data yet" instead (built = false).

import type { getAdminClient } from '@/lib/supabase'
import { readPages } from '@/lib/paged'
import { departmentOf } from '@/lib/category-groups'

type Db = ReturnType<typeof getAdminClient>

/** Stock read from Erply's August connectivity test, not a real count. */
export const PLACEHOLDER_STOCK = 1000
/** New arrivals haven't had time to sell. */
export const NEW_PRODUCT_DAYS = 90
/** "Slow" = sold on this many invoices or fewer in 12 months (0 = no sales). */
export const SLOW_MAX_INVOICES = 2

export type SalesFilter = 'none' | 'slow' | 'both'
export type VisibilityFilter = 'all' | 'visible' | 'hidden'

export interface SlowFilters {
  sales: SalesFilter
  visibility: VisibilityFilter
  department: string
  /** Include products at exactly the placeholder stock. */
  placeholder: boolean
}

export const DEFAULT_FILTERS: SlowFilters = { sales: 'both', visibility: 'all', department: '', placeholder: false }

export function parseFilters(sp: Record<string, string | string[] | undefined>): SlowFilters {
  const one = (k: string) => (Array.isArray(sp[k]) ? sp[k]![0] : sp[k]) ?? ''
  const sales = one('sales')
  const visibility = one('show')
  return {
    sales: sales === 'none' || sales === 'slow' ? sales : 'both',
    visibility: visibility === 'visible' || visibility === 'hidden' ? visibility : 'all',
    department: one('dept').slice(0, 100),
    placeholder: one('placeholder') === '1',
  }
}

export function filterQuery(f: SlowFilters): string {
  const p = new URLSearchParams()
  if (f.sales !== 'both') p.set('sales', f.sales)
  if (f.visibility !== 'all') p.set('show', f.visibility)
  if (f.department) p.set('dept', f.department)
  if (f.placeholder) p.set('placeholder', '1')
  const s = p.toString()
  return s ? `?${s}` : ''
}

export interface ProductIn {
  id: string
  sku: string | null
  name: string
  stock_qty: number | null
  price_cents: number | null
  is_active: boolean
  manually_hidden: boolean
  created_at: string
  category_name: string | null
}
export interface StatIn { product_id: string; invoices_365d: number; last_sold: string | null }

export interface SlowRow {
  id: string
  sku: string
  name: string
  department: string
  stock: number
  priceCents: number
  valueCents: number
  invoices: number
  lastSold: string | null
  visibility: 'visible' | 'hidden' | 'inactive'
  placeholder: boolean
}

export interface SlowReport {
  rows: SlowRow[]
  /** Before filtering, for the counts at the top. */
  totals: { none: number; slow: number; valueCents: number; placeholderHidden: number }
  departments: string[]
}

/** The report from products and their 12-month sales. Pure. */
export function slowMovers(products: ProductIn[], stats: StatIn[], f: SlowFilters, now = new Date()): SlowReport {
  const byId = new Map(stats.map((s) => [s.product_id, s]))
  const newSince = new Date(now.getTime() - NEW_PRODUCT_DAYS * 864e5).toISOString()
  const all: SlowRow[] = []
  for (const p of products) {
    const stock = Number(p.stock_qty ?? 0)
    if (!(stock > 0) || p.created_at >= newSince) continue
    const s = byId.get(p.id)
    const invoices = s?.invoices_365d ?? 0
    if (invoices > SLOW_MAX_INVOICES) continue
    const price = Number(p.price_cents ?? 0)
    all.push({
      id: p.id,
      sku: p.sku ?? '',
      name: p.name,
      department: p.category_name ? departmentOf(p.category_name) : 'No category',
      stock,
      priceCents: price,
      valueCents: stock * price,
      invoices,
      lastSold: s?.last_sold ?? null,
      visibility: !p.is_active ? 'inactive' : p.manually_hidden ? 'hidden' : 'visible',
      placeholder: stock === PLACEHOLDER_STOCK,
    })
  }
  const real = all.filter((r) => !r.placeholder)
  const totals = {
    none: real.filter((r) => r.invoices === 0).length,
    slow: real.filter((r) => r.invoices > 0).length,
    valueCents: real.reduce((s, r) => s + r.valueCents, 0),
    placeholderHidden: f.placeholder ? 0 : all.length - real.length,
  }
  const departments = [...new Set(all.map((r) => r.department))].sort()
  const rows = all
    .filter((r) => f.placeholder || !r.placeholder)
    .filter((r) => (f.sales === 'none' ? r.invoices === 0 : f.sales === 'slow' ? r.invoices > 0 : true))
    .filter((r) => (f.visibility === 'visible' ? r.visibility === 'visible' : f.visibility === 'hidden' ? r.visibility !== 'visible' : true))
    .filter((r) => !f.department || r.department === f.department)
    .sort((a, b) => b.valueCents - a.valueCents || b.stock - a.stock || a.sku.localeCompare(b.sku))
  return { rows, totals, departments }
}

/** CSV of the rows, prices in dollars. */
export function slowCsv(rows: SlowRow[]): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const head = ['sku', 'name', 'department', 'stock', 'list_price', 'stock_value', 'invoices_12_months', 'last_sold', 'on_storefront', 'placeholder_stock']
  const lines = rows.map((r) =>
    [r.sku, r.name, r.department, String(r.stock), (r.priceCents / 100).toFixed(2), (r.valueCents / 100).toFixed(2), String(r.invoices), r.lastSold ?? '', r.visibility, r.placeholder ? 'yes' : ''].map(cell).join(','),
  )
  return [head.join(','), ...lines].join('\r\n') + '\r\n'
}

export interface SlowData {
  /** Sales summaries exist (0115 applied and rebuilt at least once). */
  built: boolean
  builtAt: string | null
  report: SlowReport
}

/** Products with stock and their sales summary. Throws only on a products read error. */
export async function loadSlowMovers(db: Db, f: SlowFilters, now = new Date()): Promise<SlowData> {
  const [products, stats] = await Promise.all([
    readPages<{ id: string; sku: string | null; name: string; stock_qty: number | null; price_cents: number | null; is_active: boolean; manually_hidden: boolean; created_at: string; category: { name: string } | { name: string }[] | null }>((a, b) =>
      db.from('products').select('id, sku, name, stock_qty, price_cents, is_active, manually_hidden, created_at, category:categories!products_category_id_fkey(name)').gt('stock_qty', 0).order('id').range(a, b),
    ),
    readPages<StatIn & { built_at: string }>((a, b) => db.from('product_sales_stats').select('product_id, invoices_365d, last_sold, built_at').order('product_id').range(a, b)),
  ])
  if (products.error) throw new Error(products.error.message ?? 'could not read products')
  const built = !stats.error && stats.rows.length > 0
  const builtAt = built ? stats.rows.reduce((m, r) => (r.built_at > m ? r.built_at : m), '') : null
  const list: ProductIn[] = products.rows.map((p) => {
    const c = Array.isArray(p.category) ? p.category[0] : p.category
    return { id: p.id, sku: p.sku, name: p.name, stock_qty: p.stock_qty, price_cents: p.price_cents, is_active: p.is_active, manually_hidden: p.manually_hidden, created_at: p.created_at, category_name: c?.name ?? null }
  })
  return { built, builtAt, report: built ? slowMovers(list, stats.rows, f, now) : { rows: [], totals: { none: 0, slow: 0, valueCents: 0, placeholderHidden: 0 }, departments: [] } }
}
