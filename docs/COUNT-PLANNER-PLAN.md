# Stock count planner plan (2026-12-22)

Goal: tell whoever counts **what to count next so each hour of counting
unlocks the most reorder suggestions**, and show how much of the business
already rests on real stock. Builds on stock counting (`/admin/count`,
0121), the reorder report (`lib/reorder.ts`, `lib/reorder-load.ts`) and
purchase orders.

## What exists (checked 2026-12-22)

- **"Count next"** on `/admin/count` (`lib/stock-count-progress.ts`): top 5
  bins/categories by uncounted products weighted by stores buying in 90
  days. It favours big categories: it puts **Papers (469 products) first**,
  which is 6th by sales.
- **No bins assigned yet** (0 active products have `pick_bin_id`): the plan
  works by category until the bin sheet is uploaded, then by bin.
- **3,491 "count first"** products that sell. By pieces sold, Plush and
  Toys & Novelties (~390 products) are ~40% of it; the top 5 categories ~66%.
- **866 of them sit at 0**: some are really out of stock, not placeholders.
- A count can already take any product list: `startCount` builds lines from a
  target, `stock_counts` keeps `category_id` (nullable) and a free `label`.
  **No migration needed.**

## Decisions (owner, 2026-12-22)

1. **Rank by sales value**: dollars per day the uncounted products sell
   (pieces per day x wholesale price per piece: `products.case_price_cents`,
   the QuickBooks price; retail `price_cents` is exactly 2x it, checked
   2026-12-22). Products without one (163 of 3,676) use their category's
   median.
2. **Split big categories by best sellers**: sessions of about 50 products,
   best sellers first. Products that don't sell aren't planned (still
   countable with a whole-category count).
3. **Products at 0 that sell get a quick shelf check**: a separate list,
   walked fast: count 0 = empty (they go to Reorder now once applied), or
   type what's there.
4. **Counting time unknown**: rank only; measure the real pace from the
   first counts and show time estimates once known.

## How it works

- **Value at stake** per product = reorder sales rate x price per piece.
  Only never-counted (placeholder) or stale (counted 90+ days ago) products
  that sell.
- **Sessions**:
  - **Shelf check** sessions: products at 0 (or blank) that sell, best value
    first, 50 per session, across categories.
  - **Category sessions**: per category, its products on 1000 / 999 (and
    stale ones), best value first, 50 per session ("Plush · best sellers 1").
  - Both kinds are **ranked together by session value** (changed in phase 1:
    putting every shelf check first queued a dozen sessions worth under 1%
    each ahead of whole categories); a group's parts stay in order.
  - A product already on an open count is left out; a session that's open
    shows "in progress" with a link.
- **Coverage headline**: "N% of sales value is on known stock": counted (not
  stale), or never counted but on real stock (not a placeholder), which the
  reorder report trusts too. Plus how much the next 5 sessions would add.
- **Pace** (once counts exist): median seconds between consecutive
  `counted_at` in a session (gaps over 10 minutes ignored) -> minutes per
  session and "about N hours to reach 80% coverage".
- **Starting a session** opens a normal count (same phone screen, review and
  apply to Erply), with the session's product list and a label such as
  `Plush · best sellers 1` or `Shelf check 1`. Scanning a product that isn't
  on the list still adds it, as today.

## First run (2026-12-22, phase 1, read-only)

- 2,149 selling products to count (the reorder report's 3,491 "count first"
  includes products with no sales), 801 of them shelf checks, 80 sessions.
- Known stock covers **22%** of sales value now. **7 sessions (350 products)
  reach 80%**, 25 sessions (~1,080 products) reach 95%.
- Shelf check 1 alone adds ~36%: a few of the biggest sellers read 0.

## Pages

- `/admin/count/plan`: coverage headline; shelf-check sessions; ranked
  category sessions (products, value per day, share of what's left, cumulative
  coverage, time once measured) each with **Start**; **Download plan (.xlsx)**
  with one sheet per session (SKU, name, value rank) to print for the floor.
- `/admin/count`: "Count next" uses the same ranking (top 5 sessions) and
  links to the full plan (the old bin/category list if the plan can't load).
  The dashboard tile does **not** show coverage (changed in phase 2): the plan
  needs the reorder data (~1.5 s) and the dashboard already takes ~4 s.

## Phases (each its own PR)

| # | What | Size |
|---|---|---|
| 1 | `lib/count-plan.ts` (pure: value per product with the price fallback, shelf-check and category sessions of 50, ranking, coverage, pace from timestamps) + loader from the reorder data + tests (**done 2026-12-22**: `lib/count-plan-load.ts`) | S |
| 2 | `/admin/count/plan` page + Start a session (`startCount` takes a product list and label) + "Count next" and dashboard on the new ranking + browser test (start a session, cancel it) (**done 2026-12-22**, without the dashboard; a session can't start while any of its products is on an open count) | M |
| 3 | Plan download (.xlsx, a sheet per session) + time estimates once a pace is measured (**done 2026-12-22**: `lib/count-plan-xlsx.ts`, `/admin/api/count/plan-export`; live: 80 sessions, 81 sheets, ~0.8 MB) | S |

No migration. Read-only until someone presses Start (which opens a count,
as today; nothing reaches Erply before Apply).

## Open questions

- Session size 50 is a guess; change it after the first real session.
- Once the bin sheet is uploaded, sessions follow bins (walking order) instead
  of categories; revisit then.

## Review fixes (2026-12-22)

- **No product can be on two unapplied counts** (bin, category, planned
  session, or added by scan): each count applies counted - snapshot, so the
  same correction would reach Erply twice. `openCountHolding` in
  `lib/stock-count-db.ts`; refuses if the check itself fails.
- "80% after N sessions" says "Already past 80%" when it is.
- Start buttons stay disabled while the count opens (no double start).
