---
name: project-photo-review-fixes-20261130
description: 2026-11-30 fixes from the photo-description review: a category change must write category_id AND product_categories (the trigger is insert-only); Woo HTML-encoded names broke the rename guard (#305); label counts go to Case-count review, not straight into renames; 86 renames + 72 category moves done, open items listed
type: project
---

Writing descriptions from photos for 964 hidden products (2026-11-30) turned
up about 300 record problems: wrong names, colours, sizes, case counts and
categories. Fixed the same day:

- **Renames, 86**, all via `scripts/fix-product-names.ts --plan=<csv>` (Erply,
  WooCommerce and catalog): 23 colours, 36 "different product" names, 20
  sizes/typos, 7 floral-paper pack specs (`20/pk 60bx/cs cs.60`). Rule used:
  the L&Y label on the photo shows the SKU; if it's the product's own SKU, the
  photo is right and the name is wrong. Plans and builders are in `data/`
  (`product-name-fixes-*-20261130.csv`).
- **Categories, 72** (`data/category-fix-apply-20261130.ts`,
  `data/category-fix-held-apply-20261130.ts`).

**Category changes need both tables.** The storefront files a product by
`product_categories` (migration 0038); `products.category_id` is only the
primary. The `sync_primary_category_to_product_categories` trigger runs on
INSERT only, so an UPDATE of `category_id` leaves the product filed under its
old category (or under none). `data/uncategorized-fix-20261130.ts` did exactly
that for 6 products; repaired the same day. Do it the way PATCH
`/admin/api/products` does: delete the link to the old primary, insert the new
link, set `category_id`, keep any other links.

**WooCommerce returns names HTML-encoded** (`&amp;`). The rename guard in
`lib/product-name-fix.ts` compared raw values, so any name with "&" was
skipped as "differs from expected", or failed as "did not stick" after a
successful write, which also skipped the catalog step. Fixed in #305
(`decodeWooName` in `lib/woo.ts`). Same decoding was already needed for the
Woo-vs-catalog comparison ([[project-woo-vs-catalog-20261104]]).

**Label counts are evidence, not corrections.** Per
`docs/PRODUCT-NAMING-STANDARD.md`, a label or carton count doesn't say how a
product is sold. The 40 label/name case-count conflicts were loaded as batch
`2026-11-30-labels` on `/admin/case-count-review` (now 112 pending with the
11-04 batches, [[project-case-count-review-20261104]]). Only pieces-per-pack
fixes on floral papers were renamed directly, because that page can change
only the case part.

**Left open:**
- "Brown Bear" = capybara (38 names); renaming is the owner's call
  ([[project-descriptions-no-source-20261026]]).
- 9 products show another product's photo, 5 of them visible: P273606-2,
  P273668, F286809, F287575, P273807-25CM. The other 4 are hidden: F286714,
  F287279-B, B325084-1, F286877-2. F287576 has F287576-PAPER's photo.
- 13 size variants share one range photo: F286547-*, F286517-*, P273599-*,
  P273669–P273677. D751053-3D Egg looks like a duplicate of D751053.
- 4 WooCommerce names from the "different" batch still have their old name.
  The user said to leave WooCommerce alone.
- 297 descriptions are waiting for the user's decision in
  `data/descriptions-review-20261130.xlsx`.

**Why:** the photo review is the first source that checks names against the
actual product, and the same traps (category links, encoded names, label
counts) will come up whenever it is used again.
**How to apply:** before any category UPDATE, write both tables. Before a
batch rename, dry-run and check for name clashes. Send label counts to the
review page.
