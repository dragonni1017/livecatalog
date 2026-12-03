---
name: project-erply-golive-20261203
description: 2026-12-03 Erply go-live check for the warehouse: prices/products/register pricing verified; blockers are stock (fake 1000, no count for now), 0% tax, 39 unpriced in-stock, and NO path from register sales to QuickBooks (plan written); Store LA not in use
type: project
---

**Scope:** only warehouse 1 ("L&Y USA", register "Warehouse") goes live. Store LA
(warehouse 2, 0 stock) is not in use, per the user; the readiness check treats
warehouses outside `ERPLY_ACTIVE_WAREHOUSES` (default "1") as info only.

**Verified live 2026-12-03:**
- All 3,401 priced products on Retail 8 / Wholesale 7 / Distribution 9 /
  Exclusive 10 at exactly the case-price rules; catalog and Erply list the same
  products with the same case prices; no barcode on two active products.
- Register pricing end to end: `calculateShoppingCart` (customerID, productID1,
  amount1, warehouseID) for 4 products x walk-in (customer 3, Retail) / Retail /
  Wholesale / Exclusive = 16 of 16 exact. Distribution-Chain has no customer to
  test with.
- Account: company/receipt info set (company code blank), 7 payment types,
  18 employees, Warehouse + Store LA registers start sales as walk-in customer 3
  (Retail); registers "ly-usa.com" and "CongLaptop" have none.
- ly-usa.com orders do reach Erply (as INVWAYBILL on register 3): all 9 since
  September are there, newest Oct 16. 5 of them were refunded on ly-usa.com but
  their Erply invoices still read READY (Woo side, left alone).

**Not ready:** 1,806 products at the fake 1000 (user: no stock count for now,
[[project-fake-stock-1000-hold]]); Erply's only tax rate is "tax free 0%"; 39
in-stock products without an Erply price ring up $0; register sales reach
lyusa.app stock only at the nightly sync (the Erply stock webhook was never
switched on, `ERPLY_WEBHOOK_TOKEN` unset).

**Register sales → QuickBooks: nothing exists.** The Web Connector only keys
lyusa.app orders (SalesOrderAdd). Plan and 10 questions for the bookkeeper in
`docs/ERPLY-SALES-TO-QUICKBOOKS-PLAN.md` (#337); build waits on the answers.

**Test customers deleted:** Erply 13037/13038 (`@example.invalid`, Aug 2026)
deleted 2026-12-03 after checking no sales; snapshot in
`data/fix-logs/erply-test-customers-deleted-20261203.json`. Their two
`erply_woo_customer_links` rows (7, 8) were KEPT on purpose: they point to
ly-usa.com test accounts 3187/3188, which still exist, and without the links
the customer sync would re-create them in Erply. Delete the links only after
those two WordPress users are deleted.

**Tools:** `scripts/check-erply-readiness.mts` (report only) and
`/admin/erply-readiness` (weekly cron Mondays 10:00 UTC + Run now, job_runs,
Background jobs panel red only for integration problems). See
[[project-customer-tiers-sync-20261203]].
