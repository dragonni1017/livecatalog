# Reorder report plan (2026-12-22)

Goal: one admin page that says **what to reorder, how much, and how soon**,
from real sales and real stock, so purchasing isn't guesswork. Builds on the
QuickBooks invoice lines (0111), sales summaries (0115), stock counting
(0121, `/admin/count`) and case sizes on every product.

## What exists (checked 2026-12-22)

- **Sales**: `qb_invoice_lines`, 12 months, quantity in **pieces** (sampled:
  24 / 36 of a 300-piece case), by SKU. Enough for a daily sales rate.
- **Stock**: Erply's, copied nightly. Real only for products counted since
  stock counting went live; the rest still read the fake 1000 from the August
  test (1,805 active products on 2026-12-17).
- **Case size**: `products.case_pieces` (and the pack spec in the name).
- **Not recorded**: lead time (container records hold received dates, not
  ordered dates), supplier, minimum order. **In-store register sales** are not
  in QuickBooks invoices (see `docs/ERPLY-SALES-TO-QUICKBOOKS-PLAN.md`), so
  sales rates undercount products that sell well at the register.

## How it works (per active product)

1. **Sales rate** = pieces sold per day over the last 90 days (12 months for
   slow sellers, so one lucky week doesn't dominate).
2. **Days of stock left** = stock / sales rate.
3. **Reorder now** when days left ≤ lead time + safety days.
4. **Suggested order** = sales rate × (lead time + days of cover) − stock,
   rounded **up to whole cases**.
5. **Flags**: stock not counted yet (still the fake 1000: no suggestion, listed
   separately); seasonal (`lib/seasons.ts`: compare with the same weeks last
   year); no sales in 12 months (that's the slow-movers report, not here).

## Page and export

`/admin/reorder`: sorted by days left (soonest first), with category filter,
"reorder now" / "watch" / "fine" groups, and per product: stock, sold in 90
days, rate, days left, suggested cases + pieces, last received. **Download
(.xlsx)** for purchasing (same SheetJS path as the pricing download). Read-only:
it suggests, a person orders.

## Phases (each its own PR)

| # | What | Size |
|---|---|---|
| 1 | `lib/reorder.ts` (pure: rate, days left, reorder point, suggestion in whole cases, flags) + tests (**done 2026-12-22**) | S |
| 2 | `/admin/reorder` page + .xlsx download + dashboard link; settings as constants (lead time, safety, cover) (**done 2026-12-22**: `lib/reorder-load.ts`, `app/admin/api/reorder/export`) | M |
| 3 (later) | In-store sales from Erply sales documents added to the rate (after the bookkeeper answers, shares the same Erply sales pull) | M |

No migration for phases 1–2.

## Finding (2026-12-22): most stock is still a placeholder

Active products by stock value: **1000: 1,806, 0: 866, 999: 819**, everything
else ~185. A dry run treating those as real said "reorder 816 products now",
mostly noise. So a product that was **never counted and sits on 1000, 999 or
0** is "count first" (sales shown, no suggestion): `PLACEHOLDER_STOCK` in
`lib/reorder.ts`. The report starts small and grows as categories are counted.
The stock-count progress page, its dashboard tile and the count review use the
same placeholder rule since 2026-12-22 (3,491 never counted, matching "count
first"). The 12-month sales sums are cached for an hour and dropped when a
QuickBooks invoice pull finishes: page ~6 s to ~1.6 s.

## First run (2026-12-22, phase 2)

30 reorder now, 26 watch, 3,491 count first, 122 fine. The top of the list
showed two things the math alone hides, so each product carries **notes**
(`reorderNotes`) instead of changed math: one order making up most of the
90 days' sales (one Halloween squishy: a single 2,400-case order was 77% of
it), a holiday closer than the 60-day lead time (Christmas items on Dec 22),
and a holiday inside the 90-day window. Page load ~6 s (12 months of invoice
lines read each time); fine for an occasional report.

## Decisions (owner, 2026-12-22)

1. **Lead time: 60 days** (order to stock on the shelf).
2. **Cover: 90 days** of sales per reorder.
3. **Safety: 14 days.** So "reorder now" when stock lasts 74 days or less.
4. **Uncounted products** (still the fake 1000): shown with their sales,
   **no suggestion**, in a separate "count first" list.
5. One rule for every product to start; per-category rules later if needed.

## Review fixes (2026-12-22)

- "Count first" now means **sells** and stock unknown: an unsold product is
  `no_sales` even on a placeholder (it used to land in "count first", 3,491
  instead of 2,149, which also didn't match the count plan). A never-counted
  product below 0 counts as unknown too.
- A failed read of past counts now shows the page's error instead of quietly
  treating every counted product as uncounted.
- **New products** (2026-12-22, follow-up): a product whose first recorded
  arrival (a received container) came before any sale in the 12 months uses
  only its days on sale (at least 30) instead of a year (`newProductDays`,
  `salesRate`). Not `products.arrived_at`: that is the LATEST arrival, so a
  restocked old product would look a day old. 69 products qualify today; 14
  got a different rate; none changed status yet (all still count first).

## In-store sales measured (2026-12-23): not worth adding yet

Erply had **13 confirmed sales documents in a year, none from the register**
(10 invoices, 3 orders, latest 2026-10-16): 94 pieces in 90 days against
2,060,289 on QuickBooks invoices (~0.005%). Phase 3 waits until the warehouse
register rings up real sales. Some Erply invoices may also be in QuickBooks,
so adding them blindly could count a sale twice.

**Watch**: the Monday Erply readiness cron also counts register sales
(CASHINVOICE) in the last 30 days (`lib/register-sales-run.ts`, job_runs
`register_sales`). The dashboard's job list shows "Register sales (Erply)",
a warning once there are any: that's the signal to build phase 3.
