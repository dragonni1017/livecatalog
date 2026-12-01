/**
 * Which shipment lines may be created as products, and which may have their
 * stock registered.
 *
 * Pulled out of the routes as pure predicates because the two rules have to
 * agree: a line that gets created must become stock-appliable in the same
 * pass, or a container's new products land in the catalog with their pieces
 * stranded — the gap that made receiving two half-workflows instead of one.
 */

import { roundCentsToQuarterSkip75 } from './order-rules.ts'
import { packSpecConvention, parseProductName } from './product-naming.ts'

export interface ReceivingLine {
  match_status: string
  qty_received: number
  applied_at: string | null
  erply_created_product_id: number | null
  proposed_name?: string | null
  proposed_category?: string | null
  proposed_price_cents?: number | null
}

/**
 * Stock may be registered for a line only when the SKU is known to exist
 * (`matched`), some pieces actually arrived, and it hasn't already been
 * applied — `applied_at` is the one-way fact that stops a second add, since
 * Erply's registration API is a delta.
 *
 * A freshly created product qualifies: the create step re-resolves its line
 * to `matched`, because the SKU now exists in Erply.
 *
 * `barcode_mismatch` never qualifies. That status means the SKU IS in the
 * catalog but the sheet's UPC disagrees with the barcode on file, which in
 * this business has meant a wrong SKU mapping often enough to be worth a
 * human look (see docs/memory on barcode collisions). Adding stock to the
 * wrong product is not something a later sync corrects.
 */
export function isStockAppliable(line: ReceivingLine): boolean {
  return line.match_status === 'matched' && line.qty_received > 0 && !line.applied_at
}

/**
 * A product may be created only for a SKU that isn't in the catalog at all.
 *
 * Deliberately excludes `barcode_mismatch`: that SKU already exists, so
 * creating it would either be rejected by Erply as a duplicate code or, worse,
 * produce a second product for the same item. It also excludes anything
 * already created, which is what makes the create step safe to retry.
 */
export function isCreatable(line: ReceivingLine): boolean {
  return line.match_status === 'unmatched_sku' && !line.erply_created_product_id
}

/**
 * Whether a creatable line has everything Erply needs. Kept next to the
 * predicates so the UI's enable/disable logic and the route's validation
 * can't drift apart.
 */
export function missingForCreate(line: ReceivingLine): string[] {
  const missing: string[] = []
  if (!line.proposed_name) missing.push('name')
  if (!line.proposed_category) missing.push('category')
  if (line.proposed_price_cents == null) missing.push('price')
  return missing
}

export interface ReceivingShipment {
  status: string
}

/**
 * Why a shipment may NOT be deleted — empty means it may.
 *
 * Deleting is for a shipment staged against rules that have since changed:
 * `match_status` is decided once at staging and never revisited, and the
 * unique `file_hash` means re-uploading the same workbook reopens the same
 * stale rows rather than reclassifying them. `abandoned` doesn't help either,
 * because the POST lookup doesn't filter on status — so without this, a stale
 * shipment can only be cleared in the SQL editor. That happened for real on
 * EMCU8323054: staged hours before the SKU-casing fix, it had frozen
 * `p273762` as unmatched and would have created a duplicate of the existing
 * P273762 (docs/memory/project-containers-20260917.md).
 *
 * What it is NOT for is undoing a receipt. Registered stock and created
 * products are one-way facts that live in Erply, and these rows are the only
 * record that they happened — deleting that record wouldn't reverse the
 * action, just hide it, and the next upload of the same file would happily
 * register the whole container a second time. So any irreversible work at all
 * blocks the delete, and the reasons are returned rather than collapsed into
 * a boolean so the caller can say which one applies.
 */
export function blockersForDelete(shipment: ReceivingShipment, lines: ReceivingLine[]): string[] {
  const blockers: string[] = []
  if (shipment.status === 'applied') blockers.push('the shipment is marked applied')

  const applied = lines.filter((l) => l.applied_at).length
  if (applied > 0) blockers.push(`${applied} line(s) have already had their stock registered in Erply`)

  const created = lines.filter((l) => l.erply_created_product_id).length
  if (created > 0) blockers.push(`${created} line(s) created a product in Erply`)

  return blockers
}

// ── Duplicate-apply guards ───────────────────────────────────────────────────
//
// The three guards already in apply/route.ts (status, per-line applied_at,
// unique file_hash) all reason about ONE shipment row, so neither of the
// duplicates that actually happened on 2026-09-23 was visible to them:
//
//  - the supplier sends an "Original List" and an "Arrival List" for the same
//    container, so the two files differ and file_hash correctly does not
//    match -- 165,896 pieces of near-miss;
//  - scripts/add-stock-from-arrival-lists.mjs had already stocked container
//    EGSU9509206 on 2026-09-03 and left no shipments row at all, so from the
//    app's point of view it had never been received -- 5,200 pieces really
//    were added twice.
//
// Both predicates below are pure so the screen and the route decide
// identically, the same reason isStockAppliable/isCreatable live here.
// See docs/RECEIVING-DUPLICATE-GUARDS-SCOPE.md.

/**
 * The container id out of a supplier file name, e.g.
 * "2026-09 ETD 0904 697ctn Arrival List ETA 09-17-2026 Cntr#EGSU8096690 MBL#..."
 * -> "EGSU8096690".
 *
 * Derived rather than typed: `container_ref` has existed since migration 0048
 * and was null on all 9 shipments, because the only thing that set it was an
 * optional text box. Every file name in this workflow carries the container.
 */
export function containerRefFromFileName(fileName: string): string | null {
  // Case-insensitive: at least one real file writes "cntr#" in lower case.
  // Requiring letters-then-digits is what skips the carton count in
  // "Cntr#EGSU8749711 cntr#762" -- and since exec takes the first match,
  // the real container wins even when the decoy comes first.
  const m = /Cntr#\s*([A-Za-z]{3,4}\s?\d{6,7})/i.exec(fileName)
  if (!m) return null
  return m[1].replace(/\s+/g, '').toUpperCase()
}

// ── QuickBooks price -> Retail ───────────────────────────────────────────────

/**
 * QuickBooks Desktop still holds the pre-2026-08-04 base price; the catalog
 * (and Erply) price is Retail = base x 2.4, rounded to the storefront's
 * quarter stops (docs/memory/project-retail-anchor-pricing-flip.md). Checked
 * 2026-11-24 across 2,339 SKUs priced in both: this reproduces the catalog
 * price exactly for 1,877 (80%); the rest were priced by hand. So it's a
 * starting suggestion for the intended price, never applied unreviewed.
 */
export const QB_TO_RETAIL = 2.4

export function retailCentsFromQb(qbDollars: number): number {
  return roundCentsToQuarterSkip75(Math.round(qbDollars * 100) * QB_TO_RETAIL)
}

// ── Pack spec from catalog neighbours ────────────────────────────────────────

/** How far either side of a SKU's number to look for catalog neighbours. */
export const NEIGHBOUR_RADIUS = 10

/**
 * SKUs numbered near this one with the same letter prefix and digit width:
 * F287625 -> F287615..F287635. New colourways land next to the run they
 * belong to, so these are the products most likely packed the same way.
 * Empty for a SKU that isn't letters-then-digits (P273810-60CM).
 */
export function neighbourSkus(sku: string, radius = NEIGHBOUR_RADIUS): string[] {
  const m = /^([A-Za-z]+)(\d+)$/.exec(sku.trim())
  if (!m) return []
  const [, prefix, digits] = m
  const n = Number(digits)
  const out: string[] = []
  for (let k = n - radius; k <= n + radius; k++) {
    if (k === n || k < 0) continue
    const s = String(k).padStart(digits.length, '0')
    if (s.length === digits.length) out.push(`${prefix.toUpperCase()}${s}`)
  }
  return out
}

export interface NeighbourSpec {
  /** Nearest catalog SKU carrying the chosen spec. */
  sku: string
  piecesPerPack: number
  boxesPerCase: number
  caseTotal: number
  /** How many neighbours share this exact spec. */
  count: number
}

/**
 * The pack spec most of this SKU's catalog neighbours use, among those whose
 * cs.N equals the packing list's per-case figure. That figure is cs.N under
 * both naming conventions (pieces per case, or packs per case), so it can't
 * borrow a 60/cs spec for a 150/cs item. Ties go to the nearest SKU. On
 * BSIU8114429 it gives "20/pk 60bx/cs cs.60" for all 17 floral papers.
 */
export function pickNeighbourSpec(
  sku: string,
  sheetPerCase: number | null,
  catalog: { sku: string; name: string }[],
): NeighbourSpec | null {
  if (!sheetPerCase) return null
  const m = /^([A-Za-z]+)(\d+)$/.exec(sku.trim())
  if (!m) return null
  const n = Number(m[2])
  const wanted = new Set(neighbourSkus(sku))
  const groups = new Map<string, NeighbourSpec & { dist: number }>()
  for (const p of catalog) {
    if (!wanted.has(p.sku.toUpperCase())) continue
    const spec = parseProductName(p.name).spec
    if (!spec || spec.piecesPerCase !== sheetPerCase || packSpecConvention(spec) === 'inconsistent') continue
    const key = `${spec.piecesPerPack}|${spec.boxesPerCase}|${spec.piecesPerCase}`
    const dist = Math.abs(Number(p.sku.slice(m[1].length)) - n)
    const g = groups.get(key)
    if (!g) {
      groups.set(key, { sku: p.sku, piecesPerPack: spec.piecesPerPack, boxesPerCase: spec.boxesPerCase, caseTotal: spec.piecesPerCase, count: 1, dist })
    } else {
      g.count++
      if (dist < g.dist) Object.assign(g, { sku: p.sku, dist })
    }
  }
  const best = [...groups.values()].sort((a, b) => b.count - a.count || a.dist - b.dist)[0]
  if (!best) return null
  return { sku: best.sku, piecesPerPack: best.piecesPerPack, boxesPerCase: best.boxesPerCase, caseTotal: best.caseTotal, count: best.count }
}

/**
 * The pack size in words, for the Receiving screen. Says which unit is sold
 * and counted in stock — the case count (cs.#) is always in that unit:
 *   20/pk 60bx/cs cs.60  -> sold by the pack (floral paper)
 *   12/pk 10bx/cs cs.120 -> sold by the piece
 * Null when the figures are incomplete or fit neither convention.
 */
export function describePackSpec(pk: number, bx: number, cs: number): string | null {
  if (![pk, bx, cs].every((n) => Number.isInteger(n) && n > 0)) return null
  const convention = packSpecConvention({ piecesPerPack: pk, boxesPerCase: bx, piecesPerCase: cs, caseUnit: null })
  const pcs = (pk * bx).toLocaleString()
  if (convention === 'either') return `Sold by the piece: 1 case = ${cs.toLocaleString()} pcs. Stock counts pieces.`
  if (convention === 'pack') {
    return `Sold by the pack: 1 case = ${bx} packs of ${pk} (${pcs} pcs). Stock counts packs.`
  }
  if (convention === 'piece') {
    return `Sold by the piece: 1 case = ${bx} packs of ${pk} = ${pcs} pcs. Stock counts pieces.`
  }
  return null
}

// ── Same container, different file ───────────────────────────────────────────

/**
 * Share of lines (same SKU AND same shipped quantity) two packing lists must
 * have in common to be called the same container. An Original List and its
 * Arrival List differ by a handful of corrected lines; two genuinely
 * different containers that happen to carry the same SKUs almost never ship
 * them in identical quantities.
 */
export const SAME_CONTAINER_SHARE = 0.8

export interface PriorShipmentLine {
  shipment_id: string
  sku: string
  qty_shipped: number
}

export interface ContentMatch {
  shipmentId: string
  matched: number
  share: number
}

/**
 * Earlier shipments whose lines largely repeat this file's lines. The
 * container-number check can't see a file whose name has no "Cntr#", and the
 * file_hash check misses a re-export with a few edited cells; this catches
 * both. Share is measured against the LARGER of the two line counts so a
 * small file can't "match" a big container it only overlaps.
 *
 * `prior` only needs the rows whose SKU appears in `lines`; `priorLineCounts`
 * supplies each earlier shipment's full size.
 */
export function findContentMatches(
  lines: { sku: string; qtyShipped: number }[],
  prior: PriorShipmentLine[],
  priorLineCounts: Map<string, number>,
  threshold = SAME_CONTAINER_SHARE,
): ContentMatch[] {
  if (lines.length === 0) return []
  const wanted = new Set(lines.map((l) => `${l.sku.toUpperCase()}|${l.qtyShipped}`))
  const hits = new Map<string, Set<string>>()
  for (const row of prior) {
    const key = `${row.sku.toUpperCase()}|${row.qty_shipped}`
    if (!wanted.has(key)) continue
    const set = hits.get(row.shipment_id)
    if (set) set.add(key)
    else hits.set(row.shipment_id, new Set([key]))
  }
  const out: ContentMatch[] = []
  for (const [shipmentId, keys] of hits) {
    const size = Math.max(lines.length, priorLineCounts.get(shipmentId) ?? 0)
    const share = keys.size / size
    if (share >= threshold) out.push({ shipmentId, matched: keys.size, share })
  }
  return out.sort((a, b) => b.share - a.share)
}

export interface PriorRegistrationRow {
  productId: number
  amount: number
  documentId: number
  date: string
}

export interface IntendedRegistration {
  sku: string
  productId: number
  addQty: number
}

export interface DuplicateRegistration extends IntendedRegistration {
  documentId: number
  date: string
}

/**
 * Rows this apply would write that Erply has already registered at the SAME
 * quantity.
 *
 * Equal quantity is the whole signal, and it is not a guess: it is the rule
 * scripts/writeoff-double-added-stock.mjs was run against real data with on
 * 2026-09-23, where it caught all four genuine duplicates and correctly left
 * P273810-60cm alone -- that SKU was registered 1,056 then 372, two real
 * arrivals of the same product. Same product + same amount means one shipment
 * keyed twice; a different amount means it genuinely came on two containers.
 *
 * Deliberately advisory. Two real shipments CAN carry an identical quantity
 * (a full case pack is a round number), so the caller warns and asks rather
 * than blocking -- see the confirm flags on apply/route.ts.
 */
export function findDuplicateRegistrations(
  intended: IntendedRegistration[],
  prior: PriorRegistrationRow[],
): DuplicateRegistration[] {
  const byProduct = new Map<number, PriorRegistrationRow[]>()
  for (const row of prior) {
    const list = byProduct.get(row.productId)
    if (list) list.push(row)
    else byProduct.set(row.productId, [row])
  }

  const hits: DuplicateRegistration[] = []
  for (const item of intended) {
    const matches = (byProduct.get(item.productId) ?? []).filter((p) => p.amount === item.addQty)
    if (matches.length === 0) continue
    // Most recent prior registration is the useful one to show.
    const latest = matches.reduce((a, b) => (a.date >= b.date ? a : b))
    hits.push({ ...item, documentId: latest.documentId, date: latest.date })
  }
  return hits
}

// ── Per-container progress ───────────────────────────────────────────────────

export interface SummaryLine extends ReceivingLine {
  sku: string
  invoice_line_no?: number | null
}

/** What the catalog knows about a SKU this shipment created. */
export interface SummaryProduct {
  price_cents: number | null
  image_url: string | null
}

export interface ShipmentProgress {
  /** Lines that need a product created before their stock can be registered. */
  toCreate: number
  created: number
  /** Of the lines still to create, how many have each field Erply needs. */
  named: number
  categorised: number
  /** Any line joined to a Commercial Invoice line. */
  hasInvoice: boolean
  /** Lines whose stock may still be registered, and what that is worth. */
  appliable: number
  appliablePieces: number
  /** Per-line confirmations actually recorded (see the apply route). */
  linesConfirmed: number
  /** Created SKUs, measured against the catalog rather than this shipment. */
  inCatalog: number
  withPhoto: number
  priced: number
  /**
   * Created SKUs whose catalog price disagrees with the price someone typed
   * during receiving. Pricing happens by hand in Erply, so nothing otherwise
   * connects the intent to the result -- a typo or a skipped row is invisible.
   */
  priceMismatch: number
  /** Created SKUs with no intended price recorded at all. */
  noPriceIntent: number
}

/**
 * One container's state, as a projection of rows that already exist.
 *
 * Exists because there was no single place that said where a container was:
 * answering it meant querying by hand, and on 2026-09-23 that produced a
 * confidently wrong answer twice. Pure, and living beside the predicates it
 * reports on, so the screen cannot drift from the rules the routes enforce.
 *
 * `productsBySku` is keyed UPPER-CASE and only needs to contain the SKUs this
 * shipment created; a SKU absent from it simply counts as not in the catalog.
 */
/**
 * Intended price (typed during receiving, stored on the line) against the
 * catalog price, which mirrors Erply after a sync.
 *
 * Only counts a disagreement once BOTH numbers exist: a product not yet
 * priced in Erply is simply unpriced, which the priced count already says,
 * and calling it a mismatch too would report one gap twice.
 *
 * A SKU can appear on two lines (K229582 really did ship on two containers),
 * so the intent used is the first non-zero one. Two lines disagreeing about
 * what a product should cost is not a case worth modelling -- it is one
 * product.
 */
function priceAgreement(
  createdLines: SummaryLine[],
  productsBySku: Map<string, SummaryProduct>,
): { priceMismatch: number; noPriceIntent: number } {
  const intentBySku = new Map<string, number>()
  for (const l of createdLines) {
    const sku = l.sku.toUpperCase()
    const cents = l.proposed_price_cents ?? 0
    if (cents > 0 && !intentBySku.has(sku)) intentBySku.set(sku, cents)
  }

  let priceMismatch = 0
  let noPriceIntent = 0
  for (const sku of new Set(createdLines.map((l) => l.sku.toUpperCase()))) {
    const intended = intentBySku.get(sku)
    if (!intended) { noPriceIntent++; continue }
    const actual = productsBySku.get(sku)?.price_cents ?? 0
    if (actual > 0 && actual !== intended) priceMismatch++
  }
  return { priceMismatch, noPriceIntent }
}

export function summariseShipment(
  lines: SummaryLine[],
  productsBySku: Map<string, SummaryProduct>,
): ShipmentProgress {
  const creatable = lines.filter(isCreatable)
  const createdLines = lines.filter((l) => l.erply_created_product_id)
  const appliableLines = lines.filter(isStockAppliable)

  // Measured on the catalog, not on the shipment: creating a product in Erply
  // does not put it in the catalog, and that gap is the thing worth seeing.
  const createdSkus = [...new Set(createdLines.map((l) => l.sku.toUpperCase()))]
  const products = createdSkus.map((s) => productsBySku.get(s)).filter((p): p is SummaryProduct => !!p)

  return {
    toCreate: creatable.length,
    created: createdLines.length,
    named: creatable.filter((l) => l.proposed_name).length,
    categorised: creatable.filter((l) => l.proposed_category).length,
    hasInvoice: lines.some((l) => l.invoice_line_no != null),
    appliable: appliableLines.length,
    appliablePieces: appliableLines.reduce((n, l) => n + (l.qty_received ?? 0), 0),
    linesConfirmed: lines.filter((l) => l.applied_at).length,
    inCatalog: products.length,
    withPhoto: products.filter((p) => p.image_url).length,
    priced: products.filter((p) => (p.price_cents ?? 0) > 0).length,
    ...priceAgreement(createdLines, productsBySku),
  }
}
