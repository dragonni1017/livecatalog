// check-data-consistency.mts
// Run with: node scripts/check-data-consistency.mts [--no-images] [--examples=N]
//
// REPORT ONLY: reads the catalog database (and HEADs product photo URLs);
// writes nothing. Looks for things that go wrong quietly, where nothing
// errors and nobody notices until a customer does:
//   - storefront products with no (or a missing) category, $0, no photo, a
//     photo that doesn't load, negative stock, or the category link missing
//     from product_categories (category UPDATEs must write both; the trigger
//     is insert-only, docs/memory/project-photo-review-fixes-20261130.md);
//   - duplicate SKUs among active products, duplicate barcodes on the storefront;
//   - categories in the menu with nothing to show;
//   - orders marked converted but never keyed into QuickBooks or never taking
//     stock, and QuickBooks queue rows stuck or in error.
// Prints counts and a few example SKUs / order references; no customer data.

import { config } from 'dotenv'
import { createClient } from '@supabase/supabase-js'

config({ path: '.env.local', quiet: true })
const EXAMPLES = Number(process.argv.find((a) => a.startsWith('--examples='))?.slice(11) ?? 5)
const checkImages = !process.argv.includes('--no-images')
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

type Row = Record<string, unknown>
async function all(table: string, columns: string, filter?: (q: any) => any): Promise<Row[]> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: Row[] = []
  for (let from = 0; ; from += 1000) {
    let q = db.from(table).select(columns).range(from, from + 999)
    if (filter) q = filter(q)
    const { data, error } = await q
    if (error) throw new Error(`${table}: ${error.message}`)
    out.push(...((data ?? []) as unknown as Row[]))
    if (!data || data.length < 1000) break
  }
  return out
}

const problems: string[] = []
const ex = (xs: string[]) => (xs.length ? ` e.g. ${xs.slice(0, EXAMPLES).join(', ')}${xs.length > EXAMPLES ? ', …' : ''}` : '')
const flag = (bad: boolean, text: string) => { console.log(`  ${bad ? '✗' : '✓'} ${text}`); if (bad) problems.push(text) }

console.log(`Data consistency check, ${new Date().toISOString()}`)

// ── Products ─────────────────────────────────────────────────────────────────
const products = await all('products', 'id, sku, name, category_id, price_cents, image_url, barcode, stock_qty, is_active, manually_hidden', (q) => q.eq('is_active', true))
const categories = await all('categories', 'id, name, slug')
const links = await all('product_categories', 'product_id, category_id')
const catIds = new Set(categories.map((c) => String(c.id)))
const linkSet = new Set(links.map((l) => `${l.product_id}|${l.category_id}`))
const shown = products.filter((p) => !p.manually_hidden)
const sku = (p: Row) => String(p.sku)
console.log(`\nProducts: ${products.length} active, ${shown.length} on the storefront`)

const noCat = shown.filter((p) => !p.category_id)
flag(noCat.length > 0, `${noCat.length} storefront products have no category (only reachable by search)${ex(noCat.map(sku))}`)
const badCat = shown.filter((p) => p.category_id && !catIds.has(String(p.category_id)))
flag(badCat.length > 0, `${badCat.length} storefront products point at a category that doesn't exist${ex(badCat.map(sku))}`)
const noLink = shown.filter((p) => p.category_id && catIds.has(String(p.category_id)) && !linkSet.has(`${p.id}|${p.category_id}`))
flag(noLink.length > 0, `${noLink.length} storefront products whose category isn't in product_categories (category pages/filters can miss them)${ex(noLink.map(sku))}`)
const zero = shown.filter((p) => !(Number(p.price_cents) > 0))
flag(zero.length > 0, `${zero.length} storefront products at $0${ex(zero.map(sku))}`)
const noImg = shown.filter((p) => !p.image_url)
flag(noImg.length > 0, `${noImg.length} storefront products with no photo${ex(noImg.map(sku))}`)
const neg = products.filter((p) => Number(p.stock_qty) < 0)
flag(neg.length > 0, `${neg.length} active products with negative stock${ex(neg.map((p) => `${sku(p)} ${p.stock_qty}`))}`)

const bySku = new Map<string, string[]>()
for (const p of products) { const k = sku(p).trim().toUpperCase(); bySku.set(k, [...(bySku.get(k) ?? []), String(p.id)]) }
const dupSku = [...bySku.entries()].filter(([, ids]) => ids.length > 1)
flag(dupSku.length > 0, `${dupSku.length} SKUs used by more than one active product${ex(dupSku.map(([k, ids]) => `${k} (${ids.length})`))}`)
const byBarcode = new Map<string, string[]>()
for (const p of shown) if (p.barcode) { const k = String(p.barcode).trim(); byBarcode.set(k, [...(byBarcode.get(k) ?? []), sku(p)]) }
const dupBarcode = [...byBarcode.entries()].filter(([, s]) => s.length > 1)
flag(dupBarcode.length > 0, `${dupBarcode.length} barcodes on more than one storefront product${ex(dupBarcode.map(([b, s]) => `${b}: ${s.join('/')}`))}`)

const shownPerCat = new Map<string, number>()
for (const p of shown) if (p.category_id) shownPerCat.set(String(p.category_id), (shownPerCat.get(String(p.category_id)) ?? 0) + 1)
const emptyCats = categories.filter((c) => !shownPerCat.get(String(c.id)))
console.log(`  · ${emptyCats.length} of ${categories.length} categories have no storefront products${ex(emptyCats.map((c) => String(c.name)))}`)

if (checkImages) {
  const withImg = shown.filter((p) => p.image_url)
  const broken: string[] = []
  let i = 0
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (i < withImg.length) {
      const p = withImg[i++]
      // Two tries: with 16 at once, a slow CDN answer can time out once.
      let result = ''
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(String(p.image_url), { method: 'HEAD', signal: AbortSignal.timeout(15000) })
          result = r.ok ? '' : String(r.status)
        } catch {
          result = 'no answer'
        }
        if (!result) break
      }
      if (result) broken.push(`${sku(p)} (${result})`)
    }
  }))
  flag(broken.length > 0, `${broken.length} of ${withImg.length} storefront photos don't load${ex(broken)}`)
}

// ── Orders ───────────────────────────────────────────────────────────────────
console.log('\nOrders')
const orders = await all('order_requests', 'id, reference_code, status, created_at, entered_in_qb, stock_decremented_at, dismissed_at')
const daysAgo = (iso: unknown) => (Date.now() - Date.parse(String(iso))) / 86_400_000
const live = orders.filter((o) => !o.dismissed_at)
const convertedNotQb = live.filter((o) => o.status === 'converted' && !o.entered_in_qb && daysAgo(o.created_at) > 3)
flag(convertedNotQb.length > 0, `${convertedNotQb.length} converted orders older than 3 days not marked as entered in QuickBooks${ex(convertedNotQb.map((o) => String(o.reference_code)))}`)
// Converting takes stock off since 2026-08-21 (stock_decremented_at, migration
// 0037); orders before that never did, by design.
const STOCK_ON_CONVERT_SINCE = '2026-08-22'
const convertedNoStock = live.filter((o) => o.status === 'converted' && !o.stock_decremented_at && String(o.created_at) >= STOCK_ON_CONVERT_SINCE)
flag(convertedNoStock.length > 0, `${convertedNoStock.length} converted orders (since stock-taking began) that never took stock off the catalog${ex(convertedNoStock.map((o) => String(o.reference_code)))}`)
const testOrders = live.filter((o) => /TEST/i.test(String(o.reference_code)))
flag(testOrders.length > 0, `${testOrders.length} test orders still live (not dismissed) in production${ex(testOrders.map((o) => `${o.reference_code} (${o.status})`))}`)
const queue = await all('qb_sync_queue', 'id, order_id, status, created_at').catch(() => [] as Row[])
const qErr = queue.filter((q) => q.status === 'error')
const qStuck = queue.filter((q) => q.status === 'pending' && daysAgo(q.created_at) > 2)
const refOf = new Map(orders.map((o) => [String(o.id), String(o.reference_code)]))
flag(qErr.length > 0, `${qErr.length} QuickBooks queue rows in error${ex(qErr.map((q) => refOf.get(String(q.order_id)) ?? String(q.id)))}`)
flag(qStuck.length > 0, `${qStuck.length} QuickBooks queue rows pending for more than 2 days${ex(qStuck.map((q) => refOf.get(String(q.order_id)) ?? String(q.id)))}`)

console.log(`\nSummary: ${problems.length ? `${problems.length} problem(s), listed above with ✗.` : 'no problems found.'}`)
