---
name: project-qb-changes-review-20261202
description: 2026-12-02 /admin/quickbooks-changes (0085) — item pull diffs captured before the upsert; daily auto pull; approving a price writes Erply tier lists, Erply retail (read back), then the catalog, from the case price
metadata:
  type: project
---

**What:** QuickBooks -> Erply step of the Erply-hub plan. `lib/qb-change-capture.ts`
runs inside the Web Connector item branch (`app/api/qbwc/route.ts`) BEFORE the
`qb_item_directory` upsert (the directory keeps no history). Diffs
(`lib/qb-changes.ts diffQbItems`): price (sales price = case price), description,
new item (not on the very first, empty-directory pull), made inactive. One open
row per item+kind (partial unique index); a later pull moves an open row's new
value on, and closes it as skipped if it's back to the old value.

**Daily pull:** `autoRequestItemPull` requests a pull from sendRequestXML when
the last one is 20h+ old (`QB_ITEM_PULL_DAILY=off` disables). The pull runs
before queued orders in that Web Connector session, like a manual pull.

**Approve (price):** audit row first, then Erply PRODUCT rows on lists 7/9/10
(`saveErplyPriceListPrice`; Erply's getProductsInPriceList ignores a productID
filter, so `itemsNotAddedToPriceList` is the check), then retail
`saveErplyProductPrice` (priceWithVAT) READ BACK (502 and no catalog write if
wrong), then catalog case_price_cents + price_cents + hold cleared. Other kinds:
"Mark reviewed", nothing written (QuickBooks descriptions aren't catalog names).
ly-usa.com does not follow until its x2.4 price filter is removed
([[project-case-price-tiers-20261201]]).
