---
name: project-sales-stats-20261209
description: 2026-12-09 sales summaries (0115) from qb_invoice_lines: Best Sellers (stores, 90 d) and "also ordered" (3+ invoices together) read them; rebuilt nightly only when lines are newer, or from the admin; never seed them in e2e (public, ISR-cached)
type: project
---

`lib/sales-stats.ts` turns `qb_invoice_lines` (0111) into
`product_sales_stats`, `product_pairs` and `customer_item_cadence` (0115),
matching lines to products by upper-cased SKU (a visible product wins over a
hidden duplicate). Readers return [] with no data, and the pages fall back:
Best Sellers to page views (30 days), "Customers also ordered" to website
orders.

- **When it rebuilds:** `/api/cron/backup` (nightly 11:00 UTC) after the
  backup, regardless of its result, only if the newest line `pulled_at` is
  newer than the newest `built_at`. Manual: "Rebuild sales summaries now" on
  /admin/quickbooks/customers (`/admin/api/sales-stats`, audited).
- **No empty window:** new rows are upserted with one `built_at`, then rows
  with an older `built_at` are deleted.
- **Choices (user, 2026-12-09):** rank by stores (distinct customers) in 90
  days, ties by invoices; pairs need 3+ shared invoices, top 8 kept, invoices
  with over 40 products skipped; cadence needs 3+ purchase dates.
- **Testing:** don't seed these tables in the live e2e: Best Sellers is
  public and ISR-cached 5 min, so test rows would show on the real site.
  Unit tests cover the logic; check real output after a pull.
- `customer_item_cadence` is built but unused until "Due to reorder" (scoped
  in ROADMAP-OPEN); the slow-movers report will read `product_sales_stats`.

**Why:** the website has ~50 orders; QuickBooks has 12 months of real sales.
**How to apply:** new sales-based features should read these summaries, not
scan `qb_invoice_lines` per request.
