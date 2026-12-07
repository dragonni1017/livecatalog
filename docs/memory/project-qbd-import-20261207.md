---
name: project-qbd-import-20261207
description: 2026-12-07 QuickBooks Desktop export -> catalog: how to clean it, what "new" really means, duplicate trap, what it can/can't update; scripts in data/qbd-20261207/
type: project
---

How a hand-exported QuickBooks Desktop file was turned into catalog work on
2026-12-07 (`Downloads/QBD12-7-26.xlsm`, copied to `data/qbd-20261207/source/`).
Scripts and outputs are in `data/qbd-20261207/` (local-only, never committed).

**1. Know which report it is.** That file was "Inventory Stock Status by Item":
grouped by category and item type, columns Item / Description / On Hand /
Available / Sales/Week, **no prices**, and On Hand is negative for ~2,300 items.
It can name, describe and pack products; it can't price them (prices come from
the QBWC item pull + /admin/quickbooks-changes) or stock them (Erply).

**2. Cleaning rules** (`compare.mjs`): skip category/type heading rows and
"Total ..." rows; SKU cell: trim, drop trailing ".", `" - "` -> `"-"`, strip a
`Parent:` prefix. A product is an L&Y-shaped SKU
(`^[A-Za-z0-9]{1,3}\d{3,}(-[A-Za-z0-9][A-Za-z0-9 .]*)?$`; variant suffixes can
contain spaces: `F287456-AQUA BLUE`, `P273617-60 cm`) or any SKU already in
the catalog. Everything else is old free text (`bank Fee`, `Dino backpack`) or
old-style SKUs (`C20051A`, `ASL017A-Bei`). Don't filter by QuickBooks category:
"Gift Card" and "Plastic Bag" hold real catalog products. Keep the duplicate
row that has a description.

**3. "Not in the last export" is NOT "new".** Earlier exports (Sept 4) had
already been filtered, so 575 of 646 "new" items were COVID-era junk (face
shields, masks). A real new product is on a recent container arrival list, or
QuickBooks gives it an active price > $0 with stock. That left 71.

**4. Duplicates under a second code.** QuickBooks re-used `F288101` for an
"Acrylic Perfume Box" and set the Foldable Box up as `F288101-BOX`, while the
catalog/Erply already sold the box as `F288101` (photo label confirms). Batch 1
created `F288101-BOX` in Erply anyway (kept hidden; archive one in Erply). The
build now BLOCKS an item whose catalog family member has the same name; colour
variants (`F288023-VLT`) still pass. "Check" notes must never be advisory for
same-name family matches.

**5. Pack parsing.** `lib/qb-pack.ts` missed "48/box" as pieces per pack
(fixed, #372). "Only the case count is known -> sold singly" and "pack copied
from neighbours" are review notes, not blockers (the Dec 1 batches created such
rows). QuickBooks sometimes contradicts itself ("24pcs/bx 576pcs/cs 30bx/cs").

**6. Names.** QuickBooks descriptions carry pack counts, carton sizes (also as
`24' x 17' x 12'`, `7*9 inch`, `2.04 inch W*2.04 inch H`), weights, `360 c/cs`,
`300 flowers/case`, `- - -`. Strip all of that and compare word sets; only real
wording differences go to /admin/name-review (115 of 860).

**7. Stock 999/1000 is the Erply placeholder** (Known gaps), never evidence a
product is still in stock.

**Outcome 2026-12-07:**
- **New products:** 39 created (Erply + catalog, hidden). 28 uploaded with photos and shown as backorder (undo file in data/). 36 blocked items are listed in `qb-fix-list-20261207.xlsx`.
- **Review queues:** 165 case counts went to /admin/case-count-review and 115 names to /admin/name-review, both as batch `2026-12-07-qbd`.
- **Removed products:** a hide-or-check list of 16 is in `removed-products-20261207.xlsx`.

**How to apply:** for the next export, copy `data/qbd-20261207/` scripts, point
them at the new file, and keep rules 3, 4 and 7. See [[project-qb-item-pull]],
[[project-qb-changes-review-20261202]], [[project-review-queues-20261204]].
