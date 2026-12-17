# Stock counting plan (2026-12-17)

Goal: replace Erply's fake stock (≈1,800 active products still read the 1000
left from the August connectivity test) with real counts, a bin at a time,
from a phone, and keep it right afterwards. Builds on bins (0046), pick bins
(0118, `/admin/bins/assign`), barcodes (0119 + nightly fill) and the July
design in `docs/LIVE-INVENTORY-COUNT-HANDOFF.md` (a count is a correction,
not an overwrite).

## Facts this rests on (checked 2026-12-17)

- **Erply is the master for stock.** The nightly `/api/sync` copies Erply's
  warehouse-1 stock over `products.stock_qty`, so a count saved only in the
  catalog is wiped the next night. Counts must be written **to Erply**.
- **Erply has no "set stock to N".** Only `saveInventoryRegistration` (add)
  and `saveInventoryWriteOff` (remove, needs a reason ID; reason 4 was used
  by `scripts/revert-stock-1000-no-image.mjs`). A count is applied as the
  difference, which is what we want anyway.
- **Shipped orders don't reduce Erply stock.** Marking an order Converted
  runs `adjust_stock()` on the catalog only (migration 0037,
  `app/admin/api/orders/route.ts`); the nightly sync then puts Erply's
  number back. So after a perfect count, Erply would drift up by every
  wholesale shipment. Phase 4 closes this.
- Only warehouse 1 ("L&Y USA") counts; Store LA is not in use.

## How a count works

1. Open a bin on the phone (scan its label or pick it). The app reads each
   assigned product's **current Erply stock** and stores it with the time:
   the *snapshot*.
2. Scan each item's barcode (or search the SKU), type the count. Items found
   in the bin but assigned elsewhere can be added (and optionally moved to
   this bin). Each line saves as you go (shaky warehouse Wi-Fi).
3. Submit: a review screen shows counted vs snapshot vs Erply now, and the
   change to apply. Big swings (e.g. 1000 -> 12, or more than 50% and
   20 units) are flagged.
4. Apply: **change = counted − snapshot**, written to Erply (registration
   for up, write-off for down), read back, mirrored to the catalog, one
   audit row and one `stock_adjustments` row per product. Anything sold at
   the register between the snapshot and Apply is kept, because only the
   difference the count found is applied.
5. Each line is applied once (`applied_at`); a re-press can't double it
   (an Erply delta sent twice is silently doubled).

## Phases (each its own PR)

| # | What | Size |
|---|---|---|
| 1 | **Foundation.** Migration 0121: `stock_counts` (bin, started, counted_by, status) and `stock_count_lines` (product, Erply id, snapshot qty + time, counted qty, change, applied_at, result). Grants per CLAUDE.md (mirror `products`' grantees, loop `pg_roles`); RLS on, server-only. `saveInventoryWriteOff` in `lib/erply.ts`; pure `lib/stock-count.ts` (change, flags). | M |
| 2 | **Count screen** (`/admin/count`, phone-first): bin picker (scan or list), snapshot from Erply, scan/type barcode or SKU, big number entry, save per line, "not here = 0", add unassigned items. | L |
| 3 | **Review and apply**: preview with flags, apply to Erply (write-offs then registrations, batched), read back, mirror catalog, audit + `stock_adjustments`, per-line results; undo = the opposite movement for a just-applied count. | M |
| 4 | **Keep it right** (done 2026-12-17, `lib/order-erply-stock.ts`): Converted order -> Erply write-off per line, once, under the same `stock_decremented_at` guard (0037); the catalog decrement stays (the nightly sync then agrees). Reason: Erply's "Wholesale shipment" write-off reason once the owner adds it (looked up by name), else 4. Best-effort: an Erply error is in audit_log (`order_erply_stock_failed`), never retried, never blocks Converted. Off with `ORDER_ERPLY_WRITEOFF=off`. | M |
| 5 | **Progress** (done 2026-12-17, `lib/stock-count-progress.ts`): top of `/admin/count`: counted of total, still on the fake 1000, stale (> 90 days); "Count next" (uncounted or stale, weighted 1 + stores in 90 days, one tap starts it); every bin/category with counted / never / stale / last counted. Dashboard: "Stock counts to apply" to-do tile and a "Stock count" everyday tile. | M |

## Safety

- Dry-run preview before anything reaches Erply; warehouse 1 only.
- Applied once per line; read back from Erply after writing.
- Every change: audit_log + stock_adjustments (old, new, who, which count).
- Flags on big swings; nothing writes until Apply is pressed.
- Phase 4 only acts on orders converted after it ships (no back-dating).

## Decisions (owner, 2026-12-17)

1. **Who counts:** admins only (existing admin login with two-factor). A
   limited warehouse login can come later.
2. **Scanning:** Bluetooth/USB scanner (types like a keyboard) plus typing a
   SKU; no camera scanning. The barcode box keeps focus and takes Enter.
3. **Shipments:** yes, Phase 4: a Converted order takes its lines off Erply
   stock, once.
4. **Big swings:** apply with a warning on the review screen (the fake 1000s
   will all be big swings); no second approval.
5. **Order of counting:** a count can be started by **bin** or, until the bin
   sheet is uploaded, by **category** (products in it with no pick bin).
