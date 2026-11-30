/**
 * The text box on /admin/new-products: one product per line, "SKU" or
 * "SKU barcode" (tab, comma or spaces between), as pasted from a sheet or
 * typed with a barcode scanner. Blank lines and duplicate SKUs are dropped
 * (first one wins); a "barcode" that isn't 8-14 digits is ignored rather than
 * guessed at.
 */
export interface NewProductLine {
  sku: string
  barcode: string | null
}

export function parseNewProductLines(text: string): NewProductLine[] {
  const out: NewProductLine[] = []
  const seen = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const parts = raw.trim().split(/[\t,]+|\s{2,}|\s+(?=\d{8,14}\s*$)/).map((s) => s.trim()).filter(Boolean)
    const sku = parts[0]
    if (!sku || !/^[A-Za-z0-9][A-Za-z0-9-]{1,30}$/.test(sku)) continue
    const key = sku.toUpperCase()
    if (seen.has(key)) continue
    seen.add(key)
    const digits = parts[1]?.replace(/\D/g, '') ?? ''
    out.push({ sku, barcode: /^\d{8,14}$/.test(digits) ? digits : null })
  }
  return out
}
