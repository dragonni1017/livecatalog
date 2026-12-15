// Product pick bins (migration 0118): which bin each product is picked from,
// loaded from the warehouse's SKU-to-bin spreadsheet on /admin/bins/assign.
// One pick bin per product (decided 2026-12-15). Pure planning here; the
// route reads products and bins and applies the plan.

export interface BinRef {
  id: string
  code: string
  status: string
}

export interface ProductRef {
  id: string
  sku: string
  pick_bin_id: string | null
}

export interface BinChange {
  productId: string
  sku: string
  /** Current bin code, or null when unassigned. */
  from: string | null
  to: string
  toBinId: string
}

export interface BinPlan {
  changes: BinChange[]
  /** Already in that bin. */
  unchanged: number
  unknownSkus: string[]
  unknownBins: { sku: string; bin: string }[]
  /** Bins Erply has archived: not assigned. */
  archivedBins: { sku: string; bin: string }[]
  /** The same SKU listed with different bins: not assigned. */
  conflicts: { sku: string; bins: string[] }[]
  /** Rows with no SKU or no bin, skipped. */
  blank: number
  /** Matched only by ignoring leading zeros (the sheet had "1-1-2" for "01-01-2"). */
  repadded: number
}

export const MAX_BIN_ROWS = 10000

const key = (s: string) => s.trim().toUpperCase()

/**
 * A bin code compared without leading zeros in its number parts: the live
 * codes are "03-02-2" (461 bins) and "0708-09-1" (55), and a spreadsheet
 * that read them as numbers can drop the zeros ("3-2-2", "708-9-1"). No two
 * of the 518 bins clash this way (checked 2026-12-15). Named areas
 * ("receiving_area") just compare case-insensitively.
 */
export function binCodeKey(code: string): string {
  return key(code)
    .split('-')
    .map((p) => (/^\d+$/.test(p) ? String(Number(p)) : p))
    .join('-')
}

export function planBinAssignment(
  rows: { sku: string; bin: string }[],
  products: ProductRef[],
  bins: BinRef[],
): BinPlan {
  const bySku = new Map(products.map((p) => [key(p.sku), p]))
  const byCode = new Map(bins.map((b) => [binCodeKey(b.code), b]))
  const codeById = new Map(bins.map((b) => [b.id, b.code]))

  // One wanted bin per SKU (by binCodeKey, so "1-1-2" and "01-01-2" are the
  // same bin); a SKU listed with two different bins is a conflict.
  const wanted = new Map<string, Map<string, string>>()
  let blank = 0
  for (const r of rows) {
    const sku = key(String(r.sku ?? ''))
    const bin = key(String(r.bin ?? ''))
    if (!sku || !bin) {
      blank++
      continue
    }
    if (!wanted.has(sku)) wanted.set(sku, new Map())
    const forSku = wanted.get(sku)!
    if (!forSku.has(binCodeKey(bin))) forSku.set(binCodeKey(bin), bin)
  }

  const plan: BinPlan = { changes: [], unchanged: 0, unknownSkus: [], unknownBins: [], archivedBins: [], conflicts: [], blank, repadded: 0 }
  for (const [sku, set] of wanted) {
    const product = bySku.get(sku)
    if (!product) {
      plan.unknownSkus.push(sku)
      continue
    }
    if (set.size > 1) {
      plan.conflicts.push({ sku: product.sku, bins: [...set.values()] })
      continue
    }
    const [[norm, typed]] = [...set]
    const bin = byCode.get(norm)
    if (bin && key(bin.code) !== typed) plan.repadded++
    if (!bin) {
      plan.unknownBins.push({ sku: product.sku, bin: typed })
      continue
    }
    if (bin.status !== 'ACTIVE') {
      plan.archivedBins.push({ sku: product.sku, bin: bin.code })
      continue
    }
    if (product.pick_bin_id === bin.id) {
      plan.unchanged++
      continue
    }
    plan.changes.push({
      productId: product.id,
      sku: product.sku,
      from: product.pick_bin_id ? codeById.get(product.pick_bin_id) ?? null : null,
      to: bin.code,
      toBinId: bin.id,
    })
  }
  return plan
}

/**
 * Finds the SKU and bin columns in a sheet's rows (header names vary:
 * "SKU" / "Item" / "Item #", "Bin" / "Location" / "Bin code"). Pure.
 */
export function rowsFromSheet(records: Record<string, unknown>[]): { rows: { sku: string; bin: string }[] } | { error: string } {
  if (!records.length) return { error: 'The sheet is empty.' }
  const headers = Object.keys(records[0])
  const find = (re: RegExp) => headers.find((h) => re.test(h.trim()))
  const skuCol = find(/^(sku|item(\s*(#|no\.?|number|code))?|product\s*code)$/i)
  const binCol = find(/^(bin(\s*(code|location))?|location|pick\s*bin)$/i)
  if (!skuCol || !binCol) {
    return { error: `Couldn't find the columns: the sheet needs a "SKU" column and a "Bin" column (found: ${headers.join(', ') || 'none'}).` }
  }
  if (records.length > MAX_BIN_ROWS) return { error: `At most ${MAX_BIN_ROWS.toLocaleString()} rows at once.` }
  return { rows: records.map((r) => ({ sku: String(r[skuCol] ?? '').trim(), bin: String(r[binCol] ?? '').trim() })) }
}
