---
name: project-review-queues-20261204
description: 2026-12-04 the three review pages (description, case-count, name) got bulk select/approve; their queues had stalled for weeks; most photo notes were stale after the 2026-11-30 fixes; one shipment or label is not proof of a case count; "Brown Bear = capybara" is the owner's own call
type: project
---

**State before:** Description review 493 pending (since mid-Nov), Case-count
review 115 (none decided since 2026-11-04), Name review 120 (since 2026-10-29).
All approved one row at a time, so nothing moved. The bottleneck was
deciding, not writing.

**Bulk tools (#351, #352, #353):** checkboxes, "Select all shown" (works with
each page's filter), and bulk approve/skip. Every bulk run goes row by row
through the page's existing POST route, so each row keeps its guards (audit
first; renames go Erply -> WooCommerce -> catalog, each refusing if the live
name changed; descriptions refuse a product that gained one). Rows being
edited, renamed since loading, or without a suggestion are excluded.
Shared code: components/admin/useBulkReview.ts.

**Photo notes go stale.** Of 385 notes on pending description rows, the
2026-11-30 pass had already fixed most: 57 of 64 category notes (products
already moved; 48 to exactly the suggested category), 83 carried "[Name fixed
2026-11-30.]". A first auto-proposal of category moves would have moved ~40
products BACK into the wrong category because it only caught quoted
categories. **How to apply:** before acting on any note, compare it with the
product's CURRENT state, not the note's. data/desc-notes-cleanup-20261204.mjs
strips resolved sentences (keeps open ones, e.g. label pack counts).

**Case counts:** a suggestion needs 2+ sources agreeing
(lib/case-count-review.ts suggestedCaseCount). One shipment or one label alone
is evidence, not the answer ([[project-case-count-review-20261104]]). Only 13
of 115 qualified. Prices don't depend on case_pieces (tier/retail = QuickBooks
price x multiplier), so case-count renames change no price.

**Pack layout vs case total:** a label like "12/bag, 20 bags/cs" against a name
"240/pk 1bx/cs" is the same 240 per case; not a case-count issue, and the
case-count page can't change pieces per pack anyway. 57 such notes were left
out of the case-count batch.

**"Brown Bear" = capybara** is the owner's own finding (16 rows in the
2026-10-29 owner name review, category "Brown Bear = capybara"); 14 more
products added 2026-12-04 under the same category. Not a deliberate name.

**Worklist** for what needs a person (wrong photos, label size vs name,
duplicates, label printing errors): data/photo-notes-20261204/photo-note-worklist-20261204.xlsx.
The "size" bucket was mostly "no label in the photo", not real mismatches.
