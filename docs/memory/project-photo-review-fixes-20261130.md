---
name: project-photo-review-fixes-20261130
description: 2026-11-30 fixes from the photo-description review: a category change must write category_id AND product_categories (the trigger is insert-only); Woo HTML-encoded names broke the rename guard (#305); label counts go to Case-count review, not straight into renames; 100 renames + 72 category moves, 9 wrong photos taken off, /admin/description-review (0082) replaces the description sheet; open items listed
type: project
---

Writing descriptions from photos for 964 hidden products (2026-11-30) turned
up about 300 record problems: wrong names, colours, sizes, case counts and
categories. Fixed the same day:

- **Renames, 100**, all via `scripts/fix-product-names.ts --plan=<csv>` (Erply,
  WooCommerce and catalog): 23 colours, 36 "different product" names, 20
  sizes/typos, 7 floral-paper pack specs (`20/pk 60bx/cs cs.60`), 3 for
  categories and photos (F287277, T642003, F287815), 11 owner-question typos
  and feet-for-inches (the light-up butterflies D701040-44). Rule used:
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

**Wrong photos (done later on 2026-11-30).** 9 products showed another
product's photo. A search of Downloads, Pictures and the photo folders found
no correct photo for any of them. Their photos were taken off and
`needs_photo` set (`data/wrong-photos-remove-20261130.mjs`, with undo).
- The 5 visible ones were also hidden, by the user's choice: P273606-2,
  P273668, F286809, F287575 and F286877-2.
- The other 4 were already hidden: F286714, F287279-B, B325084-1 and
  F287576.

P273807-25CM got its real photo (`02_Photos/new arrival pics/P273807.png`,
the sloth).

Two of these weren't a wrong name:
- **B325084-1's name is right.** The backpack photo belongs to
  B325084-Backpack, a separate QuickBooks item, so its description was put
  back too.
- **F286809 is an owner question.** QuickBooks and Erply say mint ruffle
  paper, but its SKU family is round box sets.

**Owner questions.** 15 settled questions were closed with an answer that
says what was done (`data/owner-questions-close-20261130.ts`), leaving 53
open.

**Descriptions now have a screen.** `/admin/description-review` (migration
0082, #307) replaces the review spreadsheet: photo, name, the proposed text
(editable) and the photo note, then Approve or Skip. Approve writes only while
the product has no real description, guarded on the value it read. Load a
batch with `node scripts/load-description-review.ts <json> <batch> --apply`,
where each JSON row is `{ sku, description, problems }`. 289 were loaded as
batch `2026-11-30-photos`. That's the 297 from the spreadsheet, minus the 8
whose photo was taken off, because their text described the wrong product.

**Refresh-token errors.** The "Invalid Refresh Token: Refresh Token Not
Found" errors from `/middleware` in the Vercel error list needed no code
change. auth-js 2.108.2 logged them with `console.error`; 2.120.0 (#302,
2026-11-30) logs them with `console.warn`. The last one was on 11-24.

**Left open:**
- "Brown Bear" = capybara (38 names); renaming is the owner's call
  ([[project-descriptions-no-source-20261026]]).
- 13 size variants share one range photo: F286547-*, F286517-*, P273599-*,
  P273669–P273677. No per-variant photos exist on this machine.
  D751053-3D Egg looks like a duplicate of D751053.
- D701041-White and D701043-White are both a white 40" butterfly lamp;
  they may be one product.
- 4 WooCommerce names from the "different" batch still have their old name.
  The user said to leave WooCommerce alone.
- Order emails fail: `SALES_ALERT_FROM` is sales@, but the SMTP user is
  dragon@ ("553 Sender address rejected"). Customer confirmations and rep
  notices for orders are not sent, and the order is still saved. The user
  has to fix this in the Vercel environment.

**Why:** the photo review is the first source that checks names against the
actual product, and the same traps (category links, encoded names, label
counts) will come up whenever it is used again.
**How to apply:** before any category UPDATE, write both tables. Before a
batch rename, dry-run and check for name clashes. Send label counts to the
review page.
