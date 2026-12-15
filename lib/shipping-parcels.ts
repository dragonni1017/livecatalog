// The boxes an order ships in, for carrier rates (lib/shippo.ts). Suggested
// from each product's carton (products.case_*_in / case_weight_lb, measured
// since 2026-09-11) and case size (lib/order-units.ts): one box per full
// case, and one estimated box for leftover pieces (the carton's size, weight
// in proportion). Products without a case size or measurements are listed so
// the office can type the box in. Staff can edit every box before quoting.

import { unitSizes } from './order-units'
import type { Parcel } from './shippo'

/** Carriers' parcel limit (UPS / FedEx / USPS ground): heavier goes freight. */
export const MAX_PARCEL_LB = 150
export const MAX_PARCELS = 40

export interface SuggestedParcel extends Parcel {
  /** Which product and case it is, for the office. */
  note: string
  /** A partial case: size is the full carton, weight in proportion. */
  estimated: boolean
}

export interface ParcelProduct {
  sku: string
  name: string
  case_length_in: number | null
  case_width_in: number | null
  case_height_in: number | null
  case_weight_lb: number | null
}

export function suggestParcels(
  items: { sku: string; name: string; qty: number }[],
  products: Map<string, ParcelProduct>,
): { parcels: SuggestedParcel[]; missing: string[] } {
  const parcels: SuggestedParcel[] = []
  const missing: string[] = []
  // Leftover pieces from every product go together in mixed boxes (a box per
  // product's partial case made a 15-line small order quote as 15 full-size
  // cartons, ORD-2026-0047 in the 2026-12-15 dry run).
  const partials: { sku: string; pieces: number; l: number; w: number; h: number; lb: number }[] = []
  for (const it of items) {
    const p = products.get(it.sku)
    const size = unitSizes(p?.name ?? it.name).case
    const l = Number(p?.case_length_in), w = Number(p?.case_width_in), h = Number(p?.case_height_in), lb = Number(p?.case_weight_lb)
    if (!size || !(l > 0 && w > 0 && h > 0 && lb > 0)) {
      missing.push(it.sku)
      continue
    }
    const full = Math.floor(it.qty / size)
    for (let i = 0; i < full; i++) parcels.push({ length: l, width: w, height: h, weight: lb, note: `${it.sku} case ${i + 1} of ${full}`, estimated: false })
    const rest = it.qty - full * size
    if (rest > 0) partials.push({ sku: it.sku, pieces: rest, l, w, h, lb: (lb * rest) / size })
  }
  parcels.push(...mixedBoxes(partials))
  return { parcels, missing }
}

/** Mixed boxes, up to this weight each, for leftover pieces. */
export const MIXED_BOX_LB = 50

/**
 * Leftover pieces packed together: total weight split into boxes of up to
 * MIXED_BOX_LB, each the size of the largest carton among them (a rough
 * stand-in the office adjusts before quoting).
 */
function mixedBoxes(partials: { sku: string; pieces: number; l: number; w: number; h: number; lb: number }[]): SuggestedParcel[] {
  if (!partials.length) return []
  const total = partials.reduce((n, p) => n + p.lb, 0)
  const big = partials.reduce((a, b) => (b.l * b.w * b.h > a.l * a.w * a.h ? b : a))
  const count = Math.max(1, Math.ceil(total / MIXED_BOX_LB))
  const each = Math.max(1, Math.round((total / count) * 10) / 10)
  const skus = partials.map((p) => p.sku)
  const what = skus.length <= 3 ? skus.join(', ') : `${skus.slice(0, 3).join(', ')} +${skus.length - 3} more`
  return Array.from({ length: count }, (_, i) => ({
    length: big.l,
    width: big.w,
    height: big.h,
    weight: each,
    note: `Mixed box${count > 1 ? ` ${i + 1} of ${count}` : ''}: loose pieces (${what})`,
    estimated: true,
  }))
}

/** Validates boxes sent by the admin form. Pure. */
export function cleanParcels(raw: unknown): { parcels: Parcel[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'Add at least one box.' }
  if (raw.length > MAX_PARCELS) return { error: `At most ${MAX_PARCELS} boxes in one shipment.` }
  const out: Parcel[] = []
  for (const [i, r] of raw.entries()) {
    const n = `Box ${i + 1}`
    const v = (k: string) => Number((r as Record<string, unknown> | null)?.[k])
    const [length, width, height, weight] = [v('length'), v('width'), v('height'), v('weight')]
    if (![length, width, height].every((d) => d > 0 && d <= 108)) return { error: `${n}: length, width and height must be 1–108 inches.` }
    if (!(weight > 0)) return { error: `${n}: enter the weight in pounds.` }
    if (weight > MAX_PARCEL_LB) return { error: `${n}: ${weight} lb is over the ${MAX_PARCEL_LB} lb parcel limit; ship it freight.` }
    out.push({ length, width, height, weight: Math.round(weight * 10) / 10 })
  }
  return { parcels: out }
}
