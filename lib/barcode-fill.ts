// Barcode fill decisions for scripts/fill-barcodes.ts. Pure.
//
// FILL ONLY: a barcode is set where a product has none, in Erply and in the
// catalog. An existing barcode is never changed or "repaired", whatever its
// length or check digit (docs/memory/feedback-barcode-length-not-truncation.md):
// a supplier sheet disagreeing with a stored barcode is reported, not applied.
//
// A NEW 12- or 13-digit barcode whose check digit fails is refused by default:
// for a value copied from paperwork that is the sign of a typo (the T642196
// photo label printed 737979104682 for 737879104682, 2026-11-30). Other
// lengths are left unchecked, since this account has legitimate 11-digit ones.

/** Digits only; '' when nothing is left. */
export function normalizeBarcode(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\D/g, '')
}

/** Mod-10 check digit of a UPC-A (12) or EAN-13 (13); null for other lengths. */
export function checkDigitOk(barcode: string): boolean | null {
  if (!/^\d+$/.test(barcode) || (barcode.length !== 12 && barcode.length !== 13)) return null
  const d = barcode.split('').map(Number)
  const body = d.slice(0, -1)
  // Weights run 3,1,3,1... from the digit next to the check digit.
  const sum = body.reverse().reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === d[d.length - 1]
}

export interface FillFacts {
  sku: string
  barcode: string
  /** The catalog row's barcode, or undefined when the SKU isn't in the catalog. */
  catalogBarcode: string | null | undefined
  /** Erply's code2, or undefined when the SKU isn't in Erply. */
  erplyBarcode: string | null | undefined
  /** Other catalog SKUs already carrying this barcode. */
  catalogHolders: string[]
  /** The Erply SKU already carrying this barcode, if it isn't this one. */
  erplyHolder: string | null
  /** Another row of the same plan uses this barcode or this SKU. */
  duplicateInPlan: boolean
  allowBadCheckDigit?: boolean
}

/** Why this row can't be filled, or null when it can. */
export function fillBlocker(f: FillFacts): string | null {
  if (!f.barcode) return 'no barcode given'
  if (f.duplicateInPlan) return 'the SKU or barcode appears twice in the plan'
  if (f.catalogBarcode === undefined) return 'not in the catalog'
  if (f.erplyBarcode === undefined) return 'not in Erply'
  const cat = normalizeBarcode(f.catalogBarcode)
  const erp = normalizeBarcode(f.erplyBarcode)
  if (cat || erp) {
    return cat === f.barcode && erp === f.barcode
      ? 'already set to this barcode'
      : `already has a barcode (catalog "${cat}", Erply "${erp}"); existing barcodes are never changed`
  }
  if (checkDigitOk(f.barcode) === false && !f.allowBadCheckDigit) {
    return 'check digit fails (likely a typo); pass --allow-bad-check-digit only if the physical label confirms it'
  }
  if (f.erplyHolder) return `barcode already on ${f.erplyHolder} in Erply`
  if (f.catalogHolders.length) return `barcode already on ${f.catalogHolders.join(', ')} in the catalog`
  return null
}

/** Rows from a "sku,barcode[,why]" CSV or TSV (header optional, # comments skipped). */
export function parseFillPlan(text: string): { sku: string; barcode: string; why: string }[] {
  const out: { sku: string; barcode: string; why: string }[] = []
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const [sku = '', barcode = '', ...rest] = t.split(/\t|,/).map((s) => s.trim().replace(/^"|"$/g, ''))
    if (/^sku$/i.test(sku)) continue
    out.push({ sku, barcode: normalizeBarcode(barcode), why: rest.join(', ') })
  }
  return out
}
