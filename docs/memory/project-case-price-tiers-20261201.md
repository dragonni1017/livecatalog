---
name: project-case-price-tiers-20261201
description: 2026-12-01/02 price model — QuickBooks = CASE price; Erply product price = case; Erply lists Retail 8 x2 (quarter up), Wholesale 7 x1.2, Dist-Chain 9 x1.1, Exclusive 10 x1.5 (nickel up), group rules = markups; lyusa.app retail = case x2; ly-usa.com = case x2.4 via its mu-plugin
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
**2026-12-02 ~17:08-18:30 UTC, second incident:** the OLD Erply->Woo
integration (woocom.erply.com "Erply To Woocommerce Sync API", config read
via POST /v2/config/get with sessionKey+clientCode headers; `sync_price:true`)
DOES push Erply's retail into Woo `regular_price` when a product changes in
Erply (the 12-02 description seed set it off): 2,669 showed retail x2.4. Fixed
by storing retail/2.4 (shows within 1c; 0 orders). The user then had the old
integration switched OFF (`active:false`,
`data/erply-woo-integration-toggle-20261202.mts --on` to undo) to try
WooCommerce Integration 2.0. **Any integration with price sync on reproduces
this until the x2.4 filter is gone.** 2.0 saved but couldn't register order
webhooks ("shop did not answer"; same shopUnreachable as the old one).
Also: Erply price changes made the Woo app re-publish 672 hidden products
(drafted again by the catch-up); the GitHub hourly schedule had not fired once.

Comparison script: `data/qb-case-price-tiers-compare-20261201.mts` (2,592
priced; retail -17% median; 334 from $0).

**FINAL MODEL, 2026-12-02 ~20:00 UTC (supersedes "Erply price = retail" above).**
ly-usa.com's x2.4 is a must-use plugin ([[project-woo-price-integration-markup-bug]]),
so the user chose: **Erply's product price = the CASE price**.
- Erply lists (all fixed PRODUCT rows, one per priced product): Retail (8)
  case x2 up to the quarter (POS walk-in = "Retail" group 21), Wholesale (7)
  x1.2, Distribution-Chain (9) x1.1, Exclusive (10) x1.5, up to the nickel.
  PRODGROUP rules are now MARKUPS on the case price (8 -100, 7 -20, 9 -10,
  10 -50; negative discountPercent = markup) as a safety net for new products.
  Lists/group renamed "base" -> "case" (group 20 "Case price").
- Products without a QuickBooks price (809): case = old Erply retail / 2.
- `lib/erply.ts erplyPrices()`: the sync reads Erply's price as the case
  price -> `case_price_cents`, retail = case x2 up to the quarter (PR #320).
- QuickBooks changes approval writes Erply price = case, Retail list = x2,
  tier lists (PR #320).
- ly-usa.com: WooCommerce Integration 2.0 (old v1 switched OFF,
  `data/erply-woo-integration-toggle-20261202.mts --on` to revert) with price
  sync "keep updated" sends the case price; the plugin shows case x2.4 (user
  OK'd more markup online). 3,309 pushed by Erply, 164 it skipped were set
  directly (`data/woo-case-prices-stuck-20261202.mts`).
- Undo the Erply side: `data/erply-case-base-20261202.mts --undo=...-undo-2026-12-02T19-51-56.json`.
- Every bulk Erply change makes the integration re-publish hidden products;
  the hourly show/hide job (WOO_VISIBILITY_MAX_DRAFT=1000) cleans that up.
