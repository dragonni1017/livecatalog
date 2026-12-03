// build-hidden-products-list.ts
// Run with: node scripts/build-hidden-products-list.ts
//
// REPORT ONLY. Reads the catalog (and WooCommerce, GET only, if its keys are
// set) and writes data/hidden-products-<date>.xlsx + .html. Changes nothing.
//
// Every active product that's hidden from the storefront, sorted into what's
// still missing before it could be shown. "Ready" uses the exact rules of
// /admin/show-review (lib/woo-export.ts missingFor + lib/show-review.ts), so
// the two agree; the owner decides there, with Show / Keep hidden.
//
// About 1,100 priced products were hidden in bulk before per-product logging,
// and the reason isn't recorded (docs/memory/project-needs-pricing-tab-20261002:
// "priced + hidden" alone is NOT a signal to show). So this list doesn't say
// they should be shown; it adds what helps decide: stock, customer searches
// for the exact SKU/barcode, past quote requests, and whether ly-usa.com
// (WooCommerce) already publishes it.
//
// Requires in .env.local: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
// Optional: WOO_STORE_URL, WOO_CONSUMER_KEY, WOO_CONSUMER_SECRET.

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { createRequire } from 'module'
import { config } from 'dotenv'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')
config({ path: path.join(ROOT, '.env.local'), quiet: true })

const { getAdminClient } = await import('../lib/supabase.ts')
const { loadExportData } = await import('../lib/woo-export-load.ts')
const { missingFor } = await import('../lib/woo-export.ts')
const { hiddenSearchDemand, NO_RESULTS_PREFIX } = await import('../lib/hidden-search-demand.ts')
const { keptHidden, soldOutHidden, SHOW_REVIEW_KEEP, SHOW_REVIEW_REOPEN, HIDE_ACTION, VISIBILITY_ACTION } = await import('../lib/show-review.ts')
const { resolveCdnImage } = await import('../lib/image.ts')
const XLSX = createRequire(import.meta.url)('xlsx')

const db = getAdminClient()
const PAGE = 1000
// Erply holds a fake stock of exactly 1000 on ~1,900 SKUs (a 2026-08-17
// connectivity test, kept by decision: docs/memory/project-fake-stock-1000-hold).
// Shown as a placeholder here, and not counted as real stock.
const FAKE_STOCK = 1000
const realStock = (q: number | null) => (q ?? 0) > 0 && q !== FAKE_STOCK
const ADMIN = 'https://lyusa.app/admin/products?q='

async function pageAll<T>(q: (from: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (!data || data.length < PAGE) return out
  }
}

// ---- Catalog ----
const { products, categoryOf } = await loadExportData(db)
const hidden = products.filter((p) => p.is_active && p.manually_hidden)
const ids = hidden.map((p) => p.id)
console.log(`${hidden.length} active products are hidden`)

// Barcodes, for matching customer searches (same as /admin/zero-results#hidden).
const barcodes = new Map(
  (await pageAll<{ id: string; barcode: string | null }>((f) => db.from('products').select('id, barcode').eq('manually_hidden', true).order('id').range(f, f + PAGE - 1)))
    .map((r) => [r.id, r.barcode]),
)
const events = await pageAll<{ term: string; created_at: string }>((f) =>
  db.from('analytics_events').select('term, created_at').eq('type', 'search').like('term', `${NO_RESULTS_PREFIX}%`).order('created_at', { ascending: false }).range(f, f + PAGE - 1))
const demand = new Map(
  hiddenSearchDemand(events, hidden.map((p) => ({ id: p.id, sku: p.sku ?? '', name: p.name, barcode: barcodes.get(p.id) ?? null })))
    .map((d) => [d.product.id, d]),
)

// Show-review decisions and sold-out hides, as the Show these? page reads them.
const decisions: { entity_id: string | null; action: string; created_at: string; performed_by: string | null }[] = []
for (let i = 0; i < ids.length; i += 200) {
  const { data, error } = await db.from('audit_log').select('entity_id, action, created_at, performed_by')
    .in('action', [SHOW_REVIEW_KEEP, SHOW_REVIEW_REOPEN, HIDE_ACTION, VISIBILITY_ACTION]).in('entity_id', ids.slice(i, i + 200))
  if (error) throw error
  decisions.push(...(data ?? []))
}
const kept = keptHidden(decisions)
const soldOutHide = soldOutHidden(decisions)

// Past quote requests per product.
const ordered = new Map<string, { orders: Set<string>; qty: number }>()
for (const r of await pageAll<{ order_id: string; product_id: string | null; qty: number }>((f) => db.from('order_items').select('order_id, product_id, qty').range(f, f + PAGE - 1))) {
  if (!r.product_id) continue
  const o = ordered.get(r.product_id) ?? { orders: new Set<string>(), qty: 0 }
  o.orders.add(r.order_id)
  o.qty += r.qty ?? 0
  ordered.set(r.product_id, o)
}

// ---- WooCommerce (optional) ----
const wooStatus = new Map<string, string>()
if (process.env.WOO_STORE_URL && process.env.WOO_CONSUMER_KEY && process.env.WOO_CONSUMER_SECRET) {
  const raw = process.env.WOO_STORE_URL
  const base = (/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).replace(/\/+$/, '')
  const auth = 'Basic ' + Buffer.from(`${process.env.WOO_CONSUMER_KEY}:${process.env.WOO_CONSUMER_SECRET}`).toString('base64')
  for (let page = 1; ; page++) {
    const res = await fetch(`${base}/wp-json/wc/v3/products?per_page=100&page=${page}&status=any&_fields=sku,status`, { headers: { Authorization: auth } })
    if (!res.ok) { console.log(`WooCommerce: HTTP ${res.status}, skipping that column`); break }
    const batch = (await res.json()) as { sku: string; status: string }[]
    for (const w of batch) if (w.sku) wooStatus.set(w.sku.trim().toLowerCase(), w.status)
    if (!batch.length || page >= Number(res.headers.get('x-wp-totalpages') ?? 1)) break
  }
  console.log(`WooCommerce: ${wooStatus.size} products read`)
} else console.log('WooCommerce keys not set: skipping the ly-usa.com column')

// ---- Sort into buckets ----
type Bucket = 'ready' | 'needs text' | 'needs photo' | 'needs price' | 'kept hidden'
const BUCKETS: { key: Bucket; sheet: string; what: string }[] = [
  { key: 'ready', sheet: '1 Ready - owner decides', what: 'Has a photo, price, category and description. Only the decision to show it is left (the same list as Show these?).' },
  { key: 'needs text', sheet: '2 Needs description-category', what: 'Has a photo and price; missing a description or a category.' },
  { key: 'needs photo', sheet: '3 Needs photo', what: 'Priced, but no usable photo. Shoot it from the Photo shot list. Almost all have real stock on the shelf.' },
  { key: 'needs price', sheet: '4 Needs price', what: 'No price yet. Prices are entered in Erply, not here.' },
  { key: 'kept hidden', sheet: '5 Kept hidden or sold out', what: 'Already decided: kept hidden on Show these?, or hidden as sold out and still out of stock.' },
]

interface Row { p: (typeof hidden)[number]; bucket: Bucket; missing: string[]; category: string; searches: number; lastSearched: string; orders: number; qtyOrdered: number; woo: string }
const rows: Row[] = hidden.map((p) => {
  const category = categoryOf(p)
  const missing = missingFor(p, category).filter((m) => m !== 'hidden on purpose')
  const soldOut = soldOutHide.has(p.id) && (p.stock_qty ?? 0) <= 0
  const bucket: Bucket = missing.includes('price') ? 'needs price'
    : missing.includes('photo') ? 'needs photo'
    : missing.length ? 'needs text'
    : kept.has(p.id) || soldOut ? 'kept hidden'
    : 'ready'
  const d = demand.get(p.id)
  const o = ordered.get(p.id)
  return {
    p, bucket, missing, category: category ?? '(none)',
    searches: d?.times ?? 0, lastSearched: d?.lastSearched?.slice(0, 10) ?? '',
    orders: o?.orders.size ?? 0, qtyOrdered: o?.qty ?? 0,
    woo: wooStatus.get((p.sku ?? '').trim().toLowerCase()) ?? (wooStatus.size ? 'not on ly-usa.com' : ''),
  }
})
// Most worth a look first: searched, then ordered before, then real stock.
const stockRank = (q: number | null) => (realStock(q) ? (q ?? 0) : 0)
rows.sort((a, b) => b.searches - a.searches || b.orders - a.orders || stockRank(b.p.stock_qty) - stockRank(a.p.stock_qty) || (a.p.sku ?? '').localeCompare(b.p.sku ?? ''))

const count = (k: Bucket) => rows.filter((r) => r.bucket === k).length
console.log('')
for (const b of BUCKETS) console.log(`  ${b.sheet.padEnd(32)} ${count(b.key)}`)
const ready = rows.filter((r) => r.bucket === 'ready')
console.log(`\nReady: ${ready.filter((r) => realStock(r.p.stock_qty)).length} with a real stock count (${ready.filter((r) => r.p.stock_qty === FAKE_STOCK).length} show the placeholder 1000), ${ready.filter((r) => r.searches).length} searched for by customers, ${ready.filter((r) => r.orders).length} requested in a past quote` +
  (wooStatus.size ? `, ${ready.filter((r) => r.woo === 'publish').length} already published on ly-usa.com` : ''))

// ---- Write ----
const date = new Date().toISOString().slice(0, 10)
const money = (c: number | null) => (c ? Number((c / 100).toFixed(2)) : '')
const sheetRows = (list: Row[], decide: boolean) => list.map((r) => ({
  SKU: r.p.sku ?? '',
  Name: r.p.name,
  Category: r.category,
  ...(decide ? {} : { Missing: r.missing.join(', ') }),
  Price: money(r.p.price_cents),
  Stock: r.p.stock_qty ?? 0,
  'Stock note': r.p.stock_qty === FAKE_STOCK ? 'placeholder, not a real count' : '',
  'Customer searches': r.searches || '',
  'Last searched': r.lastSearched,
  'Past quotes': r.orders || '',
  'Qty requested': r.qtyOrdered || '',
  ...(wooStatus.size ? { 'On ly-usa.com': r.woo === 'publish' ? 'published' : r.woo } : {}),
  ...(decide ? { Photo: '', 'Show? (Y/N)': '', Notes: '' } : {}),
  'Admin link': ADMIN + encodeURIComponent(r.p.sku ?? ''),
  _img: r.p.image_url ?? '',
}))

const wb = XLSX.utils.book_new()
const summary: Record<string, string | number>[] = [
  ...BUCKETS.map((b) => ({ List: b.sheet, Products: count(b.key), 'Real stock > 0': rows.filter((r) => r.bucket === b.key && realStock(r.p.stock_qty)).length, 'Placeholder 1000': rows.filter((r) => r.bucket === b.key && r.p.stock_qty === FAKE_STOCK).length, 'What it means': b.what })),
  { List: 'Total hidden (active)', Products: rows.length, 'Real stock > 0': rows.filter((r) => realStock(r.p.stock_qty)).length, 'Placeholder 1000': rows.filter((r) => r.p.stock_qty === FAKE_STOCK).length, 'What it means': `Visible on lyusa.app now: ${products.filter((p) => p.is_active && !p.manually_hidden).length}` },
]
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summary), 'Summary')

// Ready, by category: lets the owner decide a whole category at a time.
const byCat = new Map<string, Row[]>()
for (const r of ready) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r])
XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([...byCat].sort((a, b) => b[1].length - a[1].length).map(([cat, list]) => ({
  Category: cat, 'Ready to show': list.length, 'Real stock > 0': list.filter((r) => realStock(r.p.stock_qty)).length,
  'Searched for': list.filter((r) => r.searches).length, 'In past quotes': list.filter((r) => r.orders).length,
  ...(wooStatus.size ? { 'Published on ly-usa.com': list.filter((r) => r.woo === 'publish').length } : {}),
}))), 'Ready by category')

for (const b of BUCKETS) {
  const decide = b.key === 'ready'
  const data = sheetRows(rows.filter((r) => r.bucket === b.key), decide)
  const ws = XLSX.utils.json_to_sheet(data.length ? data.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== '_img'))) : [{ SKU: 'None' }])
  if (decide && data.length) {
    // =IMAGE() shows the photo in the cell in Excel 365 / Excel for the web.
    const col = Object.keys(data[0]).indexOf('Photo')
    data.forEach((r, i) => { if (r._img) ws[XLSX.utils.encode_cell({ r: i + 1, c: col })] = { t: 'str', f: `IMAGE("${resolveCdnImage(r._img, 200)}")` } })
    ws['!rows'] = [{}, ...data.map(() => ({ hpt: 60 }))]
  }
  XLSX.utils.book_append_sheet(wb, ws, b.sheet)
}
const xlsxPath = path.join(ROOT, 'data', `hidden-products-${date}.xlsx`)
XLSX.writeFile(wb, xlsxPath)

// Contact sheet of the ready list, by category, for deciding by eye.
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const html = `<!doctype html><meta charset="utf-8"><title>Hidden products ready to show ${date}</title>
<style>body{font:14px system-ui;margin:20px}h2{margin-top:28px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
.c{border:1px solid #ccc;border-radius:6px;padding:6px;font-size:12px}.c img{width:100%;height:160px;object-fit:contain;background:#f6f6f6}
.t{color:#555}.h{color:#b45309;font-weight:600}a{color:#036}</style>
<h1>Hidden products ready to show: ${ready.length} (${date})</h1>
<p>Each has a photo, price, category and description but is hidden from lyusa.app. Decide on <b>Admin → Show these?</b> (Show / Keep hidden).
Orange = customers searched for it or requested it before. Grouped by category, most searched first.</p>
${[...byCat].sort((a, b) => b[1].length - a[1].length).map(([cat, list]) => `<h2>${esc(cat)} (${list.length})</h2><div class="g">${list.map((r) => `<div class="c">
<img loading="lazy" src="${esc(resolveCdnImage(r.p.image_url, 300) ?? '')}"><div><a href="${esc(ADMIN + encodeURIComponent(r.p.sku ?? ''))}" target="_blank"><b>${esc(r.p.sku ?? '')}</b></a> ${esc(r.p.name)}</div>
<div class="t">$${((r.p.price_cents ?? 0) / 100).toFixed(2)} · ${r.p.stock_qty === FAKE_STOCK ? 'stock unknown (1000 placeholder)' : `stock ${r.p.stock_qty ?? 0}`}${r.woo === 'publish' ? ' · on ly-usa.com' : ''}</div>
${r.searches || r.orders ? `<div class="h">${[r.searches ? `searched ${r.searches}×` : '', r.orders ? `in ${r.orders} past quote${r.orders > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')}</div>` : ''}</div>`).join('')}</div>`).join('\n')}`
const htmlPath = path.join(ROOT, 'data', `hidden-products-${date}.html`)
fs.writeFileSync(htmlPath, html)
console.log(`\nWrote ${path.relative(ROOT, xlsxPath)} and ${path.relative(ROOT, htmlPath)}`)
