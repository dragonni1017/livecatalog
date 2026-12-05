// Order by piece / pack / case. The unit only changes the QUANTITY a customer
// types; quantities are stored, priced, stocked and sent to QuickBooks in
// pieces as before (2 cases of 120 = 240 pieces at the same per-piece price).
// Sizes come from the product's own name (lib/pack.ts), never the client.
import { extractPackSpec } from './pack'

export type OrderUnit = 'pc' | 'pack' | 'case'
export const ORDER_UNITS: readonly OrderUnit[] = ['pc', 'pack', 'case']

/** Pieces in one pack / one case; null = that unit isn't offered. */
export interface UnitSizes {
  pack: number | null
  case: number | null
}

export const PIECE_ONLY: UnitSizes = { pack: null, case: null }

/**
 * Unit sizes from a product name's pack spec ("12/pk 10bx/cs cs.120").
 * Only offered when the spec agrees with itself: "cs.N" missing, or N equal to
 * per-pack x boxes-per-case. In about 200 names N is the box count instead
 * ("20/pk 50bx/cs cs.50", "12/pk 45bx/cs cs.45pk"), so whether a "piece" there
 * is one item or one pack is unclear; those stay piece-only rather than guess
 * a case size wrong by a factor of the pack size.
 */
export function unitSizes(name: string | null | undefined): UnitSizes {
  const spec = extractPackSpec(name)
  if (!spec) return PIECE_ONLY
  const perPack = Number(spec.match(/(\d+)\s*\/\s*pk/i)?.[1] ?? 0)
  const boxes = Number(spec.match(/(\d+)\s*bx\s*\/\s*cs/i)?.[1] ?? 0)
  if (perPack < 1 || boxes < 1) return PIECE_ONLY
  const perCase = perPack * boxes
  // The full name, not just the spec: the spec regex stops at the digits, so
  // a glued "cs.45pk" would otherwise read as a plain "cs.45".
  const cs = String(name).match(/cs\.(\d+)([a-z]*)/i)
  if (cs && (cs[2] !== '' || Number(cs[1]) !== perCase)) return PIECE_ONLY
  const pack = perPack > 1 ? perPack : null
  const kase = perCase > 1 && perCase > (pack ?? 1) ? perCase : null
  return { pack, case: kase }
}

export function unitsOffered(sizes: UnitSizes): OrderUnit[] {
  return ORDER_UNITS.filter((u) => u === 'pc' || sizes[u] !== null)
}

/** Pack when a product has one, else piece. */
export function defaultUnit(sizes: UnitSizes): OrderUnit {
  return sizes.pack ? 'pack' : 'pc'
}

/** Pieces in one of `unit` (1 for pc or a unit the product doesn't offer). */
export function piecesPer(unit: OrderUnit | null | undefined, sizes: UnitSizes): number {
  if (unit === 'pack' || unit === 'case') return sizes[unit] ?? 1
  return 1
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const pcs = (n: number) => plural(n, 'pc', 'pcs')

/**
 * "5 pcs", "1 pack (12 pcs)", "2 cases (240 pcs)". Falls back to pieces when
 * there's no unit or the pieces aren't a whole number of it.
 */
export function formatQty(pieces: number, unit?: OrderUnit | null, size?: number | null): string {
  if ((unit === 'pack' || unit === 'case') && size && size > 1 && pieces % size === 0) {
    const n = pieces / size
    return `${unit === 'pack' ? plural(n, 'pack', 'packs') : plural(n, 'case', 'cases')} (${pcs(pieces)})`
  }
  return pcs(pieces)
}

/**
 * Like formatQty but null for plain pieces, so displays that already show a
 * bare quantity ("4 ×") stay exactly as they were for piece orders.
 */
export function unitLabel(pieces: number, unit?: OrderUnit | null, size?: number | null): string | null {
  if (unit !== 'pack' && unit !== 'case') return null
  const label = formatQty(pieces, unit, size)
  return label === pcs(pieces) ? null : label
}

/**
 * The same product added again: pieces add up; the unit stays one that the
 * total is a whole number of (the new one first), else pieces.
 */
export function mergeUnits(
  a: { qty: number; unit?: OrderUnit; unitSize?: number },
  b: { qty: number; unit?: OrderUnit; unitSize?: number },
): { qty: number; unit?: OrderUnit; unitSize?: number } {
  const qty = a.qty + b.qty
  for (const c of [b, a]) {
    if ((c.unit === 'pack' || c.unit === 'case') && c.unitSize && c.unitSize > 1 && qty % c.unitSize === 0) {
      return { qty, unit: c.unit, unitSize: c.unitSize }
    }
  }
  return { qty, unit: 'pc', unitSize: 1 }
}

/**
 * Server side: the unit to store for an order line, checked against the
 * product's own name. The client's unit is only a display choice: a unit the
 * product doesn't offer, or pieces that aren't a whole number of it, are
 * stored as plain pieces. Sizes never come from the client.
 */
export function resolveOrderUnit(
  productName: string | null | undefined,
  unit: unknown,
  pieces: number,
): { unit: OrderUnit; size: number } {
  const sizes = unitSizes(productName)
  if ((unit === 'pack' || unit === 'case') && sizes[unit] && pieces % sizes[unit]! === 0) {
    return { unit, size: sizes[unit]! }
  }
  return { unit: 'pc', size: 1 }
}
