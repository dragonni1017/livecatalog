---
name: project-case-break-pricing-20261214
description: 2026-12-14/15: full case at the case price + $300 orders at Wholesale, tiered only, LIVE (2 Vercel env switches); order_items.unit_price_cents is RETAIL, so the paid price comes from line_total (split cases + extras, same as QuickBooks)
type: project
---

**The rules (user, 2026-12-14):**
- **Case break**: each FULL case is charged at `products.case_price_cents`;
  leftover pieces stay at the buyer's piece price until another full case
  (user's "option A": 40 of a 36-case = 36 at case + 4 at piece, NOT all 40
  at case).
- **$300 rule**: an order of $300+ counted at the buyer's own prices (case
  break included, counted BEFORE the discount so it can't flip back under)
  gets the Wholesale tier's price per line where cheaper. Full cases, a better
  tier and a rep's hand price keep theirs.
- **Tiered only** for both (`CASE_BREAK_TIERED_ONLY`,
  `ORDER_WHOLESALE_TIERED_ONLY` in lib/order-rules.ts). "Tiered" = case
  multiplier or discount; the Retail tier (0%, no multiplier) and a rep with
  no tier picked are NOT tiered.

**Live** since 2026-12-14 (#443; cards #449, line card/price list #450): the
user set `CASE_BREAK_PRICING=1` and `ORDER_WHOLESALE_PRICING=1` in Vercel
production. Off = delete the var + redeploy.

**Who it reaches today:** prices only show to customers with a tier and reps
(`prices_require_tier`). On 2026-12-14 all 35 tiered customers were
Wholesale, so the $300 rule changed nothing for any of them; it only helps a
tier priced above Wholesale (Exclusive).

**`order_items.unit_price_cents` is the catalog (retail) price, not what was
paid.** Tier, case and $300 pricing only change `line_total_cents` (true for
tiers since long before this). Anything that shows or values a per-piece
price must use lib/order-line-price.ts `paidPrice()` (#448), never
unit_price_cents: emails, order pages, admin views/exports, quotes, returns.
Exception on purpose: manager approval compares a rep's hand price against
it as the list price.

**QuickBooks** takes one Rate per line, and a case-break line has no exact
one (3 cases of 12 at $6.00 + 11 at $7.20 = $295.20 / 47 = $6.2809, sent as
$6.28 = $295.16). lib/qb-order-lines.ts (#446) sends it as two lines when
full cases x the CURRENT case price + extras x one whole-cent price rebuild
the total exactly; otherwise one rounded line as before. paidPrice uses the
same split, so emails/pages/Excel match QuickBooks. Not yet seen on a real
synced order: the first one should be opened in QuickBooks to confirm.

**Testing live:** the browser suite's "Case break" section has been run
alone against lyusa.app (the full suite would fill the newsletter / Rep code
forms, which email in production). Real test orders were placed twice and
dismissed as `test` (ORD-2026-EXC-0053, ORD-2026-0054), never deleted: the
reference number is a count of the year's orders, so deleting one lets the
next real order reuse a number the reps already saw.

**Baseline:** 0 real orders under the new pricing by 2026-12-15; 448 of 452
order lines already had unit x qty = line total.

Related: [[project-case-price-tiers-20261201]], [[project-customer-pricing-20261016]], [[project-order-emails-20261215]].
