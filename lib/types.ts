export interface Category {
  id: string
  name: string
  slug: string
  display_order: number
}

export interface VolumeTier {
  min_qty: number
  price_cents: number
}

export type UnitType = 'pc' | 'case' | 'box' | 'pack'

export interface Product {
  id: string
  sku: string
  barcode: string | null
  name: string
  description: string | null
  price_cents: number
  // The QuickBooks case price, kept exactly (migration 0084). Case-priced
  // tiers price from it (lib/order-rules.ts tierUnitPriceCents); null =
  // percent off price_cents, as before.
  case_price_cents?: number | null
  // What price_cents is quoted per. Admin-facing only — never shown to
  // customers on the storefront, so public catalog queries don't select it.
  unit_type?: UnitType
  category_id: string
  category?: Category
  stock_qty: number
  is_active: boolean
  // Admin-controlled visibility flag, independent of is_active (which the
  // Erply/Excel sync owns). A product is shown publicly only when
  // is_active === true AND manually_hidden === false.
  manually_hidden: boolean
  image_url: string | null
  image_urls: string[]
  volume_tiers: VolumeTier[] | null
  created_at: string
  updated_at: string
  // Physical measurements, for warehouse bin capacity planning (migration
  // 0045). Admin-facing only — public catalog queries select named columns
  // and don't include these, so they're optional here.
  //
  // INCHES AND POUNDS, per the column names. The upstream Erply data is
  // imperial even though WooCommerce's store settings declare kg/cm; read
  // migration 0045's header before writing any conversion.
  //
  // case_* is the master carton and is backfilled from Erply. unit_* is the
  // individual piece and is hand-entered — Erply holds only one dimension
  // triple per product, so it physically cannot store both sets.
  case_length_in?: number | null
  case_width_in?: number | null
  case_height_in?: number | null
  case_weight_lb?: number | null
  unit_length_in?: number | null
  unit_width_in?: number | null
  unit_height_in?: number | null
  unit_weight_lb?: number | null
  measurements_source?: MeasurementSource | null
  measurements_updated_at?: string | null
  measurements_updated_by?: string | null
}

/**
 * Where a product's measurements came from. 'manual' outranks the other two:
 * the Erply/Woo backfill skips rows marked manual so a warehouse
 * hand-measurement is never overwritten by the stale upstream number.
 */
export type MeasurementSource = 'erply' | 'woo' | 'manual'

// ── Manual stock adjustments (see STAFF-LOGIN-AND-STOCK-ADJUSTMENTS-HANDOFF.md) ──

export interface StockAdjustment {
  id: string
  delta: number
  previous_qty: number
  new_qty: number
  reason: string | null
  changed_by_email: string
  created_at: string
}

// ── Cart + Sales Order Request (see docs/CART-AND-SALES-ORDER-PLAN.md) ───────────

export type OrderStatus = 'new' | 'contacted' | 'converted' | 'lost'

// One line in the client-side cart. Prices are a snapshot taken at add time;
// the server re-validates the real price on submit (never trust the client).
export interface CartItem {
  productId: string
  sku: string
  name: string
  priceCents: number
  qty: number
  imageUrl: string | null
  // Set when a rep manually overrode this item's price at add-time (see
  // AddToCartButton). priceCents above already holds that override value --
  // this flag exists so the cart's live re-sync (POST /api/cart/reprice,
  // see app/(catalog)/cart/page.tsx) knows to leave it alone instead of
  // silently replacing it with the computed tier price, and so the server
  // knows to honor priceCents for this line instead of recomputing it.
  isCustomPrice?: boolean
  // Order by piece / pack / case (lib/order-units.ts). qty above is ALWAYS in
  // pieces; these only say how the buyer chose to count it ("2 cases" =
  // unit 'case', unitSize 120, qty 240). Absent = pieces (carts saved before).
  unit?: 'pc' | 'pack' | 'case'
  unitSize?: number
}

// Contact details collected on the checkout form. No payment fields.
export interface CheckoutContact {
  name: string
  email: string
  phone?: string
  company?: string
  notes?: string
  // Which sales rep placed the order (free text or from a ?rep= link).
  placedByRep?: string
  // Customer's own purchase-order reference.
  poNumber?: string
  // Optional sales-rep email to CC on the order notification.
  ccEmail?: string
  // Ship-to address, sent to QuickBooks as the Sales Order's ShipAddress.
  shipAddress1?: string
  shipAddress2?: string
  shipCity?: string
  shipState?: string
  shipZip?: string
}

export interface OrderRequest {
  id: string
  reference_code: string
  status: OrderStatus
  customer_name: string
  customer_email: string
  customer_phone: string | null
  customer_company: string | null
  notes: string | null
  subtotal_cents: number
  placed_by_rep: string | null
  po_number: string | null
  assigned_rep_email: string | null
  status_changed_by: string | null
  status_changed_at: string | null
  // True once a worker has keyed this order into QuickBooks Desktop. Orthogonal
  // to status — see migration 0005_entered_in_qb.sql.
  entered_in_qb: boolean
  entered_in_qb_at: string | null
  // Set once stock has been decremented for this order's fulfillment.
  // Orthogonal to status for the same reason as entered_in_qb above — see
  // migration 0037_order_stock_decremented.sql.
  stock_decremented_at: string | null
  // Order follow-up (migration 0069, lib/order-dismiss.ts). dismissed_* is a
  // silent "test/duplicate/spam" flag, not a status: no email, stock or QB.
  assigned_at?: string | null
  first_response_at?: string | null
  dismissed_at?: string | null
  dismissed_reason?: string | null
  dismissed_by?: string | null
  // Set only when a rep account (not the free-text placed_by_rep) placed/priced
  // this order — see migrations 0028-0030.
  rep_user_id: string | null
  applied_tier_code: string | null
  applied_tier_discount_percent: number | null
  // Promo code used and the extra savings it gave (migration 0064, lib/promotions.ts).
  promo_code?: string | null
  promo_discount_cents?: number | null
  // Estimated sales tax snapshot (migration 0066, lib/sales-tax.ts). An
  // estimate only; QuickBooks charges the real tax. Null on older orders.
  tax_state?: string | null
  tax_rate_percent?: number | string | null
  tax_estimate_cents?: number | null
  tax_exempt_reason?: string | null
  // Ship-to address — see migration 0034_order_ship_address.sql. Sent to
  // QuickBooks as the Sales Order's ShipAddress.
  ship_address1: string | null
  ship_address2: string | null
  ship_city: string | null
  ship_state: string | null
  ship_zip: string | null
  ship_country: string | null
  created_at: string
  updated_at: string
}

export interface OrderItemRecord {
  id: string
  order_id: string
  product_id: string | null
  sku: string
  name: string
  unit_price_cents: number
  qty: number
  line_total_cents: number
  // Units over stock when ordered (migration 0078). Undefined before it ran.
  backorder_qty?: number
  // How the buyer counted qty (migration 0094, lib/order-units.ts); qty is
  // still pieces. Null/undefined = pieces.
  order_unit?: 'pc' | 'pack' | 'case' | null
  unit_size?: number | null
}

// Shape of one row in the imported Excel file
export interface ExcelRow {
  SKU: string
  Name: string
  Category: string
  Price: string | number
  Description?: string
  'Stock Qty'?: string | number
  'Image URL'?: string
  Active?: string | boolean
  Barcode?: string | number
  'GTIN, UPC, EAN, or ISBN'?: string | number
}

// One value the leading-zero recovery logic changed before it was sent to
// the server, kept so a bad/unexpected correction can be traced back and
// reverted later. See docs/BARCODE-LEADING-ZERO-FIX-HANDOFF.md.
export interface BarcodeCorrection {
  sku: string
  column: string
  original: string
  corrected: string
}

// Result returned after an import run
export interface ImportResult {
  inserted: number
  updated: number
  deactivated: number
  skipped: number
  errors: { row: number; sku: string; message: string }[]
  /**
   * New products inserted with no category because their category name
   * matched none (lib/category-slugs.ts matchExistingCategory). The sync
   * never creates categories; these need one set by hand, or an alias in
   * lib/erply-category-aliases.ts so the next ones match.
   */
  uncategorized?: { sku: string; category: string }[]
  /** SKUs this run deactivated (not in the Erply feed). */
  deactivatedSkus?: string[]
  /**
   * Catalog-held prices (products.held_price_cents): `kept` = the source
   * still differs, so the held price stayed; `released` = the source now
   * matches, so the hold was cleared and the source owns the price again.
   */
  heldPrices?: { kept: string[]; released: string[] }
  /**
   * Existing products that were visible and arrived at price 0, so this run
   * hid them (and marked them awaiting_price): a visible $0 product would be
   * orderable for free.
   */
  zeroPriceHidden?: string[]
  /**
   * /admin/import only: SKUs whose Stock Qty was ignored because Erply
   * manages their stock (lib/import-stock.ts), and the note saying so.
   */
  stockIgnored?: string[]
  stockNote?: string | null
}

// One row classified against the current DB state
export interface ClassifiedRow {
  rowIndex: number
  row: ExcelRow
  status: 'new' | 'changed' | 'unchanged'
  validStatus: 'valid' | 'warning' | 'error'
  issues: string[]
  /** The row's Stock Qty will be ignored: Erply manages it (lib/import-stock.ts). */
  stockIgnored?: boolean
}

// Result of the pre-import diff check
export interface DiffResult {
  rows: ClassifiedRow[]
  deactivateCount: number
  deactivateSample: { sku: string; name: string }[]
  stockNote?: string | null
}
