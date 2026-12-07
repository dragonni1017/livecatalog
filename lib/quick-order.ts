// Quick Order text box and CSV upload: "SKU qty [unit]" lines.
//   ABC-123            -> 1 piece
//   ABC-123 24         -> 24 pieces (as before units existed)
//   ABC-123 2cs        -> 2 cases       ("2 cs", "2 case", "2 cases")
//   ABC-123, 3pk       -> 3 packs       ("3 pk", "3 pks", "3 pack", "3 packs", "3 box")
//   ABC-123 5pc        -> 5 pieces      ("5 pcs", "5 piece", "5 pieces", "5 ea")
// CSV rows are "SKU, Qty[, Unit]"; the unit can also be glued to the quantity.
// Sizes always come from the product's own name (lib/order-units.ts), the same
// rules as the Add button: a unit the product doesn't offer is refused with a
// message, never guessed. The cart gets pieces + the unit, like AddToCartButton.
import { formatQty, unitSizes, unitsOffered, type OrderUnit } from './order-units'

export interface ParsedLine {
  sku: string
  /** How many of `unit` the buyer asked for. */
  qty: number
  unit: OrderUnit
  /** Set when the line itself can't be read (unknown unit word). */
  error?: string
}

// "bx"/"box" is a pack here: names count packs per case as "bx/cs", and
// QuickBooks writes "48/box" for pieces per pack (lib/qb-pack.ts).
const UNIT_WORDS: Record<string, OrderUnit> = {
  pc: 'pc', pcs: 'pc', piece: 'pc', pieces: 'pc', ea: 'pc', each: 'pc', unit: 'pc', units: 'pc',
  pk: 'pack', pks: 'pack', pack: 'pack', packs: 'pack', bx: 'pack', box: 'pack', boxes: 'pack',
  cs: 'case', case: 'case', cases: 'case', ctn: 'case', carton: 'case', cartons: 'case',
}

/** "2cs" / "2" + "cs" / "2" -> { qty, unit }; null when there's no number. */
export function readQtyUnit(qtyToken: string | undefined, unitToken?: string): { qty: number; unit: OrderUnit; error?: string } | null {
  const raw = `${qtyToken ?? ''}${unitToken ? ' ' + unitToken : ''}`.trim()
  if (!raw) return { qty: 1, unit: 'pc' }
  const m = raw.match(/^(\d+)\s*([a-z]*)\.?$/i)
  if (!m) return null
  const qty = Math.max(1, parseInt(m[1], 10) || 1)
  const word = m[2].toLowerCase()
  if (!word) return { qty, unit: 'pc' }
  const unit = UNIT_WORDS[word]
  if (!unit) return { qty, unit: 'pc', error: `"${m[2]}" isn't a unit: use pc, pk or cs` }
  return { qty, unit }
}

/** The text box: one item per line, separated by spaces, commas or tabs. */
export function parseQuickOrderText(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/[\s,]+/).filter(Boolean)
    if (!parts.length) continue
    const [sku, qtyTok, unitTok] = parts
    const r = readQtyUnit(qtyTok, unitTok)
    if (!r) out.push({ sku, qty: 1, unit: 'pc', error: `couldn't read the quantity "${parts.slice(1).join(' ')}"` })
    else out.push({ sku, qty: r.qty, unit: r.unit, ...(r.error ? { error: r.error } : {}) })
  }
  return out
}

/** CSV: "SKU, Qty[, Unit]" per row (a header row "SKU,..." is skipped). */
export function parseQuickOrderCsv(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/[,\t;]/).map((s) => s.trim().replace(/^"|"$/g, '').trim())
    const sku = cells[0]
    if (!sku || sku.toLowerCase() === 'sku') continue
    const r = readQtyUnit(cells[1] || undefined, cells[2] || undefined)
    if (!r) continue // a row without a usable quantity is skipped, as before
    out.push({ sku: sku.toUpperCase(), qty: r.qty, unit: r.unit, ...(r.error ? { error: r.error } : {}) })
  }
  return out
}

const UNIT_NAME: Record<OrderUnit, string> = { pc: 'piece', pack: 'pack', case: 'case' }

/**
 * Pieces for a line, checked against the product's own name. A unit the
 * product isn't sold by gives a message instead (never a guessed size).
 */
export function resolveQuickOrderLine(
  sku: string,
  productName: string,
  qty: number,
  unit: OrderUnit,
): { pieces: number; unit: OrderUnit; unitSize: number; label: string } | { error: string } {
  if (unit === 'pc') return { pieces: qty, unit: 'pc', unitSize: 1, label: formatQty(qty, 'pc', 1) }
  const sizes = unitSizes(productName)
  const size = sizes[unit]
  if (!size) {
    const offered = unitsOffered(sizes)
    const how = offered.length === 1 ? 'is sold by the piece only' : `isn't sold by the ${UNIT_NAME[unit]}: order by the ${offered.map((u) => UNIT_NAME[u]).join(' or ')}`
    return { error: `${sku} ${how}` }
  }
  const pieces = qty * size
  return { pieces, unit, unitSize: size, label: formatQty(pieces, unit, size) }
}
