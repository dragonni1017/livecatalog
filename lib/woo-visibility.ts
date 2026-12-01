// WordPress (WooCommerce) show/hide follows lyusa.app. Pure.
//
// lyusa.app decides what customers can see (products.manually_hidden); Erply's
// WooCommerce integration publishes every active Erply product on ly-usa.com,
// including ones the catalog hides and ones at $0 (65 were re-published at $0
// after one batch of Erply changes on 2026-12-01). The hourly job
// (app/api/cron/woo-visibility) uses this plan to put WordPress back in line.
//
// Rules, per SKU matched case-insensitively:
//   - published on WordPress but hidden, inactive or $0 in the catalog -> draft
//   - published on WordPress at $0 / no price                          -> draft
//     (a $0 product must never be buyable, whatever the catalog says)
//   - draft on WordPress, shown in the catalog, priced on WordPress    -> publish
//   - anything else (private, pending, trash, no SKU, not in the catalog) is left
// A run that would change more than the caps is refused whole: a sudden large
// number means something upstream is wrong (e.g. an empty catalog read).

export interface CatalogVisibility {
  sku: string | null
  is_active: boolean | null
  manually_hidden: boolean | null
  price_cents: number | null
}

export interface WooVisibility {
  id: number
  sku: string | null
  status: string
  /** WooCommerce's price as returned by the REST API ("" when unset). */
  price: string | number | null
}

export interface VisibilityChange {
  wooId: number
  sku: string
  from: string
  to: 'draft' | 'publish'
  reason: string
}

export interface VisibilityPlan {
  changes: VisibilityChange[]
  toDraft: number
  toPublish: number
  /** Set when the run must not write anything. */
  refused: string | null
  notInCatalog: number
}

export interface VisibilityCaps {
  maxDraft: number
  maxPublish: number
}

export const DEFAULT_CAPS: VisibilityCaps = { maxDraft: 150, maxPublish: 100 }

const key = (s: string | null | undefined) => String(s ?? '').trim().toUpperCase()

export function isShownInCatalog(p: CatalogVisibility): boolean {
  return p.is_active === true && p.manually_hidden !== true && (p.price_cents ?? 0) > 0
}

function wooPriceIsZero(price: WooVisibility['price']): boolean {
  if (price === null || price === undefined || price === '') return true
  const n = Number(price)
  return !Number.isFinite(n) || n <= 0
}

export function planVisibility(catalog: CatalogVisibility[], woo: WooVisibility[], caps: VisibilityCaps = DEFAULT_CAPS): VisibilityPlan {
  const bySku = new Map<string, CatalogVisibility>()
  for (const p of catalog) if (key(p.sku)) bySku.set(key(p.sku), p)

  const changes: VisibilityChange[] = []
  let notInCatalog = 0
  for (const w of woo) {
    const k = key(w.sku)
    if (!k) continue
    const p = bySku.get(k)
    if (!p) { notInCatalog++; continue }
    const shown = isShownInCatalog(p)
    const zero = wooPriceIsZero(w.price)
    if (w.status === 'publish') {
      if (zero) changes.push({ wooId: w.id, sku: w.sku!, from: w.status, to: 'draft', reason: 'priced $0 on WordPress' })
      else if (!shown) changes.push({ wooId: w.id, sku: w.sku!, from: w.status, to: 'draft', reason: !p.is_active ? 'inactive in the catalog' : p.manually_hidden ? 'hidden in the catalog' : '$0 in the catalog' })
    } else if (w.status === 'draft' && shown && !zero) {
      changes.push({ wooId: w.id, sku: w.sku!, from: w.status, to: 'publish', reason: 'shown in the catalog' })
    }
  }
  const toDraft = changes.filter((c) => c.to === 'draft').length
  const toPublish = changes.length - toDraft
  const refused = toDraft > caps.maxDraft
    ? `would set ${toDraft} products to draft (limit ${caps.maxDraft})`
    : toPublish > caps.maxPublish
      ? `would publish ${toPublish} products (limit ${caps.maxPublish})`
      : null
  return { changes, toDraft, toPublish, refused, notInCatalog }
}

/** Caps from env (WOO_VISIBILITY_MAX_DRAFT / _MAX_PUBLISH), falling back to the defaults. */
export function capsFromEnv(env: Record<string, string | undefined>): VisibilityCaps {
  const n = (v: string | undefined, d: number) => { const x = Number(v); return Number.isInteger(x) && x >= 0 ? x : d }
  return { maxDraft: n(env.WOO_VISIBILITY_MAX_DRAFT, DEFAULT_CAPS.maxDraft), maxPublish: n(env.WOO_VISIBILITY_MAX_PUBLISH, DEFAULT_CAPS.maxPublish) }
}
