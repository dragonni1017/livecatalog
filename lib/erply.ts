/**
 * Erply API client
 *
 * Stub mode: runs when ERPLY_CLIENT_CODE is not set — returns sample data so
 * the cron and sync routes work end-to-end before credentials are available.
 *
 * Real mode: ERPLY_CLIENT_CODE, ERPLY_USERNAME, ERPLY_PASSWORD are set in Vercel
 * production (since ~2026-09-23). Keep the stub guards: they let local and CI
 * runs (any environment without credentials) work without calling Erply.
 */

// Literal ".ts": this module is also loaded by scripts/fix-product-names.ts
// (via lib/product-name-fix.ts) under Node's native type stripping, which
// resolves imports at runtime and needs the real extension. See tsconfig's
// allowImportingTsExtensions.
import { DEFAULT_TIER, type ErplyTier } from './tier-mapping.ts'
import { retailFromCaseCents } from './order-rules.ts'

// ── Erply API response shapes ─────────────────────────────────────────────────

interface ErplyStatus {
  request: string
  responseStatus: 'ok' | 'error'
  errorCode?: number
  errorField?: string
  recordsTotal?: number
}

interface ErplyResponse<T> {
  status: ErplyStatus
  records: T[]
}

/** Shape of one product record returned by Erply's getProducts call */
interface ErplyProduct {
  productID: number
  code: string        // primary SKU / item code
  code2: string       // alternate code
  name: string
  price: number       // default selling price (incl. tax if applicable)
  netPrice: number    // selling price before tax
  groupID: number
  groupName: string   // maps to our category.name
  description: string
  active: 0 | 1
  // Erply's documented `images` array has no `isPrimary` flag -- fields are
  // pictureID, name, thumbURL, smallURL, largeURL, fullURL, external,
  // hostingProvider, hash, tenant. Also gated: empty/absent entirely unless
  // Erply support has enabled image API access for the account.
  images: Array<{ largeURL: string; fullURL: string }>
  /**
   * Included when getStockInfo=1 is passed. NOT a flat amountInStock field --
   * Erply returns a per-warehouse dictionary keyed by warehouse ID. Confirmed
   * live: this account has warehouse 1 "L&Y USA" and warehouse 2 "Store LA".
   */
  // totalInStock is a decimal STRING ("6000.000000") when the product has a
  // stock record at that warehouse, and a plain number 0 when it has none.
  // Read it through erplyQty(), never directly.
  warehouses?: Record<string, { warehouseID: number; totalInStock: number | string; reserved: number | string }>
}

/**
 * Erply's stock figure as a number. The API sends "6000.000000", which used
 * as a number compares unequal to 6000, concatenates under +, and is refused
 * by an integer column ("invalid input syntax for type integer"): every
 * receiving apply's per-line write-back failed that way from 2026-09-23 to
 * 2026-10-22, and the nightly drift check flagged all 2,193 counted SKUs.
 */
export function erplyQty(raw: number | string | null | undefined): number {
  const n = Number(raw ?? 0)
  return Number.isFinite(n) ? Math.round(n) : 0
}

// Erply's product price is the CASE price (user, 2026-12-02; it was retail
// from 2026-08-04 to 12-02). ly-usa.com stores what Erply sends and its
// "LA USA — Dynamic Tier Pricing" must-use plugin shows it x2.4, so Erply has
// to hold the case price for ly-usa.com to be right. The tiers live on
// Erply's price lists (Retail 8 = case x2, Wholesale 7, Distribution-Chain 9,
// Exclusive 10; docs/memory/project-case-price-tiers-20261201.md). The catalog
// takes the case price from here and shows retail = case x2 up to the quarter.
export function erplyPrices(erplyPrice: number): { price: number; caseCents: number | null } {
  const caseCents = Math.round(Number(erplyPrice) * 100)
  if (!(caseCents > 0)) return { price: 0, caseCents: null }
  return { price: retailFromCaseCents(caseCents) / 100, caseCents }
}

// ── Normalized type used by the sync route ────────────────────────────────────

export interface ErplySyncProduct {
  sku: string
  barcode: string | null
  name: string
  /** Retail, dollars: case x2 up to the quarter (erplyPrices). */
  price: number
  /** Erply's own product price = the CASE price, in cents; null when Erply has none. */
  caseCents: number | null
  categoryName: string
  description: string
  imageUrl: string | null
  stockQty: number
  isActive: boolean
}

/**
 * products.price_cents for a normalized Erply product -- the conversion both
 * sync routes and /admin/api/cleanup/pull-prices use, so the "pull now"
 * button writes exactly what the 08:00 UTC cron would. The price formula
 * itself (multiplier + quarter rounding) is applied in normalizeProduct.
 */
export function syncPriceCents(p: Pick<ErplySyncProduct, 'price'>): number {
  return Math.round(p.price * 100)
}

// ── Config helpers ────────────────────────────────────────────────────────────

export function isConfigured(): boolean {
  return Boolean(
    process.env.ERPLY_CLIENT_CODE &&
    process.env.ERPLY_USERNAME &&
    process.env.ERPLY_PASSWORD
  )
}

function apiUrl(): string {
  return `https://${process.env.ERPLY_CLIENT_CODE}.erply.com/api/`
}

/**
 * Erply reports a failure as a numeric code plus an `errorField` naming the
 * parameter it objected to -- never a sentence. Raw, that surfaces to the
 * warehouse as "Erply error 1012: code2", which reads like an error numbered
 * 2 rather than "that barcode is taken".
 *
 * Wordings below are Erply's own (https://learn-api.erply.com/error-codes),
 * rephrased for someone receiving a container rather than someone writing a
 * request. Anything not listed falls back to the raw pair, which is still
 * better than nothing and keeps a new code searchable.
 */
const ERPLY_ERROR_MESSAGES: Record<number, (what: string) => string> = {
  1010: (what) => `Erply needs a ${what} and none was sent`,
  1011: (what) => `Erply has no ${what} -- there is no such item`,
  1012: (what) => `That ${what} is already used by another record, and Erply requires it to be unique`,
  // 1013 is about two parameters disagreeing, so naming one of them misleads;
  // the trailing [Erply 1013/<field>] tag still carries it.
  1013: () => 'Erply rejected this combination of values as inconsistent',
  1014: (what) => `Erply rejected the format of the ${what}`,
}

/**
 * Erply's field names are generic (`code`, `code2`); nobody outside this file
 * should have to know which is which.
 */
const ERPLY_FIELD_LABELS: Record<string, string> = {
  code: 'SKU',
  code2: 'barcode',
  code3: 'extra code 3',
  name: 'product name',
  groupID: 'product group',
  price: 'price',
}

export class ErplyApiError extends Error {
  readonly errorCode: number
  readonly errorField: string | null
  /** The value that was rejected, when the request carried one. */
  readonly rejectedValue: string | null

  constructor(errorCode: number, errorField: string | null, rejectedValue: string | null) {
    const label = errorField ? (ERPLY_FIELD_LABELS[errorField] ?? errorField) : 'value'
    const what = rejectedValue ? `${label} "${rejectedValue}"` : label
    const template = ERPLY_ERROR_MESSAGES[errorCode]
    const sentence = template
      ? template(what)
      : `Erply rejected the ${what} (error ${errorCode})`
    // The raw pair stays on the end -- it is what Erply's own docs and
    // support are indexed by, and what a search of these logs will match.
    super(`${sentence}. [Erply ${errorCode}${errorField ? `/${errorField}` : ''}]`)
    this.name = 'ErplyApiError'
    this.errorCode = errorCode
    this.errorField = errorField
    this.rejectedValue = rejectedValue
  }
}

async function erplyPost<T>(params: Record<string, string>): Promise<ErplyResponse<T>> {
  const body = new URLSearchParams({
    clientCode: process.env.ERPLY_CLIENT_CODE!,
    ...params,
  })
  const res = await fetch(apiUrl(), { method: 'POST', body })
  if (!res.ok) throw new Error(`Erply HTTP ${res.status}`)
  const json = await res.json()
  if (json.status?.responseStatus === 'error') {
    const field: string | null = json.status.errorField ?? null
    throw new ErplyApiError(
      Number(json.status.errorCode),
      field,
      field && params[field] !== undefined ? String(params[field]) : null,
    )
  }
  return json
}

// ── Auth ──────────────────────────────────────────────────────────────────────

async function getSessionKey(): Promise<string> {
  // Keep: without credentials (local, CI) this stays in stub mode
  if (!isConfigured()) return 'stub-session-key'

  const data = await erplyPost<{ sessionKey: string }>({
    request: 'verifyUser',
    username: process.env.ERPLY_USERNAME!,
    password: process.env.ERPLY_PASSWORD!,
  })
  return data.records[0].sessionKey
}

// ── Product fetch (paginated) ─────────────────────────────────────────────────

const PAGE_SIZE = 300

async function fetchProductPage(
  sessionKey: string,
  pageNo: number,
): Promise<{ products: ErplyProduct[]; total: number }> {
  const data = await erplyPost<ErplyProduct>({
    request: 'getProducts',
    sessionKey,
    recordsOnPage: String(PAGE_SIZE),
    pageNo: String(pageNo),
    getImages: '1',
    getStockInfo: '1',  // includes amountInStock / reservedAmount on each record
    active: '1',        // only active products
  })
  return {
    products: data.records,
    total: data.status.recordsTotal ?? 0,
  }
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function getErplyProducts(): Promise<ErplySyncProduct[]> {
  if (!isConfigured()) {
    console.log('[erply] Running in stub mode — set ERPLY_CLIENT_CODE to use real data')
    return STUB_PRODUCTS
  }

  const sessionKey = await getSessionKey()

  // Fetch first page to get total count
  const first = await fetchProductPage(sessionKey, 1)
  const allRaw: ErplyProduct[] = [...first.products]
  const total = first.total

  // Don't precompute totalPages as ceil(total / PAGE_SIZE): Erply silently
  // caps each page at 200 records whenever getStockInfo=1 is passed (see
  // fetchProductPage), regardless of the recordsOnPage value requested here
  // (PAGE_SIZE=300). Assuming a fixed 300-per-page rate would undercount the
  // pages needed and truncate the sync by ~30% (confirmed live: 2870 total
  // products, 200 actually returned per page). Instead, keep requesting
  // pages until we've collected everything Erply reported; a page shorter
  // than requested (or empty) ends the loop as a safety net.
  let page = 2
  while (allRaw.length < total) {
    const { products } = await fetchProductPage(sessionKey, page)
    if (products.length === 0) break
    allRaw.push(...products)
    page++
  }

  return allRaw.map(normalizeProduct)
}

function normalizeProduct(p: ErplyProduct): ErplySyncProduct {
  // No isPrimary field exists on Erply's response -- take the first listed
  // image. NOTE: this is still Erply's own hosted URL (fullURL), which their
  // API docs say must not be hotlinked -- it must be downloaded and re-served
  // from infrastructure we control (see scripts/download-erply-images.mjs +
  // upload-images-to-cloudinary.mjs) before going live. Do not wire this
  // straight into image_url without that step, or a real sync will both
  // violate Erply's terms and silently overwrite the working Cloudinary URLs
  // already on ~1,028 products with a batch of unoptimized, ToS-violating
  // hotlinks (see docs/memory/project-erply-image-backfill.md).
  const primaryImage = p.images?.[0]

  // Stock is a per-warehouse dictionary, not a flat amountInStock field.
  // Confirmed live: warehouse 1 "L&Y USA" and warehouse 2 "Store LA" both
  // exist, and both currently read 0 for every sampled product -- summing
  // across all warehouses here, but if "Store LA" is retail-only stock that
  // shouldn't count toward wholesale availability, this needs to be scoped
  // to a specific warehouseID instead (open decision, see
  // docs/memory/project-erply-pagination-fix.md).
  const stockQty = Object.values(p.warehouses ?? {}).reduce(
    (sum, w) => sum + erplyQty(w.totalInStock),
    0
  )

  return {
    sku: (p.code || String(p.productID)).trim(),
    barcode: p.code2?.trim() || null,
    name: p.name,
    ...erplyPrices(p.price ?? p.netPrice ?? 0),
    categoryName: p.groupName ?? '',
    description: p.description ?? '',
    imageUrl: primaryImage?.fullURL ?? primaryImage?.largeURL ?? null,
    stockQty,
    isActive: p.active === 1,
  }
}

// ── Warehouse-scoped stock fetch (for lib/product-sync.ts's stock sync) ────────

export interface ErplyStockRow {
  sku: string
  stockQty: number
  /**
   * Erply has a stock record for this product at the warehouse, i.e. stock
   * has been entered for it at some point: totalInStock came as a string
   * ("0.000000" included), not the plain 0 Erply sends when there is none.
   * Uncounted is "never counted", which the stock sync must not read as 0 in
   * stock; a counted product at 0 has sold through, and the sync takes it
   * to 0. On 2026-10-22: 2,025 counted above 0, 168 counted at 0, 1,022 not.
   */
  counted: boolean
}

/**
 * Fetches sku + stock at a single warehouse only -- NOT summed across
 * warehouses like ErplySyncProduct.stockQty above. This account has two
 * warehouses (confirmed live: 1 "L&Y USA", 2 "Store LA"); Dragon decided
 * 2026-09-03 that only warehouse 1 should count toward wholesale catalog
 * availability, since "Store LA" may be retail/in-store-only stock a
 * wholesale customer can't actually have shipped to them. Matches every
 * other stock write this repo has done this session (the arrival-list
 * additions, the earlier connectivity test) — all warehouse 1 only.
 */
export async function getErplyStock(warehouseId = 1): Promise<ErplyStockRow[]> {
  if (!isConfigured()) return []

  const sessionKey = await getSessionKey()
  const all: ErplyProduct[] = []
  let page = 1
  let total = Infinity
  // Same "don't precompute page count" caution as fetchProductPage above --
  // getStockInfo=1 silently caps each page at 200 regardless of
  // recordsOnPage requested.
  while (all.length < total) {
    const data = await erplyPost<ErplyProduct>({
      request: 'getProducts',
      sessionKey,
      recordsOnPage: String(PAGE_SIZE),
      pageNo: String(page),
      getStockInfo: '1',
      active: '1',
    })
    total = data.status.recordsTotal ?? 0
    if (data.records.length === 0) break
    all.push(...data.records)
    page++
  }

  return all
    .map((p) => {
      const raw = p.warehouses?.[String(warehouseId)]?.totalInStock
      return { sku: (p.code || String(p.productID)).trim(), stockQty: erplyQty(raw), counted: typeof raw === 'string' }
    })
    .filter((r) => r.sku)
}

// ── Receiving: stock registration (see docs/RECEIVING-PHASE-1-SCOPE.md) ───────

export interface ErplyStockIndexRow {
  productId: number
  sku: string
  name: string
  stockQty: number
}

/**
 * Same paginated getProducts walk as getErplyStock, but keyed by SKU and
 * carrying productID and name. Receiving needs the productID (that's what
 * saveInventoryRegistration takes, not the code) and the before-stock, so the
 * effect of an apply can be verified afterward.
 *
 * Ported from scripts/add-stock-from-packing-list.mjs's fetchAllErplyProducts.
 */
export async function getErplyStockIndex(warehouseId = 1): Promise<Map<string, ErplyStockIndexRow>> {
  const bySku = new Map<string, ErplyStockIndexRow>()
  if (!isConfigured()) return bySku

  const sessionKey = await getSessionKey()
  let page = 1
  let total = Infinity
  const all: ErplyProduct[] = []

  // getStockInfo=1 silently caps each page at 200 regardless of recordsOnPage,
  // so the loop is driven by what came back, never by a precomputed page count
  // -- same caution as fetchProductPage/getErplyStock above.
  while (all.length < total) {
    const data = await erplyPost<ErplyProduct>({
      request: 'getProducts',
      sessionKey,
      recordsOnPage: String(PAGE_SIZE),
      pageNo: String(page),
      getStockInfo: '1',
      active: '1',
    })
    total = data.status.recordsTotal ?? 0
    if (data.records.length === 0) break
    all.push(...data.records)
    page++
  }

  for (const p of all) {
    const sku = (p.code || String(p.productID)).trim()
    if (!sku) continue
    // Upper-cased key so a packing list's "f123456" finds Erply's "F123456";
    // groupLinesBySku in lib/packing-list.ts groups on the same casing.
    bySku.set(sku.toUpperCase(), {
      productId: p.productID,
      sku,
      name: p.name,
      stockQty: erplyQty(p.warehouses?.[String(warehouseId)]?.totalInStock),
    })
  }
  return bySku
}

export interface StockRegistrationItem {
  productId: number
  addQty: number
}

/**
 * Adds stock in Erply. Erply has no "set stock to N" call — only deltas
 * (saveInventoryRegistration to add, saveInventoryWriteOff to remove) — which
 * is precisely why the caller must guarantee it runs once per shipment line
 * (see shipment_lines.applied_at, migration 0048). Calling this twice doubles
 * the stock, silently and legitimately.
 *
 * Batched 50 per request, matching the script this is ported from. Returns
 * nothing useful from Erply: the registration response carries a document ID
 * but not per-line results, so the caller verifies by re-reading stock.
 */
const REGISTRATION_BATCH_SIZE = 50

export async function saveInventoryRegistration(
  items: StockRegistrationItem[],
  warehouseId = 1,
): Promise<{ batches: number }> {
  if (!isConfigured()) {
    throw new Error(
      'Erply is not configured in this environment (ERPLY_CLIENT_CODE / ERPLY_USERNAME / ERPLY_PASSWORD). Stock was NOT registered.',
    )
  }
  if (items.length === 0) return { batches: 0 }

  const sessionKey = await getSessionKey()
  let batches = 0

  for (let i = 0; i < items.length; i += REGISTRATION_BATCH_SIZE) {
    const chunk = items.slice(i, i + REGISTRATION_BATCH_SIZE)
    const params: Record<string, string> = {
      request: 'saveInventoryRegistration',
      sessionKey,
      warehouseID: String(warehouseId),
    }
    chunk.forEach((c, idx) => {
      params[`productID${idx + 1}`] = String(c.productId)
      params[`amount${idx + 1}`] = String(c.addQty)
    })
    await erplyPost(params)
    batches++
  }

  return { batches }
}

export interface StockWriteOffItem {
  productId: number
  removeQty: number
}

/**
 * Erply reason for a stock-count write-off (getReasonCodes, 2026-12-17: 1
 * samples, 2 depreciation, 3 broken items, 4 warehouse leftovers, 5 data
 * correction - duplicate entry). 4 is what the owner chose in 2026-08 for the
 * same job (taking the fake test stock back down). Add a "Stock count" reason
 * in Erply and change this to use it instead.
 */
export const STOCK_COUNT_WRITEOFF_REASON_ID = 4

/** The fallback until Erply has a reason named like ORDER_SHIPMENT_REASON_NAME. */
export const ORDER_SHIPMENT_FALLBACK_REASON_ID = STOCK_COUNT_WRITEOFF_REASON_ID
/** A shipped order's write-off uses the Erply reason with this name, once it exists (owner adds it). */
export const ORDER_SHIPMENT_REASON_NAME = /wholesale\s*shipment/i

let reasonCache: { at: number; codes: { id: number; name: string }[] } | null = null
/**
 * The ID of the Erply write-off reason whose name matches, or `fallback`.
 * getReasonCodes, cached 10 minutes per instance. So adding a reason in Erply
 * takes effect without a code change.
 */
export async function writeOffReasonId(name: RegExp, fallback: number): Promise<number> {
  if (!isConfigured()) return fallback
  try {
    if (!reasonCache || Date.now() - reasonCache.at > 10 * 60 * 1000) {
      const sessionKey = await getSessionKey()
      const data = await erplyPost<{ reasonID: number | string; name: string }>({ request: 'getReasonCodes', sessionKey })
      reasonCache = { at: Date.now(), codes: (data.records ?? []).map((r) => ({ id: Number(r.reasonID), name: String(r.name ?? '') })) }
    }
    return reasonCache.codes.find((c) => name.test(c.name))?.id ?? fallback
  } catch {
    return fallback
  }
}

/**
 * Removes stock in Erply: the counterpart of saveInventoryRegistration (Erply
 * has no "set stock to N"). Same once-only rule: calling this twice removes
 * twice. Batched 50 per request; the caller verifies by re-reading stock.
 */
export async function saveInventoryWriteOff(
  items: StockWriteOffItem[],
  reasonId: number = STOCK_COUNT_WRITEOFF_REASON_ID,
  warehouseId = 1,
): Promise<{ batches: number }> {
  if (!isConfigured()) {
    throw new Error(
      'Erply is not configured in this environment (ERPLY_CLIENT_CODE / ERPLY_USERNAME / ERPLY_PASSWORD). Stock was NOT written off.',
    )
  }
  const real = items.filter((i) => i.removeQty > 0)
  if (real.length === 0) return { batches: 0 }

  const sessionKey = await getSessionKey()
  let batches = 0
  for (let i = 0; i < real.length; i += REGISTRATION_BATCH_SIZE) {
    const chunk = real.slice(i, i + REGISTRATION_BATCH_SIZE)
    const params: Record<string, string> = {
      request: 'saveInventoryWriteOff',
      sessionKey,
      warehouseID: String(warehouseId),
      reasonID: String(reasonId),
    }
    chunk.forEach((c, idx) => {
      params[`productID${idx + 1}`] = String(c.productId)
      params[`amount${idx + 1}`] = String(c.removeQty)
    })
    await erplyPost(params)
    batches++
  }
  return { batches }
}

// ── Receiving Phase 2: product creation ──────────────────────────────────────

export interface ErplyProductGroup {
  id: number
  name: string
}

interface ErplyProductGroupRecord {
  productGroupID: number
  name: string
  subGroups?: ErplyProductGroupRecord[]
}

/**
 * Erply's product groups — what `groupName` on a synced product comes from,
 * and what maps to our `category`. saveProduct takes a groupID, not a name,
 * so a new product needs this lookup first.
 *
 * Verified live 2026-09-16 (19 top-level groups: Drinkware, Florals/Gifts,
 * LED/Electronics, Seasonal Items, Toys, 3D, …). Two things that response
 * settled, rather than being assumed:
 *  - There is no `nameEN` field on this account; the only name is `name`.
 *  - Groups are a TREE — each record can carry `subGroups`. They're
 *    flattened here, because a product commonly belongs to a child group and
 *    a picker offering only parents would quietly make that unreachable.
 */
export async function getErplyProductGroups(): Promise<ErplyProductGroup[]> {
  if (!isConfigured()) return []
  const sessionKey = await getSessionKey()
  const data = await erplyPost<ErplyProductGroupRecord>({
    request: 'getProductGroups',
    sessionKey,
  })

  const out: ErplyProductGroup[] = []
  const walk = (records: ErplyProductGroupRecord[] | undefined, prefix: string) => {
    for (const g of records ?? []) {
      const name = (g.name ?? '').trim()
      if (!g.productGroupID || !name) continue
      // Child groups are shown path-style so two same-named children under
      // different parents stay distinguishable in the picker.
      const label = prefix ? `${prefix} / ${name}` : name
      out.push({ id: g.productGroupID, name: label })
      walk(g.subGroups, label)
    }
  }
  walk(data.records, '')
  return out
}

/**
 * One product by its code (our SKU), without walking the whole catalog the
 * way getErplyStockIndex has to. Used to read a product back immediately
 * after creating it — see the price warning in the create route.
 */
export async function getErplyProductByCode(
  code: string,
): Promise<{
  productId: number
  name: string
  price: number
  groupName: string
  /** Erply groupID, e.g. for logging a group change so it can be undone. */
  groupId: number
  /** Erply's code2. Needed when mirroring a product into the catalog. */
  barcode: string | null
  isActive: boolean
} | null> {
  if (!isConfigured()) return null
  const sessionKey = await getSessionKey()
  const data = await erplyPost<ErplyProduct>({ request: 'getProducts', sessionKey, code })
  const rec = data.records?.[0]
  if (!rec) return null
  return {
    productId: rec.productID,
    name: rec.name,
    price: rec.price ?? 0,
    groupName: rec.groupName ?? '',
    groupId: Number(rec.groupID) || 0,
    barcode: rec.code2?.trim() || null,
    isActive: rec.active === 1,
  }
}

/**
 * Erply productID and warehouse stock for each of `codes`, keyed by the
 * upper-cased code: one getProducts (exact code, getStockInfo) per code, a few
 * at a time. For a stock count (docs/STOCK-COUNT-PLAN.md): a bin holds a few
 * dozen products, where the whole-catalog getErplyStockIndex walk takes 15+
 * calls. A code Erply doesn't have is simply absent.
 */
export async function getErplyStockByCodes(
  codes: string[],
  warehouseId = 1,
  concurrency = 4,
): Promise<Map<string, { productId: number; stockQty: number }>> {
  const out = new Map<string, { productId: number; stockQty: number }>()
  if (!isConfigured() || !codes.length) return out
  const sessionKey = await getSessionKey()
  const queue = [...new Set(codes.map((c) => c.trim()).filter(Boolean))]
  const worker = async () => {
    for (let code = queue.shift(); code !== undefined; code = queue.shift()) {
      const data = await erplyPost<ErplyProduct>({ request: 'getProducts', sessionKey, code, getStockInfo: '1' })
      const k = code.toUpperCase()
      const rec = data.records?.find((r) => (r.code ?? '').trim().toUpperCase() === k)
      if (rec) out.set(k, { productId: rec.productID, stockQty: erplyQty(rec.warehouses?.[String(warehouseId)]?.totalInStock) })
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return out
}

/**
 * Which of `codes` exist in Erply, active or not, as upper-cased codes. One
 * getProducts per code, a few at a time; a record only counts when its code
 * matches exactly, so a partial match can't pass. Used by the container check
 * (lib/container-check.ts) for SKUs the catalog lacks: a product created
 * archived wouldn't show in getErplyProducts' active-only walk.
 */
export async function findErplyCodes(codes: string[], concurrency = 4): Promise<Set<string>> {
  const found = new Set<string>()
  if (!isConfigured() || !codes.length) return found
  const sessionKey = await getSessionKey()
  const queue = [...codes]
  const worker = async () => {
    for (let code = queue.shift(); code !== undefined; code = queue.shift()) {
      const data = await erplyPost<ErplyProduct>({ request: 'getProducts', sessionKey, code })
      const k = code.trim().toUpperCase()
      if (data.records?.some((r) => (r.code ?? '').trim().toUpperCase() === k)) found.add(k)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, codes.length) }, worker))
  return found
}

/**
 * Renames one product. `saveProduct` with a productID updates that product in
 * place; `name` is honoured on this account (unlike `price` -- see
 * createErplyProduct). Sends exactly the two identifying params plus `name`,
 * nothing else, so no other field can be disturbed by a default.
 *
 * Does NOT verify. The caller must re-read with getErplyProductByCode rather
 * than trust this response -- lib/product-name-fix.ts does.
 */
/**
 * saveProduct WITHOUT a productID creates a new product: a script passing an
 * undefined id (sent as "undefined") made 226 blank products in Erply on
 * 2026-12-01. Every "change this product" helper below checks the id first and
 * refuses rather than create.
 */
export function assertErplyProductId(productId: unknown): asserts productId is number {
  if (typeof productId !== 'number' || !Number.isInteger(productId) || productId <= 0) {
    throw new Error(`Refusing to save: ${JSON.stringify(productId)} is not an Erply productID (saveProduct without one creates a new product).`)
  }
}

export async function saveErplyProductName(productId: number, name: string): Promise<void> {
  assertErplyProductId(productId)
  if (!isConfigured()) {
    throw new Error('Erply is not configured in this environment. No name was written.')
  }
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), name })
}

// ── Case-price writes (docs/memory/project-case-price-tiers-20261201.md) ─────

/** Erply tier price lists, by price_tiers.code (project-erply-customer-tiers). */
export const ERPLY_TIER_PRICE_LISTS: Record<string, number> = { wholesale: 7, distribution_chain: 9, exclusive: 10 }
/** Retail (case x2): the POS walk-in customer's group ("Retail", 21) uses it. */
export const ERPLY_RETAIL_PRICE_LIST = 8

/**
 * Sets a product's selling (retail) price. `priceWithVAT` ONLY: `price` is not
 * a saveProduct parameter and `netPrice` reads 0 on this account, and sending
 * it zeroed all 2,871 prices on 2026-08-04. VAT is 0 here, so this is the
 * shelf price. Proven live 2026-12-01. Does NOT verify; re-read with
 * getErplyProductByCode.
 */
export async function saveErplyProductPrice(productId: number, dollars: number): Promise<void> {
  assertErplyProductId(productId)
  if (!(Number.isFinite(dollars) && dollars > 0)) throw new Error(`Refusing to save price ${dollars}: must be above $0.`)
  if (!isConfigured()) throw new Error('Erply is not configured in this environment. No price was written.')
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), priceWithVAT: dollars.toFixed(2) })
}

/**
 * A fixed price for one product on a price list (a PRODUCT rule, which
 * overrides the list's PRODGROUP "% off": proven live 2026-12-01 with
 * calculateShoppingCart). Adds the row, or updates it if the product is
 * already on the list. Throws when Erply reports it didn't add the product.
 * getProductsInPriceList ignores a productID filter, so a read-back means the
 * whole list; Erply's itemsNotAddedToPriceList is the check here (0 refused,
 * 0 wrong on read-back across 7,776 rows on 2026-12-01).
 */
export async function saveErplyPriceListPrice(listId: number, productId: number, dollars: number): Promise<void> {
  assertErplyProductId(productId)
  if (!(Number.isInteger(listId) && listId > 0)) throw new Error(`Refusing to save: ${listId} is not a price list id.`)
  if (!(Number.isFinite(dollars) && dollars > 0)) throw new Error(`Refusing to save price ${dollars}: must be above $0.`)
  if (!isConfigured()) throw new Error('Erply is not configured in this environment. No price was written.')
  const sessionKey = await getSessionKey()
  const data = await erplyPost<{ itemsNotAddedToPriceList?: unknown[] }>({
    request: 'savePriceList', sessionKey, pricelistID: String(listId),
    type1: 'PRODUCT', id1: String(productId), price1: dollars.toFixed(2),
  })
  const notAdded = data.records?.[0]?.itemsNotAddedToPriceList ?? []
  if (notAdded.length) throw new Error(`Erply did not add product ${productId} to price list ${listId}.`)
}

/**
 * Moves an existing product to another product group. Same shape as
 * saveErplyProductName: productID plus groupID only, so nothing else on the
 * product can be reset by a default. Does NOT verify; re-read with
 * getErplyProductByCode. Used by the 2026-11-24 category clean-up, which
 * aligns Erply's groups to the catalog's categories (the catalog owns them).
 */
/**
 * Sets an existing product's barcode (Erply `code2`, read back by the sync as
 * products.barcode). productID + code2 only, like the name/group savers, so
 * nothing else can be reset. Erply requires code2 to be unique, so check that
 * no other product carries it first (getErplyProductByBarcode). Does NOT
 * verify; re-read with getErplyProductByCode.
 */
export async function saveErplyProductBarcode(productId: number, barcode: string): Promise<void> {
  assertErplyProductId(productId)
  if (!isConfigured()) {
    throw new Error('Erply is not configured in this environment. No barcode was written.')
  }
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), code2: barcode })
}

/**
 * Changes a product's code (the SKU; the sync reads it back as products.sku).
 * productID + code only. Erply requires codes to be unique, so check first
 * that no other product has it (getErplyProductByCode). Does NOT verify;
 * re-read with getErplyProductByCode(newCode).
 */
export async function saveErplyProductCode(productId: number, code: string): Promise<void> {
  assertErplyProductId(productId)
  if (!code.trim()) throw new Error('Refusing to save an empty SKU.')
  if (!isConfigured()) {
    throw new Error('Erply is not configured in this environment. No SKU was written.')
  }
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), code: code.trim() })
}

/**
 * Archives a product (active 0, status ARCHIVED), e.g. a duplicate created by
 * mistake. Erply keeps the record, so it can be restored in the back office;
 * the sync only walks active products, so the catalog stops seeing it.
 * productID + the two status fields only. Does NOT verify; re-read with
 * getErplyProductByCode (isActive).
 */
export async function archiveErplyProduct(productId: number): Promise<void> {
  assertErplyProductId(productId)
  if (!isConfigured()) {
    throw new Error('Erply is not configured in this environment. Nothing was archived.')
  }
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), active: '0', status: 'ARCHIVED' })
}

export async function saveErplyProductGroup(productId: number, groupId: number): Promise<void> {
  assertErplyProductId(productId)
  if (!Number.isInteger(groupId) || groupId <= 0) throw new Error(`Refusing to save: ${JSON.stringify(groupId)} is not an Erply groupID.`)
  if (!isConfigured()) {
    throw new Error('Erply is not configured in this environment. No group was written.')
  }
  const sessionKey = await getSessionKey()
  await erplyPost({ request: 'saveProduct', sessionKey, productID: String(productId), groupID: String(groupId) })
}

/**
 * Every stock-addition row Erply has recorded in the last `sinceDays`, as
 * flat (productId, amount, documentId, date) tuples.
 *
 * This is the only source that sees stock added by ANY route -- a script, the
 * receiving screen, another integration, or a person in the Erply back office.
 * That matters because the 5,200-piece double-add on 2026-09-23 came from a
 * script, which leaves no shipments row for the app to compare against.
 *
 * Windowed rather than unbounded: the account had 51 documents on
 * 2026-09-23 and that only grows. 180 days comfortably covers the gap between
 * a container being stocked by a script and someone re-receiving it, which was
 * 20 days in the real case.
 *
 * Returns an empty array rather than throwing when Erply is unreachable --
 * this feeds an advisory warning, and a lookup failure must not be able to
 * block a legitimate receipt.
 */
export async function getRecentRegistrationRows(
  sinceDays = 180,
): Promise<{ productId: number; amount: number; documentId: number; date: string }[]> {
  if (!isConfigured()) return []
  try {
    const sessionKey = await getSessionKey()
    const since = Math.floor((Date.now() - sinceDays * 86_400_000) / 1000)
    const data = await erplyPost<{
      inventoryRegistrationID: number
      date: string
      rows?: { productID: number | string; amount: number | string }[]
    }>({
      request: 'getInventoryRegistrations',
      sessionKey,
      changedSince: String(since),
      recordsOnPage: '100',
      getRows: '1',
    })

    const out: { productId: number; amount: number; documentId: number; date: string }[] = []
    for (const doc of data.records ?? []) {
      for (const row of doc.rows ?? []) {
        out.push({
          productId: Number(row.productID),
          amount: Number(row.amount),
          documentId: doc.inventoryRegistrationID,
          date: doc.date,
        })
      }
    }
    return out
  } catch (err) {
    console.error('[erply] prior-registration lookup failed (non-fatal):', err)
    return []
  }
}

/**
 * Which product currently holds a barcode. `code2` is an exact filter --
 * confirmed live 2026-09-23, it returned the single real holder where
 * `searchCode` returned 20 fuzzy matches that did not include it.
 *
 * Exists so a uniqueness rejection can name the offender: "already on
 * F288091" is actionable, "1012: code2" is not.
 */
export async function getErplyProductByBarcode(
  barcode: string,
): Promise<{ productId: number; sku: string; name: string } | null> {
  if (!isConfigured() || !barcode) return null
  const sessionKey = await getSessionKey()
  const data = await erplyPost<ErplyProduct>({ request: 'getProducts', sessionKey, code2: barcode })
  const rec = (data.records ?? []).find((r) => String(r.code2 ?? '').trim() === barcode.trim())
  if (!rec) return null
  return { productId: rec.productID, sku: rec.code, name: rec.name }
}

export interface CreateErplyProductInput {
  /** Becomes Erply's `code`, which the sync reads back as products.sku. */
  sku: string
  name: string
  /** Erply's `code2`, read back as products.barcode. */
  barcode?: string | null
  groupId: number
  /** Selling price in dollars, matching getErplyProducts' `price`. */
  priceDollars: number
}

/**
 * Creates one product in Erply.
 *
 * Erply is the master for product data — the catalog's name, price and
 * category are all overwritten from it on every sync (lib/product-sync.ts) —
 * so a new product has to be born here, not in Supabase.
 *
 * Deliberately one product per call rather than a batch: saveProduct returns
 * the new productID per request, and the caller records it per shipment line
 * so a failure halfway through a container doesn't lose track of which SKUs
 * already exist. Creating a duplicate product in Erply is not something this
 * repo can undo (cf. the 1,121 duplicate customers incident, 2026-08-07).
 */
export async function createErplyProduct(input: CreateErplyProductInput): Promise<{ productId: number }> {
  if (!isConfigured()) {
    throw new Error(
      'Erply is not configured in this environment (ERPLY_CLIENT_CODE / ERPLY_USERNAME / ERPLY_PASSWORD). No product was created.',
    )
  }

  const sessionKey = await getSessionKey()
  const params: Record<string, string> = {
    request: 'saveProduct',
    sessionKey,
    code: input.sku,
    name: input.name,
    groupID: String(input.groupId),
    // `price` is the plain selling price. Deliberately not touching
    // priceWithVat / discountPercent: the 2026-08-04 incident zeroed all
    // 2,871 selling prices by sending the wrong price parameter, so this
    // sends exactly one and nothing else.
    // CONFIRMED NOT TO WORK ON THIS ACCOUNT, 2026-09-16: a product created
    // with price '1.23' came back from getProducts with price 0 AND
    // priceWithVat 0 (test product ZZTESTCLAUDE0916, Erply #3081, since
    // archived), while real products carry a non-zero price. The parameter
    // is still sent because it is the documented one and costs nothing if a
    // later account configuration honours it — but the caller MUST read the
    // product back and warn when the price didn't land, rather than leaving
    // a $0.00 product to reach the catalog. See the create route.
    //
    // Pricing is a DECIDED manual step (Dragon, 2026-09-16): the receiving
    // screen collects the intended price, records it on the shipment line and
    // hands back a worklist to type into Erply. Don't re-probe this.
    price: input.priceDollars.toFixed(2),
    status: 'ACTIVE',
  }
  if (input.barcode) params.code2 = input.barcode

  const data = await erplyPost<{ productID: number }>(params)
  const productId = data.records?.[0]?.productID
  if (!productId) throw new Error('Erply accepted saveProduct but returned no productID')
  return { productId }
}

// ── Customer sync (Erply <-> WooCommerce bridge, see lib/tier-mapping.ts) ──────

/**
 * Erply's CRM API (not the classic API) hosts customer groups. Endpoint is a
 * shared regional URL with no client-code subdomain -- must be looked up live
 * via classic API getServiceEndpoints, never assumed from a naming pattern
 * (confirmed in docs/memory/project-erply-customer-tiers.md — a hardcoded
 * guess 404'd from every machine that tried it).
 */
async function fetchErplyCrmApiUrl(): Promise<string> {
  const data = await erplyPost<Record<string, { url?: string }>>({ request: 'getServiceEndpoints' })
  const endpoints = data.records?.[0] ?? {}
  const key = Object.keys(endpoints).find((k) => /crm|customer/i.test(k))
  if (!key) throw new Error(`No CRM-like key in getServiceEndpoints response: ${Object.keys(endpoints).join(', ')}`)
  const url = String((endpoints as Record<string, { url?: string }>)[key]?.url ?? '').replace(/\/+$/, '')
  if (!url) throw new Error(`Key "${key}" had no .url field`)
  return url
}

interface ErplyCustomerGroupRaw {
  id: number
  name?: { en?: string } | string
}

/** Live group id -> tier name, resolved fresh every call (never hardcode ids — group ids have shifted before). */
export async function getErplyCustomerGroups(): Promise<Array<{ id: number; name: string }>> {
  const sessionKey = await getSessionKey()
  const crmApiUrl = await fetchErplyCrmApiUrl()
  const res = await fetch(`${crmApiUrl}/v1/customers/groups`, {
    headers: { clientCode: process.env.ERPLY_CLIENT_CODE!, sessionKey },
  })
  if (!res.ok) throw new Error(`Erply CRM HTTP ${res.status} fetching customer groups`)
  const json = await res.json()
  const raw: ErplyCustomerGroupRaw[] = json.records ?? json
  return raw
    .map((g) => ({ id: g.id, name: typeof g.name === 'string' ? g.name : g.name?.en ?? '' }))
    .filter((g) => g.name)
}

const KNOWN_TIERS = new Set<string>(['Base', 'Wholesale', 'Retail', 'Distribution-Chain', 'Exclusive'])

export interface ErplySyncCustomer {
  customerID: string
  email: string
  tier: ErplyTier
  firstName: string | null
  lastName: string | null
  companyName: string | null
}

interface ErplyCustomerRaw {
  customerID: number
  groupID: number
  email?: string
  firstName?: string
  lastName?: string
  companyName?: string
  fullName?: string
}

async function fetchCustomerPage(
  sessionKey: string,
  pageNo: number,
): Promise<{ customers: ErplyCustomerRaw[]; total: number }> {
  const data = await erplyPost<ErplyCustomerRaw>({
    request: 'getCustomers',
    sessionKey,
    recordsOnPage: String(PAGE_SIZE),
    pageNo: String(pageNo),
  })
  return { customers: data.records, total: data.status.recordsTotal ?? 0 }
}

/**
 * Full paginated pull of Erply customers, tier-resolved. Skips records with
 * no usable email and de-dupes by email (keeps the first occurrence) -- both
 * per Dragon's confirmed rule, see docs/memory/project-woocommerce-tier-mapping.md.
 */
export async function getErplyCustomers(): Promise<ErplySyncCustomer[]> {
  if (!isConfigured()) {
    console.log('[erply] Running in stub mode — getErplyCustomers returns no customers')
    return []
  }

  const sessionKey = await getSessionKey()
  const groups = await getErplyCustomerGroups()
  const groupTierMap = new Map<number, ErplyTier>()
  for (const g of groups) {
    if (KNOWN_TIERS.has(g.name)) groupTierMap.set(g.id, g.name as ErplyTier)
  }

  const first = await fetchCustomerPage(sessionKey, 1)
  const allRaw: ErplyCustomerRaw[] = [...first.customers]
  const total = first.total
  let page = 2
  while (allRaw.length < total) {
    const { customers } = await fetchCustomerPage(sessionKey, page)
    if (customers.length === 0) break
    allRaw.push(...customers)
    page++
  }

  const seenEmails = new Set<string>()
  const result: ErplySyncCustomer[] = []
  let skippedNoEmail = 0
  let skippedDupEmail = 0
  for (const c of allRaw) {
    const email = c.email?.trim().toLowerCase()
    if (!email) {
      skippedNoEmail++
      continue
    }
    if (seenEmails.has(email)) {
      skippedDupEmail++
      continue
    }
    seenEmails.add(email)
    result.push({
      customerID: String(c.customerID),
      email,
      tier: groupTierMap.get(c.groupID) ?? DEFAULT_TIER,
      firstName: c.firstName?.trim() || null,
      lastName: c.lastName?.trim() || null,
      companyName: c.companyName?.trim() || null,
    })
  }
  console.log(
    `[erply] getErplyCustomers: ${result.length} usable, ${skippedNoEmail} skipped (no email), ${skippedDupEmail} skipped (dup email)`,
  )
  return result
}

/**
 * Creates a new Erply customer via the classic API's saveCustomer request.
 * UNVERIFIED — this call has never been made live in this codebase. Hand-test
 * against one throwaway customer (confirm the response actually contains
 * customerID in the shape assumed below) before this is ever invoked from
 * the daily cron. See docs/memory/project-woocommerce-tier-mapping.md.
 */
export async function createErplyCustomer(input: {
  email: string
  firstName?: string | null
  lastName?: string | null
  tier: ErplyTier
}): Promise<{ customerID: string }> {
  if (!isConfigured()) {
    throw new Error('[erply] createErplyCustomer called while Erply is not configured (stub mode)')
  }
  const sessionKey = await getSessionKey()
  const groups = await getErplyCustomerGroups()
  const targetGroup = groups.find((g) => g.name === input.tier)

  const params: Record<string, string> = {
    request: 'saveCustomer',
    sessionKey,
    email: input.email,
  }
  if (input.firstName) params.firstName = input.firstName
  if (input.lastName) params.lastName = input.lastName
  if (targetGroup) params.groupID = String(targetGroup.id)

  const data = await erplyPost<{ customerID: number }>(params)
  const customerID = data.records?.[0]?.customerID
  if (!customerID) throw new Error(`saveCustomer returned no customerID: ${JSON.stringify(data)}`)
  return { customerID: String(customerID) }
}

// ── Customer tiers (/admin/customer-tiers, lib/customer-tiers.ts) ─────────────

export interface ErplyDirectoryCustomer {
  customerID: number
  groupID: number
  email: string | null
  name: string | null
  company: string | null
}

/**
 * Every Erply customer, unfiltered: unlike getErplyCustomers, keeps records
 * with no email or a shared one, since a tier belongs to the customer record.
 */
export async function getErplyCustomerDirectory(): Promise<ErplyDirectoryCustomer[]> {
  if (!isConfigured()) return []
  const sessionKey = await getSessionKey()
  const first = await fetchCustomerPage(sessionKey, 1)
  const all: ErplyCustomerRaw[] = [...first.customers]
  for (let page = 2; all.length < first.total; page++) {
    const { customers } = await fetchCustomerPage(sessionKey, page)
    if (customers.length === 0) break
    all.push(...customers)
  }
  return all.map((c) => {
    const person = [c.firstName?.trim(), c.lastName?.trim()].filter(Boolean).join(' ')
    return {
      customerID: Number(c.customerID),
      groupID: Number(c.groupID),
      email: c.email?.trim() || null,
      name: person || c.fullName?.trim() || null,
      company: c.companyName?.trim() || null,
    }
  })
}

/**
 * Sets customer groups through Erply's bulk API: up to 100 saveCustomer calls
 * per HTTP request (verified live 2026-12-03 on two test customers: each
 * sub-request answers ok, and getCustomers reads the new group back). Returns
 * the customers whose sub-request failed, with Erply's error code.
 */
export async function saveErplyCustomerGroups(changes: { customerID: number; groupID: number }[]): Promise<Map<number, string>> {
  const failed = new Map<number, string>()
  if (changes.length === 0) return failed
  if (!isConfigured()) throw new Error('[erply] saveErplyCustomerGroups called while Erply is not configured (stub mode)')
  const sessionKey = await getSessionKey()
  for (let i = 0; i < changes.length; i += 100) {
    const chunk = changes.slice(i, i + 100)
    const requests = chunk.map((c, j) => ({ requestName: 'saveCustomer', requestID: j + 1, customerID: c.customerID, groupID: c.groupID }))
    const res = await fetch(apiUrl(), {
      method: 'POST',
      body: new URLSearchParams({ clientCode: process.env.ERPLY_CLIENT_CODE!, sessionKey, requests: JSON.stringify(requests) }),
    })
    if (!res.ok) {
      for (const c of chunk) failed.set(c.customerID, `HTTP ${res.status}`)
      continue
    }
    const json = await res.json() as { status?: { responseStatus?: string; errorCode?: number }; requests?: { status?: { requestID?: number; responseStatus?: string; errorCode?: number } }[] }
    const byRequest = new Map((json.requests ?? []).map((r) => [Number(r.status?.requestID), r.status]))
    chunk.forEach((c, j) => {
      const st = byRequest.get(j + 1)
      if (st?.responseStatus !== 'ok') failed.set(c.customerID, `Erply ${st?.errorCode ?? json.status?.errorCode ?? 'no answer'}`)
    })
  }
  return failed
}

/** Current group of each customer, read live (for the read-back after a change). */
export async function getErplyCustomerGroupIds(customerIDs: number[]): Promise<Map<number, number>> {
  const out = new Map<number, number>()
  if (customerIDs.length === 0 || !isConfigured()) return out
  const sessionKey = await getSessionKey()
  for (let i = 0; i < customerIDs.length; i += 100) {
    const data = await erplyPost<ErplyCustomerRaw>({
      request: 'getCustomers',
      sessionKey,
      customerIDs: customerIDs.slice(i, i + 100).join(','),
      recordsOnPage: '100',
    })
    for (const c of data.records ?? []) out.set(Number(c.customerID), Number(c.groupID))
  }
  return out
}

// ── Stub data (used when Erply credentials are not yet configured) ─────────────

const STUB_PRODUCTS: ErplySyncProduct[] = [
  {
    sku: 'DEMO-001',
    barcode: null,
    name: 'Demo Widget A',
    price: 29.99,
    caseCents: null,
    categoryName: 'Widgets',
    description: 'A demonstration product — replace with real Erply data',
    imageUrl: null,
    stockQty: 42,
    isActive: true,
  },
  {
    sku: 'DEMO-002',
    barcode: null,
    name: 'Demo Gadget B',
    price: 59.99,
    caseCents: null,
    categoryName: 'Gadgets',
    description: 'Another demo product',
    imageUrl: null,
    stockQty: 8,
    isActive: true,
  },
  {
    sku: 'DEMO-003',
    barcode: null,
    name: 'Demo Part C',
    price: 9.99,
    caseCents: null,
    categoryName: 'Parts',
    description: '',
    imageUrl: null,
    stockQty: 0,
    isActive: true,
  },
]

// ── Register sales watch ──────────────────────────────────────────────────────

export interface RegisterSales { documents: number; pieces: number; lastDate: string | null }

/**
 * Confirmed register sales (CASHINVOICE) in the last `days`: how many, how
 * many pieces, the latest date. Read-only; null in stub mode (no Erply
 * credentials). The reorder report counts QuickBooks invoices only; once the
 * warehouse register rings up real sales, they belong in its rate
 * (docs/REORDER-REPORT-PLAN.md phase 3). Measured 2026-12-23: none in a year.
 */
export async function getRegisterSales(days = 30, maxPages = 50): Promise<RegisterSales | null> {
  if (!isConfigured()) return null
  const sessionKey = await getSessionKey()
  const dateFrom = new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)
  const out: RegisterSales = { documents: 0, pieces: 0, lastDate: null }
  for (let page = 1; page <= maxPages; page++) {
    const data = await erplyPost<{ date: string; rows?: { amount: number | string }[] }>({
      request: 'getSalesDocuments', sessionKey, types: 'CASHINVOICE', confirmed: '1', dateFrom,
      // Rows (lines) come back for a multi-document request only with this.
      getRowsForAllInvoices: '1', recordsOnPage: '100', pageNo: String(page), orderBy: 'documentID',
    })
    for (const d of data.records) {
      out.documents++
      for (const r of d.rows ?? []) out.pieces += Math.max(0, Number(r.amount) || 0)
      if (!out.lastDate || d.date > out.lastDate) out.lastDate = d.date
    }
    if (data.records.length < 100) break
  }
  return out
}
