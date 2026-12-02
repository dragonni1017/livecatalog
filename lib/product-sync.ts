/**
 * Shared product sync utilities — used by both:
 *   /api/import  (manual Excel upload)
 *   /api/sync    (automated Erply cron)
 */

import type { SupabaseClient } from '@supabase/supabase-js'
import type { ImportResult } from './types'
import { matchExistingCategory, type ExistingCategory } from './category-slugs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = SupabaseClient<any, 'public', any>

const CHUNK_SIZE = 500
const PAGE_SIZE = 1000

/**
 * Fetch every row from a select, paginating past Supabase/PostgREST's default
 * 1000-row response cap. `makeQuery` must return a fresh range-limited query
 * each call (a query builder is single-use).
 */
export async function selectAll<T>(
  makeQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null }>,
): Promise<T[]> {
  const all: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data } = await makeQuery(from, from + PAGE_SIZE - 1)
    const batch = data ?? []
    all.push(...batch)
    if (batch.length < PAGE_SIZE) break
  }
  return all
}

/**
 * The price an EXISTING product is synced to, given what the source sends and
 * the catalog's held price (products.held_price_cents, migration 0068).
 *
 * Prices are entered by hand in Erply, so a price set in the catalog first
 * would be overwritten by the next daily sync. A held price wins until the
 * source's price equals it; that sync clears the hold (`release`), and from
 * then on the source owns the price again. Pure.
 */
export function resolveHeldPrice(
  incomingCents: number,
  heldCents: number | null | undefined,
): { price_cents: number; release: boolean } {
  if (heldCents == null || heldCents <= 0) return { price_cents: incomingCents, release: false }
  if (incomingCents === heldCents) return { price_cents: incomingCents, release: true }
  return { price_cents: heldCents, release: false }
}

/** Normalized product shape that both sources (Excel + Erply) map into */
export interface SyncProduct {
  sku: string
  barcode: string | null
  name: string
  price_cents: number
  /**
   * The case price (Erply's product price since 2026-12-02), set on every
   * row of an Erply sync (null when Erply has none). Absent = the source has
   * no case price (Excel), and the stored one is left alone.
   */
  case_price_cents?: number | null
  description: string | null
  /** null = the source didn't state a quantity (a blank Excel cell). */
  stock_qty: number | null
  image_url: string | null
  is_active: boolean
  category_name: string
}

/**
 * Resolve category names to existing category ids: { name → id }.
 *
 * MATCH ONLY -- never inserts, never updates. A name with no match is left
 * out of the map, and syncToSupabase reports the products it affects as
 * `uncategorized` instead of creating a category for them.
 *
 * Why not create it: categories are curated by hand (lib/erply-category-
 * aliases.ts maps Erply groups onto them), and categories.id ('cat-NNN') and
 * display_order are NOT NULL with no default -- so the old
 * `upsert({ name, slug }, { onConflict: 'slug' })` could never insert. It
 * failed, fell back to a slug lookup, and a product whose group matched
 * nothing was inserted with NO category, silently. That is how 141 live
 * products ended up uncategorized (fixed by hand 2026-10-20).
 */
export async function resolveCategories(
  categoryNames: string[],
  db: DB,
): Promise<Record<string, string>> {
  const unique = [...new Set(categoryNames.filter(Boolean))]
  const map: Record<string, string> = {}

  // Name, then slug, then a renamed slug's successor: see matchExistingCategory.
  const { data: existing } = await db.from('categories').select('id, name, slug')
  const categories = (existing ?? []) as ExistingCategory[]

  for (const name of unique) {
    const match = matchExistingCategory(name, categories)
    if (match) map[name] = match.id
  }

  return map
}

export interface SyncPreview {
  incoming: number
  wouldInsert: number
  wouldUpdate: number
  wouldDeactivate: number
  deactivateSample: { sku: string; name: string }[]
  /** Set when the real run would refuse to deactivate (planDeactivation). */
  deactivateRefused: string | null
  newCategories: string[]
}

/**
 * Read-only dry run of syncToSupabase: reports what a real sync of `products`
 * WOULD change without writing anything. Use this to validate an Erply sync
 * before letting it run — a large wouldDeactivate means the incoming SKUs don't
 * line up with the catalog and a real sync would wipe it.
 */
export async function previewSync(products: SyncProduct[], db: DB): Promise<SyncPreview> {
  const incomingSkus = products.map((p) => p.sku)
  const incomingSet = new Set(incomingSkus)

  const existingRows = await selectAll<{ sku: string }>((from, to) =>
    db.from('products').select('sku').range(from, to),
  )
  const existingSkus = new Set(existingRows.map((r) => r.sku))

  const wouldInsert = incomingSkus.filter((s) => !existingSkus.has(s)).length
  const wouldUpdate = incomingSkus.filter((s) => existingSkus.has(s)).length

  // Currently-active products whose SKU isn't in the incoming batch → would be
  // deactivated, by the same planDeactivation the real run uses.
  const activeRows = await selectAll<{ sku: string; name: string }>((from, to) =>
    db.from('products').select('sku, name').eq('is_active', true).order('sku').range(from, to),
  )
  const plan = planDeactivation(activeRows, incomingSet)
  const toDeactivate = activeRows.filter((r) => r.sku && !incomingSet.has(r.sku))

  // Category names that match no category -- the same matching
  // resolveCategories uses, so the preview can't disagree with the run.
  // Products in these land uncategorized; nothing is created.
  const { data: catRows } = await db.from('categories').select('id, name, slug')
  const existingCats = (catRows ?? []) as ExistingCategory[]
  const incomingCats = [...new Set(products.map((p) => p.category_name).filter(Boolean))]
  const newCategories = incomingCats.filter((name) => !matchExistingCategory(name, existingCats))

  return {
    incoming: products.length,
    wouldInsert,
    wouldUpdate,
    wouldDeactivate: toDeactivate.length,
    deactivateRefused: plan.refused,
    deactivateSample: toDeactivate.slice(0, 20).map((r) => ({ sku: r.sku, name: r.name })),
    newCategories,
  }
}

/**
 * An Excel "Stock Qty" cell -> quantity, or null when blank (not stated).
 * Shared by the import and its diff preview so they agree on what a blank
 * cell means.
 */
export function parseStockCell(cell: unknown): number | null {
  const s = cell?.toString().trim() ?? ''
  if (s === '') return null
  return parseInt(s) || 0
}

export interface SyncOptions {
  /**
   * Fields to leave out of the upsert payload entirely (existing DB value is
   * preserved) rather than overwritten with the incoming value. Use this for
   * sources whose data for that field isn't trustworthy yet — e.g. Erply's
   * image_url/stock_qty (see docs/ERPLY-INTEGRATION-STATUS-HANDOFF.md) —
   * without affecting other sources (Excel import sets both, though a blank
   * cell keeps the stored value -- see keepExistingWhenBlank).
   *
   * 'category' is different from the other two: it's not that the incoming
   * value is untrustworthy, it's that several Supabase categories are
   * deliberate manual carve-outs from a broader source group with no clean
   * 1:1 mapping (see lib/erply-category-aliases.ts) — reassigning category
   * on every sync run would silently flatten that curation back on a
   * schedule. Skipping it means category_id is only ever set when a
   * product is first inserted, never overwritten on update.
   *
   * 'description' works the same way as 'category' (insert-only): the
   * catalog owns descriptions from the moment a product exists -- they are
   * written in /admin/cleanup and /admin/products -- but a brand-new product
   * still arrives with whatever description Erply has, rather than blank.
   * 'image_url' and 'stock_qty', by contrast, are dropped on insert too.
   */
  skipFields?: Array<'image_url' | 'stock_qty' | 'category' | 'description'>
  /**
   * Deactivate every active product absent from `products` (default true).
   * Right for Erply, which sends the whole catalog. Wrong for an Excel sheet,
   * which may hold only some rows: imported with this on, a 10-row sheet
   * would deactivate the other ~3,300 products.
   */
  deactivateMissing?: boolean
  /**
   * On EXISTING products, a null incoming value for these fields means "not
   * stated", so the stored value is kept rather than overwritten with
   * null/0. For Excel, where a blank cell is an omission, not a decision to
   * erase a photo or zero the stock. New products still take the value (or
   * 0 for stock).
   */
  keepExistingWhenBlank?: Array<'image_url' | 'stock_qty'>
}

/**
 * Bulk-upsert products into Supabase and deactivate any that are no longer
 * in the incoming list.  Returns insert / update / deactivate counts.
 */
export async function syncToSupabase(
  products: SyncProduct[],
  db: DB,
  options: SyncOptions = {},
): Promise<ImportResult> {
  const errors: ImportResult['errors'] = []
  const uncategorized: NonNullable<ImportResult['uncategorized']> = []
  const skip = new Set(options.skipFields ?? [])
  const keepWhenBlank = new Set(options.keepExistingWhenBlank ?? [])

  // 1. Resolve categories
  const categoryNames = products.map((p) => p.category_name)
  const categoryMap = await resolveCategories(categoryNames, db)

  // 2. Snapshot existing SKUs for insert vs update counting.
  //    Paginate: a plain select is capped at 1000 rows by PostgREST, which would
  //    misclassify updates as inserts once the catalog exceeds 1000 products.
  //    held_price_cents comes along so a catalog-held price survives the sync
  //    (see resolveHeldPrice).
  const existingRows = await selectAll<{ sku: string; held_price_cents?: number | null }>((from, to) =>
    db.from('products').select('sku, held_price_cents').range(from, to),
  )
  const existingSkus = new Set(existingRows.map((r) => r.sku))
  const heldBySku = new Map<string, number>()
  for (const r of existingRows) if (r.held_price_cents) heldBySku.set(r.sku, r.held_price_cents)
  const heldKept: string[] = []
  const heldReleased: string[] = []

  // 3. Build DB records
  const now = new Date().toISOString()
  const incomingSkus: string[] = []
  // SKUs inserted at price 0 -- hidden in a separate pass, see below.
  const hideOnInsert: string[] = []
  // Existing SKUs arriving at price 0 -- hidden only if visible, see 4c.
  const hideIfVisible: string[] = []
  // New rows and existing rows are upserted as SEPARATE batches, because the
  // insert-only fields (category_id, description) are present on one and
  // absent from the other. supabase-js sends a bulk upsert's column list as
  // the union of every row's keys, and a row that lacks a listed key is sent
  // NULL for it -- which ON CONFLICT DO UPDATE then writes over the existing
  // value. Mixed into one chunk, a single new product would therefore blank
  // the description (and category_id) of every existing product beside it.
  // Same mechanism as the manually_hidden failure described below, except
  // here nothing errors: the columns are nullable, so the data just vanishes.
  const insertRecords: Record<string, unknown>[] = []
  const updateRecords: Record<string, unknown>[] = []

  for (const p of products) {
    incomingSkus.push(p.sku)
    // When 'category' is skipped, only set category_id for products that
    // don't exist yet (a real insert) -- an existing product's category
    // is left alone rather than reassigned on every sync run.
    const isNewProduct = !existingSkus.has(p.sku)
    const setCategory = !skip.has('category') || isNewProduct
    const categoryId = setCategory ? categoryMap[p.category_name] ?? null : null
    if (isNewProduct && setCategory && !categoryId) uncategorized.push({ sku: p.sku, category: p.category_name ?? '' })
    // A product arriving with no price must not go live: Erply cannot accept
    // a price over the API on this account (proven 2026-09-16), so everything
    // created from a received container lands at 0 and is priced by hand
    // afterwards. A visible $0 row was orderable for free until
    // lib/order-submission.ts began dropping $0 lines (2026-10-26); hiding
    // stays the first guard.
    //
    // Collected here and hidden AFTER the upsert rather than set on the row.
    // Putting manually_hidden on only some rows of a batch breaks the whole
    // batch: supabase-js sends one INSERT whose column list is the union of
    // every row's keys, so rows lacking the key are sent an explicit NULL and
    // the NOT NULL constraint rejects the lot. That is not hypothetical --
    // it failed 500 rows on the 2026-09-24 sync, the first one where a new
    // $0 product appeared after the guard shipped.
    if (isNewProduct && p.price_cents <= 0) hideOnInsert.push(p.sku)
    // A catalog-held price (migration 0068) is kept until the source catches
    // up with it. Releasing the hold adds held_price_cents: null to the row,
    // a different key set, which byKeySet below upserts in its own chunk.
    const held = isNewProduct ? { price_cents: p.price_cents, release: false } : resolveHeldPrice(p.price_cents, heldBySku.get(p.sku))
    if (!isNewProduct && heldBySku.has(p.sku)) (held.release ? heldReleased : heldKept).push(p.sku)
    // An EXISTING product re-zeroed upstream (Erply price cleared, or a $0 or
    // blank Price in an Excel sheet) is hidden too if it is visible. See 4c.
    // Not when a held price is keeping it priced.
    if (!isNewProduct && held.price_cents <= 0) hideIfVisible.push(p.sku)
    // Same insert-only rule as category: when 'description' is skipped, an
    // existing product's description is never touched, but a new one still
    // gets Erply's.
    const setDescription = !skip.has('description') || isNewProduct
    const setStock = !skip.has('stock_qty') && (isNewProduct || p.stock_qty !== null || !keepWhenBlank.has('stock_qty'))
    const setImage = !skip.has('image_url') && (isNewProduct || p.image_url !== null || !keepWhenBlank.has('image_url'))
    ;(isNewProduct ? insertRecords : updateRecords).push({
      sku: p.sku,
      barcode: p.barcode,
      name: p.name,
      price_cents: held.price_cents,
      ...(held.release ? { held_price_cents: null } : {}),
      // Present on every Erply row (null included), so one key set per source.
      ...(p.case_price_cents !== undefined ? { case_price_cents: p.case_price_cents } : {}),
      ...(setDescription ? { description: p.description } : {}),
      is_active: p.is_active,
      ...(setStock ? { stock_qty: p.stock_qty ?? 0 } : {}),
      ...(setImage ? { image_url: p.image_url } : {}),
      ...(categoryId ? { category_id: categoryId } : {}),
      updated_at: now,
    })
  }

  // 4. Bulk upsert in chunks -- new rows and existing rows never share a
  //    chunk (see where insertRecords/updateRecords are declared), and
  //    within each, rows are further grouped by their exact key set. Any
  //    per-row optional key (category_id when a name doesn't resolve, a
  //    blank-kept image_url or stock_qty) would otherwise be NULLed on the
  //    rows that lack it, by the same union-of-keys mechanism.
  const byKeySet = (rows: Record<string, unknown>[]) => {
    const groups = new Map<string, Record<string, unknown>[]>()
    for (const r of rows) {
      const sig = Object.keys(r).sort().join(',')
      groups.set(sig, [...(groups.get(sig) ?? []), r])
    }
    return [...groups.values()]
  }
  const failedSkus = new Set<string>()
  for (const records of [...byKeySet(updateRecords), ...byKeySet(insertRecords)]) {
    for (let i = 0; i < records.length; i += CHUNK_SIZE) {
      const chunk = records.slice(i, i + CHUNK_SIZE)
      const { error } = await db.from('products').upsert(chunk, { onConflict: 'sku' })
      if (error) {
        chunk.forEach((r) => {
          const sku = r.sku as string
          failedSkus.add(sku)
          errors.push({ row: 0, sku, message: error.message })
        })
      }
    }
  }

  // 4b. Hide what was just inserted at price 0.
  //
  // A separate UPDATE rather than a column on the upsert, so every row in the
  // batch carries the same keys -- see the note where hideOnInsert is filled.
  // Restricted to SKUs that did not exist before this run, so an admin's own
  // visibility choice on an existing product is never overridden; unhiding
  // once a price exists is scripts/zero-price-visibility.mjs.
  const toHide = hideOnInsert.filter((s) => !failedSkus.has(s))
  for (let i = 0; i < toHide.length; i += CHUNK_SIZE) {
    const chunk = toHide.slice(i, i + CHUNK_SIZE)
    // awaiting_price marks why (migration 0067), so the cleanup tab's Ready to
    // show offers it once it's priced.
    const { error } = await db.from('products').update({ manually_hidden: true, awaiting_price: true }).in('sku', chunk)
    if (error) {
      // Loud, because the alternative is a $0 product on the storefront that
      // lib/order-submission.ts will accept onto a real order.
      chunk.forEach((sku) => errors.push({ row: 0, sku, message: `inserted but could NOT be hidden: ${error.message}` }))
    }
  }

  // 4c. Hide an existing product that was visible and has just been written
  // at price 0. Before this, only NEW $0 products were hidden, so a live
  // product whose Erply price was cleared stayed on the storefront at $0,
  // orderable for free. Filtered to manually_hidden=false so a product
  // someone hid on purpose is not marked awaiting_price: Ready to show must
  // never offer it.
  const zeroPriceHidden: string[] = []
  const toHideIfVisible = hideIfVisible.filter((s) => !failedSkus.has(s))
  for (let i = 0; i < toHideIfVisible.length; i += CHUNK_SIZE) {
    const chunk = toHideIfVisible.slice(i, i + CHUNK_SIZE)
    const { data, error } = await db
      .from('products')
      .update({ manually_hidden: true, awaiting_price: true })
      .in('sku', chunk)
      .eq('manually_hidden', false)
      .select('sku')
    if (error) {
      chunk.forEach((sku) => errors.push({ row: 0, sku, message: `price is now 0 but could NOT be hidden: ${error.message}` }))
      continue
    }
    for (const r of (data ?? []) as { sku: string }[]) zeroPriceHidden.push(r.sku)
  }
  if (zeroPriceHidden.length) {
    console.warn(`[product-sync] hid ${zeroPriceHidden.length} visible product(s) whose price is now 0: ${zeroPriceHidden.slice(0, 20).join(', ')}`)
  }

  // 5. Count inserted vs updated (excluding failures)
  const successSkus = incomingSkus.filter((s) => !failedSkus.has(s))
  const inserted = successSkus.filter((s) => !existingSkus.has(s)).length
  const updated  = successSkus.filter((s) =>  existingSkus.has(s)).length

  // 6. Deactivate products not in this batch.
  //
  // Worked out here and written by SKU in chunks. Until 2026-10-21 this was
  // one UPDATE ... WHERE sku NOT IN (<every incoming SKU>), which never ran:
  // ~3,200 SKUs made a 35 KB URL that PostgREST rejected with a 400, and the
  // error was dropped, so every run reported 0 and 146 products not in Erply
  // stayed active. Worse, it quoted each SKU in single quotes, which
  // PostgREST takes as part of the value, so no SKU matched the list: a
  // SHORT incoming batch (one that fit in a URL) would have deactivated the
  // entire catalog. planDeactivation also refuses an implausibly large run.
  let deactivated = 0
  const deactivatedSkus: string[] = []
  if (incomingSkus.length > 0 && options.deactivateMissing !== false) {
    const active: { sku: string | null }[] = []
    let readError: string | null = null
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await db
        .from('products')
        .select('sku')
        .eq('is_active', true)
        .order('sku')
        .range(from, from + PAGE_SIZE - 1)
      if (error) { readError = error.message; break }
      const batch = (data ?? []) as { sku: string | null }[]
      active.push(...batch)
      if (batch.length < PAGE_SIZE) break
    }
    const plan = readError ? null : planDeactivation(active, incomingSkus)
    if (readError) {
      errors.push({ row: 0, sku: '', message: `deactivation skipped, could not read active products: ${readError}` })
    } else if (plan!.refused) {
      errors.push({ row: 0, sku: '', message: plan!.refused })
    } else {
      for (let i = 0; i < plan!.skus.length; i += DEACTIVATE_CHUNK) {
        const chunk = plan!.skus.slice(i, i + DEACTIVATE_CHUNK)
        const { data, error } = await db
          .from('products')
          .update({ is_active: false, updated_at: now })
          .eq('is_active', true)
          .in('sku', chunk)
          .select('sku')
        if (error) {
          chunk.forEach((sku) => errors.push({ row: 0, sku, message: `could not deactivate: ${error.message}` }))
          continue
        }
        for (const r of (data ?? []) as { sku: string }[]) deactivatedSkus.push(r.sku)
      }
      deactivated = deactivatedSkus.length
    }
  }

  // 7. Low-stock reorder alerts — never let a notification failure fail the sync.
  try {
    const { checkLowStockAndNotify } = await import('./low-stock-alert')
    await checkLowStockAndNotify(db)
  } catch (err) {
    console.error('[low-stock] notify failed (non-fatal):', err)
  }

  // 8. Back-in-stock notifications — same non-fatal guard.
  try {
    const { checkBackInStockAndNotify } = await import('./back-in-stock-notify')
    await checkBackInStockAndNotify(db)
  } catch (err) {
    console.error('[back-in-stock] notify failed (non-fatal):', err)
  }

  if (uncategorized.length) {
    console.warn(`[product-sync] ${uncategorized.length} new product(s) with no matching category: ${uncategorized.slice(0, 20).map((u) => `${u.sku} ("${u.category}")`).join(', ')}`)
  }
  if (heldKept.length || heldReleased.length) {
    console.log(`[product-sync] held prices: ${heldKept.length} kept (source differs), ${heldReleased.length} released (source now matches)`)
  }
  return { inserted, updated, deactivated, skipped: errors.length, errors, uncategorized, deactivatedSkus, zeroPriceHidden, heldPrices: { kept: heldKept, released: heldReleased } }
}

/**
 * At most this share of active products may be deactivated in one run, once
 * past DEACTIVATE_ALWAYS_OK. More than that means the incoming feed is short
 * (Erply's page cap once truncated a fetch by ~30%), not that a tenth of the
 * catalog was discontinued overnight.
 */
export const MAX_DEACTIVATE_FRACTION = 0.1
/** Small runs always go through, so a small catalog isn't stuck. */
export const DEACTIVATE_ALWAYS_OK = 20
const DEACTIVATE_CHUNK = 200

/**
 * Pure: which active products a sync of `incomingSkus` deactivates, or why it
 * refuses to. Exact SKU match, the same as the upsert's onConflict. A product
 * with no SKU is never deactivated (the old NOT IN never matched a null).
 */
export function planDeactivation(
  active: { sku: string | null }[],
  incomingSkus: Iterable<string>,
): { skus: string[]; refused: string | null } {
  const incoming = new Set(incomingSkus)
  const skus = active.map((r) => r.sku).filter((s): s is string => !!s && !incoming.has(s))
  const limit = Math.max(DEACTIVATE_ALWAYS_OK, Math.floor(active.length * MAX_DEACTIVATE_FRACTION))
  if (skus.length > limit) {
    return {
      skus: [],
      refused:
        `refused to deactivate ${skus.length} of ${active.length} active products (limit ${limit}): ` +
        `the incoming feed of ${incoming.size} looks incomplete. Nothing was deactivated.`,
    }
  }
  return { skus, refused: null }
}

export interface StockSyncResult {
  processed: number
  changed: number
  skippedNoMatch: number
  skippedUncounted: number
  errors: { sku: string; message: string }[]
}

const ADJUST_CONCURRENCY = 25

/**
 * Delta-anchored Erply -> Supabase stock sync — NOT a blind overwrite like
 * syncToSupabase's upsert path (that's exactly why stock_qty is in that
 * function's skipFields). For each incoming Erply SKU, computes a delta
 * against what stock_qty WAS as of the previous sync run
 * (stock_qty_as_of_bulk, migration 0042) and applies that delta through
 * adjust_stock() — so an order-fulfillment decrement or manual admin edit
 * made in Supabase since the last sync is preserved instead of clobbered.
 * Same design as the paper-count reconciliation in
 * docs/LIVE-INVENTORY-COUNT-HANDOFF.md, generalized to an automated
 * periodic source. Every change lands a normal stock_adjustments audit row
 * (reason: 'erply stock sync').
 *
 * On the very first run (erply_sync_state.last_stock_sync_at is null), the
 * anchor is "now" — stock_qty_as_of_bulk's most-recent-adjustment-at-or-
 * before-now is just the current value, so the delta becomes
 * erply_qty - current_stock_qty: a one-time full sync to Erply's numbers,
 * same as every subsequent run's math, no special-casing needed.
 *
 * SKUs in the incoming batch with no matching product in Supabase are
 * skipped, not created — creating new products from a stock sync isn't
 * this function's job (see scripts/create-missing-plush-in-erply.mjs-style
 * scripts for that).
 *
 * A SKU where Erply itself reports 0 is also skipped entirely (stock_qty
 * left untouched) — decided 2026-09-03: most of the catalog hasn't had a
 * real physical count entered in Erply yet (see
 * docs/LIVE-INVENTORY-COUNT-HANDOFF.md), so Erply's 0 usually means "not
 * counted yet," not "confirmed empty." Treating it as real would drop
 * nearly the whole catalog to a false out-of-stock the moment this sync
 * first runs. A SKU starts syncing normally (including back down to 0
 * later, if it sells through) as soon as Erply shows a real count above 0
 * at least once.
 *
 * "Counted" is Erply having a stock record at the warehouse (ErplyStockRow.
 * counted), not the figure being nonzero: Erply sends "0.000000" for a SKU
 * that sold through and a plain number 0 for one never counted. Until
 * 2026-10-22 this distinction rested on the figure staying a string, and
 * "0.000000" !== 0; it is explicit now. 168 SKUs were in that state then.
 */
export function isErplyCounted(s: { stockQty: number; counted?: boolean }): boolean {
  return s.counted ?? s.stockQty !== 0
}

export async function syncStockFromErply(
  stock: { sku: string; stockQty: number; counted?: boolean }[],
  db: DB,
): Promise<StockSyncResult> {
  const syncStartedAt = new Date().toISOString()

  const { data: stateRow } = await db
    .from('erply_sync_state')
    .select('last_stock_sync_at')
    .eq('id', true)
    .single()
  const asOf = stateRow?.last_stock_sync_at ?? syncStartedAt

  const errors: StockSyncResult['errors'] = []
  let changed = 0
  const countedStock = stock.filter(isErplyCounted)
  const skippedUncounted = stock.length - countedStock.length

  // Chunk the baseline lookup to stay well under Postgres's parameter/URL
  // limits for a large `= any(...)` array against the full catalog.
  const BASELINE_CHUNK = 500
  const baselineBySku = new Map<string, number>()
  for (let i = 0; i < countedStock.length; i += BASELINE_CHUNK) {
    const chunk = countedStock.slice(i, i + BASELINE_CHUNK).map((s) => s.sku)
    const { data: baseline, error } = await db.rpc('stock_qty_as_of_bulk', {
      p_skus: chunk,
      p_as_of: asOf,
    })
    if (error) throw new Error(`stock_qty_as_of_bulk failed: ${error.message}`)
    for (const row of (baseline ?? []) as { sku: string; qty: number }[]) {
      baselineBySku.set(row.sku, row.qty)
    }
  }

  const toApply = countedStock
    .map((s) => {
      const baseline = baselineBySku.get(s.sku)
      if (baseline === undefined) return null
      const delta = s.stockQty - baseline
      if (delta === 0) return null
      return { sku: s.sku, delta }
    })
    .filter((x): x is { sku: string; delta: number } => x !== null)
  const skippedNoMatch = countedStock.length - baselineBySku.size

  // Concurrent batches, matching the established pattern for bulk
  // adjust_stock() writes (see app/admin/api/stock/bulk/route.ts) rather
  // than one request at a time, which would risk this cron's own timeout
  // against a full ~3,000-product catalog.
  for (let i = 0; i < toApply.length; i += ADJUST_CONCURRENCY) {
    const chunk = toApply.slice(i, i + ADJUST_CONCURRENCY)
    const results = await Promise.allSettled(
      chunk.map((c) =>
        db.rpc('adjust_stock', {
          p_sku: c.sku,
          p_delta: c.delta,
          p_reason: 'erply stock sync',
          p_changed_by_email: 'erply-sync',
        }),
      ),
    )
    results.forEach((r, idx) => {
      if (r.status === 'rejected' || r.value.error) {
        errors.push({
          sku: chunk[idx].sku,
          message: r.status === 'rejected' ? String(r.reason) : r.value.error!.message,
        })
      } else {
        changed++
      }
    })
  }

  // Anchor AFTER this run's adjust_stock() writes, never at its start.
  //
  // The next run's baseline is "stock_qty as of this anchor". Anchored at the
  // start (as it was until 2026-10-21), the baseline excluded this run's own
  // adjustments, so the next run saw the same Erply change again and applied
  // it twice, then took it back twice: a 6-night cycle. FD400039 sat at a
  // steady 2,800 in Erply while the catalog went 1,000 -> 2,800 -> 4,600 ->
  // 2,800 -> 1,000 for a month; all 84 SKUs the sync touched since 09-25
  // oscillated, K229486 (live) dropping to 0 every sixth night.
  //
  // adjustment created_at comes from the DATABASE clock, so take the later
  // of our clock and the newest adjustment's timestamp -- clock skew must not
  // leave one of this run's writes on the wrong side of the anchor.
  const { data: newest } = await db
    .from('stock_adjustments')
    .select('created_at')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const anchor = new Date(Math.max(Date.now(), newest?.created_at ? Date.parse(newest.created_at) : 0)).toISOString()
  await db.from('erply_sync_state').update({ last_stock_sync_at: anchor }).eq('id', true)

  return { processed: stock.length, changed, skippedNoMatch, skippedUncounted, errors }
}
