// Editing a product's SKU and barcode from Admin -> Products (2026-12-02).
// Pure checks; app/admin/api/products/identifiers writes Erply (the master:
// SKU = Erply `code`, barcode = `code2`) and then the catalog.

import { checkDigitOk, normalizeBarcode } from './barcode-fill.ts'

const SKU_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,39}$/

/** The new SKU, trimmed, or an error. */
export function checkNewSku(raw: unknown): { sku: string } | { error: string } {
  const sku = String(raw ?? '').trim()
  if (!SKU_RE.test(sku)) return { error: 'A SKU is 2-40 letters, digits, dots, dashes or underscores, starting with a letter or digit.' }
  return { sku }
}

/**
 * The new barcode, digits only, or an error. 8-14 digits; a 12- or 13-digit
 * one must pass its check digit (a failure is almost always a typo, e.g.
 * 737979104682 for 737879104682). 11-digit barcodes are legitimate here.
 */
export function checkNewBarcode(raw: unknown): { barcode: string } | { error: string } {
  const barcode = normalizeBarcode(String(raw ?? ''))
  if (barcode.length < 8 || barcode.length > 14) return { error: 'A barcode is 8-14 digits.' }
  if (checkDigitOk(barcode) === false) return { error: `${barcode}: the last digit doesn't match (check digit). Probably a typo.` }
  return { barcode }
}
