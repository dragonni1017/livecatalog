// Erply readiness check: "is Erply ready to run the business on?" in one
// read-only pass. Shared by scripts/check-erply-readiness.mts, the weekly
// cron (app/api/cron/erply-readiness) and Run now on /admin/erply-readiness.
// Writes nothing to Erply or the catalog; the cron and the button record the
// report in job_runs (migration 0089).
//
// Price model checked (since 2026-12-01, docs/memory/project-case-price-tiers-20261201.md):
// Erply product price = CASE price; one PRODUCT row per product on each price
// list: Retail (8) = case x2 up to the quarter, Wholesale (7) x1.2,
// Distribution-Chain (9) x1.1, Exclusive (10) x1.5, up to the nickel.
//
// Relative imports with .ts on purpose: the script runs under plain node.

import { getErplyProducts, getErplyStock, getErplyCustomerDirectory, getErplyCustomerGroups, ERPLY_TIER_PRICE_LISTS, ERPLY_RETAIL_PRICE_LIST } from './erply.ts'
import { caseTierUnitCents, retailFromCaseCents } from './order-rules.ts'

type Rec = Record<string, unknown>
/** The Supabase client, typed loosely so the plain-node script can pass its own. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export interface ReadinessProblem {
  key: string
  text: string
}

export interface ReadinessReport {
  checkedAt: string
  problems: ReadinessProblem[]
  notes: string[]
  /** The full report as printed, one line each. */
  lines: string[]
}

const money = (c: number) => `$${(c / 100).toFixed(2)}`

/** Erply warehouse ids in use: ERPLY_ACTIVE_WAREHOUSES ("1,2"), default warehouse 1 only. */
export function activeWarehouses(env: string | undefined): Set<number> {
  const ids = String(env ?? '').split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0)
  return new Set(ids.length ? ids : [1])
}

export async function runErplyReadiness(db: Db, opts: { examples?: number } = {}): Promise<ReadinessReport> {
  const EXAMPLES = opts.examples ?? 5
  const cc = process.env.ERPLY_CLIENT_CODE
  if (!cc || !process.env.ERPLY_USERNAME || !process.env.ERPLY_PASSWORD) throw new Error('ERPLY_CLIENT_CODE / USERNAME / PASSWORD not set')
  const url = `https://${cc}.erply.com/api/`
  async function call(params: Record<string, string>): Promise<{ status: Rec; records: Rec[] }> {
    const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ clientCode: cc!, ...params }) })
    if (!res.ok) throw new Error(`Erply HTTP ${res.status} on ${params.request}`)
    const json = await res.json() as { status: Rec; records?: Rec[] }
    if (json.status?.responseStatus === 'error') throw new Error(`Erply ${json.status.errorCode} on ${params.request}${json.status.errorField ? ` (${json.status.errorField})` : ''}`)
    return { status: json.status, records: json.records ?? [] }
  }
  const login = await call({ request: 'verifyUser', username: process.env.ERPLY_USERNAME!, password: process.env.ERPLY_PASSWORD! })
  const sessionKey = String(login.records[0]?.sessionKey ?? '')
  const req = (request: string, p: Record<string, string> = {}) => call({ request, sessionKey, ...p })
  async function all(request: string, p: Record<string, string> = {}, pageSize = 1000): Promise<Rec[]> {
    const out: Rec[] = []
    for (let page = 1; ; page++) {
      const r = await req(request, { ...p, recordsOnPage: String(pageSize), pageNo: String(page) })
      out.push(...r.records)
      if (r.records.length === 0 || out.length >= Number(r.status.recordsTotal ?? 0)) break
    }
    return out
  }

  const report: ReadinessReport = { checkedAt: new Date().toISOString(), problems: [], notes: [], lines: [] }
  const line = (s = '') => report.lines.push(s)
  const ex = (xs: string[]) => (xs.length ? ` e.g. ${xs.slice(0, EXAMPLES).join(', ')}${xs.length > EXAMPLES ? ', …' : ''}` : '')
  const flag = (key: string, bad: boolean, text: string) => { line(`  ${bad ? '✗' : '✓'} ${text}`); if (bad) report.problems.push({ key, text }) }

  line(`Erply readiness check, ${report.checkedAt}, account ${cc}`)
  line('API login: ok')

  // ── 1. Account setup ───────────────────────────────────────────────────────
  line('')
  line('1. Account setup')
  const warehouses = await req('getWarehouses')
  line(`  Warehouses/locations: ${warehouses.records.map((w) => `${w.warehouseID} ${w.name}`).join('; ') || 'none'}`)
  const pos = await req('getPointsOfSale')
  const groups = await getErplyCustomerGroups()
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  line(`  Registers (points of sale): ${pos.records.length}`)
  const defaultIds = [...new Set(pos.records.map((p) => Number(p.defaultCustomerID ?? 0)).filter(Boolean))]
  const defaults = defaultIds.length ? (await req('getCustomers', { customerIDs: defaultIds.join(','), recordsOnPage: '100' })).records : []
  for (const p of pos.records) {
    const d = defaults.find((c) => Number(c.customerID) === Number(p.defaultCustomerID))
    const g = d ? groupName.get(Number(d.groupID)) ?? `group ${d.groupID}` : null
    line(`    - ${p.pointOfSaleID} "${p.name}" (warehouse ${p.warehouseID}): walk-in customer ${p.defaultCustomerID || 'none'}${g ? `, group ${g}` : ''}`)
    if (!p.defaultCustomerID) report.notes.push(`Register "${p.name}" has no default (walk-in) customer`)
    else if (g && g !== 'Retail') report.notes.push(`Register "${p.name}" starts every sale as a ${g} customer, so walk-ins get ${g} prices, not retail`)
  }
  const vat = await req('getVatRates')
  const activeVat = vat.records.filter((v) => String(v.active ?? '1') === '1')
  line(`  VAT/tax rates: ${activeVat.map((v) => `${v.name} ${v.rate}%`).join('; ') || 'none'}`)
  if (!activeVat.some((v) => Number(v.rate) > 0)) report.notes.push('Erply has no sales-tax rate above 0%, so register sales to non-resellers collect no sales tax (docs/SALES-TAX-PLAN.md)')
  const pay = await req('getPaymentTypes').catch(() => null)
  if (pay) line(`  Payment types: ${pay.records.map((t) => t.name).join(', ') || 'none'}`)

  // ── 2. Products ────────────────────────────────────────────────────────────
  line('')
  line('2. Products')
  const products = (await getErplyProducts()).filter((p) => p.isActive)
  const raw = await all('getProducts', { active: '1' })
  const idBySku = new Map(raw.map((r) => [String(r.code ?? '').trim().toUpperCase(), Number(r.productID)]))
  line(`  Active products: ${products.length}`)
  const noCase = products.filter((p) => !p.caseCents)
  flag('unpriced', noCase.length > 0, `${noCase.length} active products have no price in Erply (can't be sold at the register)${ex(noCase.map((p) => p.sku))}`)
  const noBarcode = products.filter((p) => !p.barcode)
  flag('no_barcode', noBarcode.length > 0, `${noBarcode.length} active products have no barcode (can't be scanned)${ex(noBarcode.map((p) => p.sku))}`)
  const byBarcode = new Map<string, string[]>()
  for (const p of products) if (p.barcode) byBarcode.set(p.barcode, [...(byBarcode.get(p.barcode) ?? []), p.sku])
  const dupes = [...byBarcode.entries()].filter(([, s]) => s.length > 1)
  flag('duplicate_barcodes', dupes.length > 0, `${dupes.length} barcodes are on more than one active product (a scan picks one)${ex(dupes.map(([b, s]) => `${b}: ${s.join('/')}`))}`)

  // ── 3. Price lists ─────────────────────────────────────────────────────────
  line('')
  line('3. Price lists (one PRODUCT row per priced product)')
  const { data: tierRows } = await db.from('price_tiers').select('code, case_multiplier, active')
  const mult: Record<string, number> = {}
  for (const t of (tierRows ?? []) as { code: string; case_multiplier: number | null; active: boolean }[]) if (t.active && Number(t.case_multiplier) > 0) mult[t.code] = Number(t.case_multiplier)
  const lists: [string, number, (caseCents: number) => number][] = [
    ['Retail', ERPLY_RETAIL_PRICE_LIST, (c) => retailFromCaseCents(c)],
    ...Object.entries(ERPLY_TIER_PRICE_LISTS).filter(([code]) => mult[code]).map(([code, id]) => [code, id, (c: number) => caseTierUnitCents(c, mult[code])] as [string, number, (c: number) => number]),
  ]
  const priced = products.filter((p) => p.caseCents)
  for (const [label, listId, expected] of lists) {
    const rows = await all('getProductsInPriceList', { priceListID: String(listId) })
    const priceById = new Map(rows.map((r) => [Number(r.productID), Math.round(Number(r.price) * 100)]))
    const missing: string[] = [], wrong: string[] = []
    for (const p of priced) {
      const id = idBySku.get(p.sku.toUpperCase())
      const have = id ? priceById.get(id) : undefined
      const want = expected(p.caseCents!)
      if (have == null) missing.push(p.sku)
      else if (Math.abs(have - want) > 1) wrong.push(`${p.sku} ${money(have)} vs ${money(want)}`)
    }
    flag(`price_list_${listId}`, missing.length + wrong.length > 0, `${label} (list ${listId}): ${rows.length} rows; ${missing.length} priced products missing${ex(missing)}; ${wrong.length} at a different price than the rule${ex(wrong)}`)
  }

  // ── 4. Stock ───────────────────────────────────────────────────────────────
  line('')
  line('4. Stock')
  const fake = products.filter((p) => p.stockQty === 1000)
  const neg = products.filter((p) => p.stockQty < 0)
  const zero = products.filter((p) => p.stockQty === 0)
  flag('fake_stock', fake.length > 0, `${fake.length} of ${products.length} active products read exactly 1000, the August connectivity test (left alone by decision; not a real count)`)
  flag('negative_stock', neg.length > 0, `${neg.length} products below zero${ex(neg.map((p) => `${p.sku} ${p.stockQty}`))}`)
  line(`  · warehouse 1: ${zero.length} at zero, ${products.length - fake.length - neg.length - zero.length} with a real-looking count`)
  const activeSkus = new Set(products.map((p) => p.sku.toUpperCase()))
  // Only warehouses in use count (activeWarehouses); others get an info line.
  // As of 2026-12-03 only warehouse 1 is used; Store LA (2) is not.
  const inUse = activeWarehouses(process.env.ERPLY_ACTIVE_WAREHOUSES)
  for (const w of warehouses.records.map((r) => Number(r.warehouseID)).filter((id) => id !== 1)) {
    const rows = (await getErplyStock(w)).filter((r) => activeSkus.has(String(r.sku).toUpperCase()))
    const inStock = rows.filter((r) => Number(r.stockQty) > 0).length
    const name = warehouses.records.find((r) => Number(r.warehouseID) === w)?.name
    if (inUse.has(w)) flag(`warehouse_${w}_empty`, inStock === 0, `warehouse ${w} (${name}): ${inStock} products in stock, so its registers show everything as out of stock`)
    else line(`  · warehouse ${w} (${name}): not in use (ERPLY_ACTIVE_WAREHOUSES), ${inStock} products in stock`)
  }

  // ── 5. Customers ───────────────────────────────────────────────────────────
  line('')
  line('5. Customers')
  const customers = await getErplyCustomerDirectory()
  const perGroup = new Map<string, number>()
  for (const c of customers) { const g = groupName.get(c.groupID) ?? `group ${c.groupID}`; perGroup.set(g, (perGroup.get(g) ?? 0) + 1) }
  line(`  ${customers.length} customers: ${[...perGroup.entries()].sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${n}`).join(', ')}`)
  const wholesaleShare = (perGroup.get('Wholesale') ?? 0) / Math.max(1, customers.length)
  flag('tiers_unpicked', wholesaleShare > 0.9, `${Math.round(wholesaleShare * 100)}% of customers are in Wholesale; tiers not picked yet (/admin/customer-tiers)`)
  line(`  · ${customers.filter((c) => !c.email).length} have no email, ${customers.filter((c) => /[;,]/.test(c.email ?? '')).length} hold several addresses in one field`)

  // ── 6. Catalog vs Erply ────────────────────────────────────────────────────
  line('')
  line('6. Catalog (lyusa.app) vs Erply')
  const catalog: { sku: string; price_cents: number; case_price_cents: number | null; manually_hidden: boolean }[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('products').select('sku, price_cents, case_price_cents, manually_hidden').eq('is_active', true).order('id').range(from, from + 999)
    if (error) throw new Error(error.message)
    catalog.push(...(data ?? []))
    if (!data || data.length < 1000) break
  }
  const erplyBySku = new Map(products.map((p) => [p.sku.toUpperCase(), p]))
  const notInErply = catalog.filter((c) => !erplyBySku.has(String(c.sku).toUpperCase()))
  const shownNotInErply = notInErply.filter((c) => !c.manually_hidden)
  flag('shown_not_in_erply', shownNotInErply.length > 0, `${shownNotInErply.length} products shown on lyusa.app aren't active in Erply (orders for them can't be rung up)${ex(shownNotInErply.map((c) => c.sku))}`)
  line(`  · ${notInErply.length - shownNotInErply.length} hidden catalog products not active in Erply`)
  const catSkus = new Set(catalog.map((c) => String(c.sku).toUpperCase()))
  const notInCatalog = products.filter((p) => !catSkus.has(p.sku.toUpperCase()))
  line(`  · ${notInCatalog.length} active Erply products not in the catalog${ex(notInCatalog.map((p) => p.sku))}`)
  const caseDiff = catalog.filter((c) => { const e = erplyBySku.get(String(c.sku).toUpperCase()); return e && e.caseCents && c.case_price_cents !== e.caseCents })
  flag('case_price_diff', caseDiff.length > 0, `${caseDiff.length} products where lyusa.app's case price differs from Erply's${ex(caseDiff.map((c) => `${c.sku} ${money(c.case_price_cents ?? 0)} vs ${money(erplyBySku.get(String(c.sku).toUpperCase())!.caseCents!)}`))}`)
  const retailDiff = catalog.filter((c) => { const e = erplyBySku.get(String(c.sku).toUpperCase()); return e && e.caseCents && c.price_cents !== Math.round(e.price * 100) })
  flag('held_price_diff', retailDiff.length > 0, `${retailDiff.length} products where lyusa.app's retail differs from Erply's rule (a held catalog price, products.held_price_cents: the register charges the rule)${ex(retailDiff.map((c) => c.sku))}`)

  line('')
  line('Summary')
  line(report.problems.length ? `  ${report.problems.length} problem(s), listed above with ✗.` : '  No problems found.')
  for (const n of report.notes) line(`  ! ${n}`)
  return report
}

/**
 * Problems that mean the integration itself broke, not known data work: a
 * price list out of step with the rules, lyusa.app disagreeing with Erply,
 * duplicate barcodes, stock below zero. These turn the Background jobs panel
 * red. The rest (unpriced, no barcode, an empty warehouse, the fake 1000,
 * unpicked tiers, held prices) are listed on /admin/erply-readiness as work
 * to do, without a red light every week.
 */
export function isIntegrationProblem(key: string): boolean {
  return key.startsWith('price_list_') || ['shown_not_in_erply', 'case_price_diff', 'duplicate_barcodes', 'negative_stock'].includes(key)
}

export function integrationProblems(report: Pick<ReadinessReport, 'problems'>): ReadinessProblem[] {
  return report.problems.filter((p) => isIntegrationProblem(p.key))
}
