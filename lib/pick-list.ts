// Warehouse pick list for one order (/admin/orders/<id>/pick): each line with
// its pick bin (migration 0118, lib/pick-bins.ts), in walking order. Bin codes
// are zero-padded aisle-rack-level ("03-02-2"; also "0708-09-1"), so sorting
// the codes as text walks aisle, then rack, then level. Lines with no bin come last.

import { unitSizes } from './order-units'

export interface PickLine {
  sku: string
  name: string
  /** Pieces ordered. */
  qty: number
  bin: string | null
  /** "2 cases + 3 packs + 4 pcs", from the product's own pack spec. */
  qtyText: string
  /** Pieces over stock when ordered (order_items.backorder_qty). */
  short: number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Pieces as cases + packs + pieces, from the product name's pack spec. Pure. */
export function pickQtyText(name: string, qty: number): string {
  const sizes = unitSizes(name)
  let rest = qty
  const parts: string[] = []
  if (sizes.case && qty >= sizes.case) {
    const cases = Math.floor(rest / sizes.case)
    parts.push(plural(cases, 'case', 'cases'))
    rest -= cases * sizes.case
  }
  if (sizes.pack && rest >= sizes.pack) {
    const packs = Math.floor(rest / sizes.pack)
    parts.push(plural(packs, 'pack', 'packs'))
    rest -= packs * sizes.pack
  }
  if (rest > 0 || parts.length === 0) parts.push(plural(rest, 'pc', 'pcs'))
  return parts.join(' + ')
}

export function buildPickList(
  items: { sku: string; name: string; qty: number; product_id: string | null; backorder_qty?: number | null }[],
  binByProductId: Map<string, string>,
): { lines: PickLine[]; noBin: number; pieces: number } {
  const lines = items.map((it) => ({
    sku: it.sku,
    name: it.name,
    qty: it.qty,
    bin: it.product_id ? binByProductId.get(it.product_id) ?? null : null,
    qtyText: pickQtyText(it.name, it.qty),
    short: Math.max(0, Number(it.backorder_qty ?? 0)),
  }))
  lines.sort((a, b) => {
    if (a.bin && b.bin) return a.bin.localeCompare(b.bin) || a.sku.localeCompare(b.sku)
    if (a.bin) return -1
    if (b.bin) return 1
    return a.sku.localeCompare(b.sku)
  })
  return { lines, noBin: lines.filter((l) => !l.bin).length, pieces: lines.reduce((n, l) => n + l.qty, 0) }
}
