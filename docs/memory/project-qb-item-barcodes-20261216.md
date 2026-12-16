---
name: project-qb-item-barcodes-20261216
description: 2026-12-16 QuickBooks item barcodes now pulled (0119, qb_item_directory.barcode, text); ~3,200 of 7,292 QB "barcodes" are the SKU or other text, only 8-14 digits are used; 42 of the day's 43 new products backfilled via scripts/fill-barcodes.ts
type: project
---

**QuickBooks item barcodes are pulled since #457 (migration 0119, applied
2026-12-16).** `qb_item_directory.barcode` holds QuickBooks' `BarCodeValue` as
typed. The item pull reads values as TEXT (`parseTagValue: false` in
lib/qbxml.ts): the shared XML parser would turn `012345678905` into a number
and drop the zero (29 QuickBooks barcodes start with 0).

**Most QuickBooks "barcodes" aren't barcodes.** First pull with 0119: 7,248 of
7,292 items have something there; 3,903 are 12-digit UPCs, but **3,218 contain
letters, often the SKU itself** (F288256 = "F288256"), and a few look like
dates (F288223 = "2026080310"). Only 8-14 digit values are used
(lib/new-product-proposal.ts); the new-products page proposes one after typed /
scanned and the container file's UPC.

**Backfill of the 43 products created 2026-12-16** (all blank), with
`scripts/fill-barcodes.ts` (blank-only, Erply first, audited, undo files in
data/): 23 from the container lists (via data/qbd-20261207/
new-products-batch1-20261207.xlsx), 19 from QuickBooks; F288256 has no real
barcode anywhere (scan it). 22 of the container-list 23 match QuickBooks; for
F288223 QuickBooks has the date-like value, the container UPC was kept.

**Why:** the user asked why new products from QuickBooks had no barcodes.

**How to apply:** to fill blanks on other products later, build a `sku,barcode,why`
plan from `qb_item_directory.barcode` filtered to 8-14 digits and run
scripts/fill-barcodes.ts (dry run, then the user applies). Never change an
existing barcode. Related: [[project-case-break-pricing-20261214]].
