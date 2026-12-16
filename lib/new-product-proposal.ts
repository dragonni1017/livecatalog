/**
 * What the New products page proposes for a SKU that isn't in the catalog
 * yet, from what the app already knows about it. Pure, so the rules are
 * testable without Erply or the database:
 *
 *  - name        QuickBooks description, cleaned (lib/qb-descriptor.ts)
 *  - pack spec   QuickBooks figures when they state it (lib/qb-pack.ts), or
 *                N/pk + M/cs when M divides by N, the approved plush rule, a catalog neighbour with the same case
 *                count (lib/receiving.ts pickNeighbourSpec), or -- last --
 *                "one at a time" (1/pk N bx), flagged as an assumption
 *  - category    the category most of its catalog SKU neighbours are in
 *  - barcode     what the user typed or scanned, else a container line's UPC
 *  - carton      QuickBooks description figures (lib/qb-carton.ts), else a
 *                container line's
 *
 * Everything proposed is editable on the page before anything is created;
 * `notes` says where each guess came from.
 */
import { descriptorFromQbDesc } from './qb-descriptor'
import { buildSpec, parsePack, plushRule, soldByFromQbDesc } from './qb-pack'
import { parseMeasurements } from './qb-carton'
import { neighbourSkus, pickNeighbourSpec } from './receiving'
import { buildProductName } from './product-naming'

export interface ProposalInput {
  sku: string
  /** Typed or scanned on the page; wins over the container line's UPC. */
  givenBarcode?: string | null
  qb?: { salesDesc: string | null; fullName: string | null; salesPrice: number | null; barcode?: string | null } | null
  /** The most recent container line for this SKU, if any (shipment_lines). */
  shipmentLine?: {
    barcode: string | null
    piecesPerCase: number | null
    caseLengthIn: number | null
    caseWidthIn: number | null
    caseHeightIn: number | null
    caseWeightLb: number | null
  } | null
  /** Catalog products numbered near this SKU, with their category name. */
  neighbours: { sku: string; name: string; category: string | null }[]
}

export interface Proposal {
  sku: string
  descriptor: string
  piecesPerPack: number | null
  boxesPerCase: number | null
  soldBy: 'piece' | 'pack'
  category: string | null
  barcode: string | null
  caseLengthIn: number | null
  caseWidthIn: number | null
  caseHeightIn: number | null
  caseWeightLb: number | null
  qbPrice: number | null
  /** The full name, or null while the pack spec is incomplete. */
  name: string | null
  notes: string[]
}

/** One row of /admin/api/new-products/lookup's answer. */
export interface LookupRow {
  sku: string
  status: 'new' | 'in-catalog' | 'in-erply'
  existingName: string | null
  /** Another product already carries the proposed barcode. */
  barcodeTakenBy: string | null
  proposal: Proposal | null
}

/** What the page sends to /admin/api/new-products/create, one per product. */
export interface CreateRow {
  sku: string
  descriptor: string
  piecesPerPack: number
  boxesPerCase: number
  soldBy: 'piece' | 'pack'
  category: string
  barcode: string | null
  caseLengthIn: number | null
  caseWidthIn: number | null
  caseHeightIn: number | null
  caseWeightLb: number | null
}

/** The name the page will create, or null until descriptor and pack spec are filled. */
export function proposedName(p: Pick<Proposal, 'descriptor' | 'piecesPerPack' | 'boxesPerCase' | 'soldBy'>): string | null {
  if (!p.descriptor.trim() || !p.piecesPerPack || !p.boxesPerCase) return null
  return buildProductName({ descriptor: p.descriptor, piecesPerPack: p.piecesPerPack, boxesPerCase: p.boxesPerCase, soldBy: p.soldBy })
}

/**
 * Everything that must hold before ANY product in a batch is created, since a
 * product created in Erply can't be un-created from here. Returns one line per
 * problem; empty means the batch may go ahead. Erply-side checks (SKU or
 * barcode already in Erply) are the route's, since they need the API.
 */
export function checkCreateRows(
  rows: CreateRow[],
  ctx: { catalogSkus: Set<string>; catalogBarcodes: Map<string, string>; categories: string[] },
): string[] {
  const problems: string[] = []
  const seenSku = new Set<string>()
  const seenBarcode = new Map<string, string>()
  const cats = new Set(ctx.categories.map((c) => c.toLowerCase()))
  for (const r of rows) {
    const S = (r.sku ?? '').trim().toUpperCase()
    if (!S) { problems.push('A row has no SKU.'); continue }
    if (seenSku.has(S)) problems.push(`${r.sku}: listed twice.`)
    seenSku.add(S)
    if (ctx.catalogSkus.has(S)) problems.push(`${r.sku}: already in the catalog.`)
    if (!proposedName(r)) problems.push(`${r.sku}: needs a name and a whole-number pack size.`)
    if (![r.piecesPerPack, r.boxesPerCase].every((n) => Number.isInteger(n) && n > 0 && n <= 10000)) {
      problems.push(`${r.sku}: pieces per pack and packs per case must be whole numbers above 0.`)
    }
    if (!r.category || !cats.has(r.category.toLowerCase())) problems.push(`${r.sku}: pick a category.`)
    if (r.barcode) {
      if (!/^\d{8,14}$/.test(r.barcode)) problems.push(`${r.sku}: barcode "${r.barcode}" must be 8-14 digits.`)
      const holder = ctx.catalogBarcodes.get(r.barcode)
      if (holder && holder.toUpperCase() !== S) problems.push(`${r.sku}: barcode ${r.barcode} is already on ${holder}.`)
      const twin = seenBarcode.get(r.barcode)
      if (twin) problems.push(`${r.sku}: barcode ${r.barcode} is also on ${twin} in this list.`)
      seenBarcode.set(r.barcode, r.sku)
    }
    const dims = [r.caseLengthIn, r.caseWidthIn, r.caseHeightIn]
    if (dims.some((d) => d != null) && !dims.every((d) => d != null && d > 0)) {
      problems.push(`${r.sku}: give all three carton sides, or none.`)
    }
  }
  return problems
}

/** The category most neighbours share (nearest SKU breaks a tie), or null. */
export function neighbourCategory(sku: string, neighbours: ProposalInput['neighbours']): string | null {
  const near = new Set(neighbourSkus(sku))
  const m = /^([A-Za-z]+)(\d+)$/.exec(sku.trim())
  const counts = new Map<string, { n: number; dist: number }>()
  for (const nb of neighbours) {
    if (!nb.category || !near.has(nb.sku.toUpperCase())) continue
    const dist = m ? Math.abs(Number(nb.sku.slice(m[1].length)) - Number(m[2])) : 0
    const c = counts.get(nb.category) ?? { n: 0, dist }
    counts.set(nb.category, { n: c.n + 1, dist: Math.min(c.dist, dist) })
  }
  return [...counts.entries()].sort((a, b) => b[1].n - a[1].n || a[1].dist - b[1].dist)[0]?.[0] ?? null
}

export function proposeNewProduct(input: ProposalInput): Proposal {
  const notes: string[] = []
  const desc = input.qb?.salesDesc?.replace(/\s+/g, ' ').trim() ?? ''
  if (!input.qb) notes.push('Not in QuickBooks: type the name and pack size.')

  const descriptor = desc ? descriptorFromQbDesc(desc, input.sku).head : ''

  // Pack spec, strongest source first.
  let piecesPerPack: number | null = null
  let boxesPerCase: number | null = null
  let soldBy: 'piece' | 'pack' = 'piece'
  const { pack } = parsePack(desc)
  const built = buildSpec(pack)
  const perCase = pack.piecesPerCase ?? input.shipmentLine?.piecesPerCase ?? null
  if (built.spec && pack.perPack && pack.perCase) {
    piecesPerPack = pack.perPack
    boxesPerCase = pack.perCase
    soldBy = soldByFromQbDesc(desc) ?? 'piece'
    notes.push(`Pack size from QuickBooks ("${desc.slice(0, 60)}").`)
  } else if (pack.perPack && pack.piecesPerCase && pack.perCase == null && pack.piecesPerCase % pack.perPack === 0) {
    // "16/pk - 48/cs": bx = cs / pk when it divides (lib/pack-spec-plan.ts qb-derived).
    piecesPerPack = pack.perPack
    boxesPerCase = pack.piecesPerCase / pack.perPack
    notes.push(`Pack size worked out from QuickBooks: ${pack.perPack}/pk and ${pack.piecesPerCase}/cs.`)
  } else if (pack.piecesPerCase && plushRule(desc, input.qb?.fullName ?? '', pack).applies) {
    piecesPerPack = 1
    boxesPerCase = pack.piecesPerCase
    notes.push('Plush sold one at a time (approved plush rule).')
  } else if (perCase) {
    const nb = pickNeighbourSpec(input.sku, perCase, input.neighbours)
    if (nb) {
      piecesPerPack = nb.piecesPerPack
      boxesPerCase = nb.boxesPerCase
      soldBy = nb.caseTotal === nb.boxesPerCase && nb.piecesPerPack > 1 ? 'pack' : 'piece'
      notes.push(`Pack size copied from ${nb.sku} (${nb.count} nearby SKU${nb.count > 1 ? 's' : ''} with ${perCase}/cs) — check it fits.`)
    } else {
      piecesPerPack = 1
      boxesPerCase = perCase
      notes.push(`Only the case count is known (${perCase}/cs): assumed sold one at a time — check.`)
    }
  } else {
    notes.push('No case count anywhere: fill in the pack size.')
  }

  const category = neighbourCategory(input.sku, input.neighbours)
  if (!category) notes.push('No category guess: pick one.')

  // Typed or scanned, else a container line's UPC, else the barcode on the
  // QuickBooks item (migration 0119, 2026-12-16). Digits only; a QuickBooks
  // value that isn't a plausible barcode (8-14 digits) isn't used.
  const given = input.givenBarcode?.replace(/\D/g, '') || null
  const fromContainer = input.shipmentLine?.barcode?.replace(/\D/g, '') || null
  const qbDigits = input.qb?.barcode?.replace(/\D/g, '') || ''
  const barcodeFromQb = /^\d{8,14}$/.test(qbDigits) ? qbDigits : null
  const barcode = given ?? fromContainer ?? barcodeFromQb
  if (!given && fromContainer) notes.push('Barcode from a container list.')
  else if (!given && barcodeFromQb) notes.push('Barcode from QuickBooks.')
  if (!barcode) notes.push(input.qb?.barcode && !barcodeFromQb ? `QuickBooks barcode "${input.qb.barcode}" isn't 8-14 digits: scan or type the real one.` : 'No barcode: scan or type one if the item has it.')

  let carton = { l: null as number | null, w: null as number | null, h: null as number | null, lb: null as number | null }
  const fromQb = desc ? parseMeasurements(desc).m : null
  if (fromQb && fromQb.case_length_in) {
    carton = { l: fromQb.case_length_in, w: fromQb.case_width_in, h: fromQb.case_height_in, lb: fromQb.case_weight_lb }
  } else if (input.shipmentLine?.caseLengthIn) {
    const s = input.shipmentLine
    carton = { l: s.caseLengthIn, w: s.caseWidthIn, h: s.caseHeightIn, lb: s.caseWeightLb }
    notes.push('Carton size from a container list.')
  }

  const proposal: Proposal = {
    sku: input.sku,
    descriptor,
    piecesPerPack,
    boxesPerCase,
    soldBy,
    category,
    barcode,
    caseLengthIn: carton.l,
    caseWidthIn: carton.w,
    caseHeightIn: carton.h,
    caseWeightLb: carton.lb,
    qbPrice: input.qb?.salesPrice && input.qb.salesPrice > 0 ? input.qb.salesPrice : null,
    name: null,
    notes,
  }
  proposal.name = proposedName(proposal)
  return proposal
}
