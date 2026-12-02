---
name: project-case-price-tiers-20261201
description: 2026-12-01 user's price rules — QuickBooks price is the CASE price; tiers case x1.1/x1.2/x1.5 up to the nickel, retail case x2 up to the quarter (.75 ok); migration 0084 + tierUnitPriceCents; Erply still to switch
metadata:
  type: project
---

**The rules (user, 2026-12-01)**, replacing "QuickBooks x2.4, nearest quarter
skipping .75" ([[project-price-sheet-base-20261112]]):

| Tier | Who | Price |
|---|---|---|
| Case | QuickBooks Desktop sales price, kept exactly | x1.0 |
| Distribution Chain | full cases, big quantities | x1.1, up to the nickel |
| Wholesale | stores buying item/pack, under a case | x1.2, up to the nickel |
| Exclusive | a few companies | Wholesale +25% = x1.5, up to the nickel |
| Retail | default, both sites | x2, up to the quarter, .75 allowed |

The old x2.4 was Wholesale +100% (case x1.2 x2), NOT a rounding artifact:
0 of 204 items with a case price over $10 fit x2 with any rounding. Nickel
for tiers because quarter rounding made Distribution Chain = Wholesale on
700 products (48 at the nickel).

**Code (PR case-price-tiers):** `products.case_price_cents` and
`price_tiers.case_multiplier` (migration 0084). `tierUnitPriceCents` in
`lib/order-rules.ts` is the one function for cards, product page, cart,
reprice, order charge (via `priceWithPromotion`), line card and price list:
case x multiplier when both are set, capped at retail; otherwise the old
percent off retail. Case-priced lines are priced per unit x qty (the percent
path still rounds the line total).

**Order of switching matters:** today's tiers are % off retail. With retail
at case x2, "Wholesale 50% off" = case x1.0, a 17% cut. So case prices must
be loaded into the catalog (and Erply's tier price lists made fixed
per-product prices) BEFORE or WITH the retail push to Erply, never after.

**DONE 2026-12-01/02** (catalog `case_price_cents` loaded for 2,671 via
`data/load-case-prices-20261201.mts`; Erply via
`data/erply-case-prices-20261201.mts`): 2,592 PRODUCT rules on each of
Wholesale (7) / Distribution-Chain (9) / Exclusive (10), retail case x2 on
2,416, catalog set to match and 335 hand-set holds cleared ("rule wins").
All read back exactly. Erply facts proven live: a PRODUCT rule (`savePriceList`
`type#=PRODUCT`, `id#`, `price#`, VAT 0 so price = final) **overrides** the
list's PRODGROUP %; remove with `deleteProductInPriceList` +
`priceListProductIDs` (row ids from `getProductsInPriceList`, NOT product ids;
`removeItemsFromPricelist` errors 1011); check real prices with
`calculateShoppingCart` (`rows['1'].finalPrice`). savePriceList is slow
(~10 min per 2,600 rows).

**ly-usa.com prices did NOT follow (2026-12-02).** Erply's Woo app doesn't
carry price changes (2 of 2,416), and Woo prices match neither Erply nor the
catalog. A direct push (`data/woo-prices-case-20261202.mts`) went wrong:
**ly-usa.com shows and charges stored `regular_price` x2.4, and the REST API
reads the filtered value too** ([[project-woo-price-integration-markup-bug]],
still unfixed). Storing retail showed retail x2.4 on 2,451 products for ~10
minutes; reverted by storing old shown / 2.4 (all 2,451 back within 1c, 0
orders in the window). Woo stored prices are NOT case prices either (25 of
2,448). Fix belongs to the WordPress team (remove the x2.4 filter), then the
push script can run (it refuses without `--after-wordpress-filter-removed`).
Also: Erply price changes made the Woo app re-publish 672 hidden products
(drafted again by the catch-up); the GitHub hourly schedule had not fired once.

Comparison script: `data/qb-case-price-tiers-compare-20261201.mts` (2,592
priced; retail -17% median; 334 from $0).
