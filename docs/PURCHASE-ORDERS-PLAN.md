# Purchase orders plan (2026-12-22)

Goal: track stock **between ordering and arrival**, so the reorder report
stops asking for products already on the way, the supplier gets a clean order
sheet, and real lead times get measured instead of guessed.

## What exists (checked 2026-12-22)

- **Reorder report** (`/admin/reorder`, `lib/reorder.ts`,
  `lib/reorder-load.ts`): knows shelf stock only. An ordered product stays
  "Reorder now" for the ~60 days until its container lands.
- **Receiving** (`shipments` / `shipment_lines`, 0048/0049/0079): one row per
  container packing list, per SKU `qty_shipped` / `qty_received` (pieces),
  `invoice_unit_price_cents` from the commercial invoice, applied to Erply once.
- **Products**: `case_pieces`, carton dims (`case_length_in` / `width` /
  `height` / `case_weight_lb`, 0045), `image_url`.
- **Nothing before arrival**: no purchase orders in the app, and none are sent
  to QuickBooks or Erply (the app only sends sales to QuickBooks).

## Decisions (owner, 2026-12-22)

1. **Mostly one supplier**: a supplier name per order (text, defaulted), no
   supplier table or per-product supplier.
2. **In the app only**: QuickBooks and Erply untouched. Stock still enters
   Erply only through receiving, as today.
3. **One order can arrive over several containers**: lines are received
   partially; the rest stays on order until it arrives or is closed short.
4. **Order sheet** (.xlsx to the supplier): SKU, name, cases, pieces, last
   price paid, photo, pieces per case and carton dims. SheetJS can't embed
   pictures, so "photo" is a clickable image link column.

## Data (migration 0124, admin-only)

- `purchase_orders`: `id`, `ref` (`PO-2026-001`, readable, unique),
  `supplier` text, `status` (`draft` / `sent` / `partly_received` /
  `received` / `cancelled`), `sent_at`, `expected_at` (date), `notes`,
  `created_by`, timestamps.
- `purchase_order_lines`: `po_id` (cascade), `product_id`, `sku`, `name`,
  `case_pieces` (snapshot), `cases`, `pieces`, `unit_price_cents`
  (snapshot of last price paid), `received_pieces` (default 0),
  `closed_short_at`.
- `purchase_order_receipts`: pieces of one applied shipment line credited
  to one order line, with `received_at` (the shipment's apply time). Unique
  per (order line, shipment line), so matching a shipment twice adds nothing;
  `received_pieces` on the line is their sum. `shipment_id` has **no FK**: FKs
  to both `shipments` and `shipment_lines` would make it a second path between
  them and break any `shipments(...)` embed (PGRST201). Checked 2026-12-22: the
  only plain `products(` embed is from `back_in_stock_requests`, unaffected.
- RLS on, no policies (server-only), grants looped over `pg_roles`
  (CLAUDE.md).
- Status is derived from the lines (pure function), stored for listing.

## How it works

- **On order** for a product = pieces on lines of `sent` / `partly_received`
  orders, minus received, minus lines closed short. Drafts don't count.
- **Reorder math**: days left = (stock + on order) / rate; the suggestion
  subtracts on order too. Shown as "On order: 40 cs, due Mar 3".
  Count-first products still get no suggestion, but show what's on order.
- **Receiving**: when a shipment is applied, its received pieces per SKU are
  allocated to open order lines with that SKU, **oldest order first**, never
  past a line's remaining pieces; leftover pieces are simply unordered stock.
  Best-effort and after the Erply write: a failure is logged and shown with a
  "Match again" button, never blocks or undoes receiving.
- **Lead time**: sent date → date of the shipment that completed (or first
  received) each line. Shown on the orders page next to the 60-day setting;
  the setting itself stays a constant until there's enough history.
- **Price** (changed in phase 2): no purchase cost is stored anywhere. On
  2026-12-22 no `shipment_lines` row had `invoice_unit_price_cents`, and the
  QuickBooks pulls carry no item cost. So the price is **per case, typed on
  the order**, and a new draft starts with the last price typed for that
  product on an earlier order. "Last price paid" builds up from the app's own
  orders.

## Pages

- `/admin/purchase-orders`: open orders (pieces ordered / received,
  expected date, late flag), then received / cancelled.
- `/admin/purchase-orders/[id]`: edit lines while a draft (cases, add/remove),
  Mark sent (sets `sent_at`), expected date, Download order sheet,
  per-line Close short, Cancel order. Received lines link to their shipment.
- `/admin/reorder`: checkboxes on "Reorder now" / "Watch" + **Create draft
  order** (suggested cases prefilled), and an "On order" column.
- Dashboard link next to Reorder.

## Phases (each its own PR)

| # | What | Size |
|---|---|---|
| 1 | Migration 0124 + `lib/purchase-orders.ts` (pure: on-order sums, status, FIFO receiving allocation, lead time) + tests (**built 2026-12-22**) | S |
| 2 | Orders pages (list, detail, edit, mark sent, cancel, close short) + order sheet .xlsx + "Create draft order" from the reorder report (**done 2026-12-22**: `lib/purchase-orders-db.ts`, `components/admin/PurchaseOrderEditor.tsx`; the "On order" column moves to phase 3) | M |
| 3 | Reorder math counts stock on order (`reorderFor` gains `onOrder`), "On order" column on the page and in the download (**done 2026-12-22**, plus a note when the shelf runs out before the order is due: `onOrderNote`) | S |
| 4 | Receiving allocates to open orders (best-effort after apply, "Match again"), lead time measured and shown | M |

**Phase 4 done 2026-12-22** (`lib/po-receiving.ts`; the button is "Match received containers" on /admin/purchase-orders; a container only fills orders sent before it arrived). Phase 4 touches the receiving apply route (an Erply stock write). The
allocation only writes the new tables, runs after the Erply step and can't
change what gets registered; flag it in the PR anyway.

## Open questions

- Supplier name to default to (can be left blank until known).
- ~~Is `invoice_unit_price_cents` per piece or per case?~~ Moot: it is never
  filled (see Price above).

## Review fixes (2026-12-22)

- Matching a container checks every read: a failed read used to be taken as
  "no receipts" and could write `received_pieces = 0`.
- All list reads page past 1,000 rows (order lines, receipts, containers,
  prices); id lists for `.in()` go in batches of 100 (`lib/read-all.ts`).
- Every line closed short with nothing received = **cancelled**, not received.
- Cancel and close short only apply if the order didn't change meanwhile;
  typed quantities and prices are range-checked before anything is saved.
- Lines with no case size are priced **per piece** and labelled so on the
  page and the order sheet ("Price per" column).
- Adding a product by SKU tries the exact SKU first and never treats `* % _`
  as wildcards.
- Two matches of the same container at the same moment (Apply while someone
  presses "Match received containers"): **0125** adds a trigger that locks the
  container line and order line per receipt and refuses one that would give
  out more than was received or fill a line past what was ordered. The loser
  gets "Match again"; nothing is double-counted.
