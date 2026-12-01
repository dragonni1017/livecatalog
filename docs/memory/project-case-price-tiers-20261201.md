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

Comparison script: `data/qb-case-price-tiers-compare-20261201.mts` (2,592
priced; retail -17% median; 334 from $0).
