# L&Y USA Catalog — Open / Not Yet Done

Split out from `docs/ROADMAP.md` on 2026-07-02.
Companion file: `docs/ROADMAP-COMPLETED.md` (everything already shipped).

**Updated 2026-12-15.** No open code items in the backlog. 2 design items
awaiting design input, 9 items blocked on a setting or an outside answer, 13
items on your side, and the unscoped brainstorm ideas below. Quantity pricing
(case price on full cases, Wholesale on $300+ orders) shipped 2026-12-14/15:
see `docs/ROADMAP-COMPLETED.md`. A full sweep of
every plan, handoff and `docs/memory/` node on 2026-12-09 folded their
remaining open items in here, so this file is the one complete list. The dashboard's
**Background jobs** panel (lib/job-health.ts) shows whether each scheduled
job ran and worked; since 2026-12-08 it also covers backup completeness, the
nightly clean-up and the QuickBooks invoice, rep-name and customer pulls.
This week's rep work (customers, saved orders, gone quiet, calls, Rep code
answers) is in `docs/ROADMAP-COMPLETED.md` under 2026-12-07 → 12-08. (The custom domain shipped as `lyusa.app`, so it moved
to `docs/ROADMAP-COMPLETED.md` on 2026-10-01.) (Volume pricing, cross-sell, credit
applications, and packing slips — previously listed as "Recommended Next" —
shipped 2026-07-02; see `docs/ROADMAP-COMPLETED.md`. The low-stock/webhook
item formerly here shipped since — also moved there.)

---

## Open Backlog

Empty. The one item that lived here — SMS notifications via Twilio (order
received / status change) — was **declined 2026-09-10**. No SMS wanted, Twilio
or any other provider. Recorded rather than deleted so it stops resurfacing as
"the only unblocked item." Order and status notifications stay email-only via
`lib/order-emails.ts`; next candidates come from the Future Brainstorm below.

---

## Blocked / Pending Activation

| Item | What's blocking |
|---|---|
| **Catalog access gate** | Built and hardened (#93, 2026-10-02: HMAC cookie, `/api/*` gated too), still dormant — set `CATALOG_ACCESS_CODE` to activate |
| **Customer sync (Erply ↔ ly-usa.com)** | Rebuilt 2026-12-03 (#330, #333): cap on creates, multi-address matching, skip list in `customer_sync_skips` (seeded). Daily at 09:00 UTC but inert until `SYNC_CUSTOMERS_ENABLED=true` in Vercel. Creating ly-usa.com accounts also needs `SYNC_CUSTOMERS_CREATE_WOO=true`: WooCommerce's New account email is on, so those customers would get a welcome email |
| **Order emails from sales@** | The mail server refuses sales@ as the sender ("not owned by user", checked 2026-12-03). Since #332 emails go out from the mailbox instead (Reply-To kept) and `/admin/emails` logs every send. Fix: set `SALES_ALERT_FROM` to the mailbox in Vercel, or make sales@ a Titan alias, then Send test email |
| **ly-usa.com prices** | ly-usa.com shows case ×2.4 through a must-use plugin ("Dynamic Tier Pricing"), and Erply's Woo app doesn't carry price changes. The push script waits on the plugin's filter being removed |
| **Sales-tax estimate by ship-to state** | Built 2026-10-19 (migration 0066, `lib/sales-tax.ts`, Admin → Sales Tax), estimate only and never sent to QuickBooks. Shows nothing until rates are entered: `sales_tax_states` still empty as of 2026-11-11, all 9 orders since saved as `not_collected`. Waiting on whoever owns tax to answer the questions in `docs/SALES-TAX-PLAN.md`. Same owner: Erply's only tax rate is "tax free 0%" (2026-12-03), so register sales carry no tax either |
| **Sales tax phase 3: QuickBooks exemption** | Set the QuickBooks customer non-taxable (`CustomerMod`) once a resale certificate is verified. `docs/SALES-TAX-PLAN.md` → Phase 3 calls it a separate decision: it writes to the real customer list, so it waits on a yes. Exemptions stay hand-keyed in QuickBooks until then |
| **Erply register sales → QuickBooks** | Nothing built: the Web Connector only keys lyusa.app orders. Plan plus 10 questions for whoever keeps the books in `docs/ERPLY-SALES-TO-QUICKBOOKS-PLAN.md` (#337); one migration + one PR once answered. Until then register sales are keyed by hand |
| **Erply stock webhook** | Never switched on: `ERPLY_WEBHOOK_TOKEN` is unset in Vercel and the webhook isn't registered in Erply, so register sales reach lyusa.app stock only at the nightly sync. Little gain while most stock is the fake 1000 (Known gaps) |
| **Label reader** | `scripts/read-product-labels.ts` built and merged 2026-10-06 (#99), never run: needs `ANTHROPIC_API_KEY` in `.env.local`, billed to the Anthropic API account (~$0.03/photo). See `docs/memory/project-label-reader-20261006.md` |

---

## Design Backlog (open)

Priority order agreed 2026-07-02. Full direction/rationale in `docs/DESIGN-BRIEF.md`.

- [ ] **4. Logo & secondary accent color** — no real logo asset (it's a CSS-built 40×40px box with 9–10px text); only one brand color (`--brand-red`) exists, so status badges ("low stock," "new arrival") compete with CTAs for attention. Needs actual design input (asset + accent color choice) before code. Logo swap happens once in the shared `app/(catalog)/layout.tsx` + `Footer.tsx`.
- [ ] **5. Visual merchandising is thin** — no category banner images or lifestyle photography; the only imagery on the site is individual product shots. Blocked on sourcing photography — sequence last, same tier as hero/trust signals.

---

## Recommended Next

All four prior candidates (volume pricing, cross-sell, credit applications,
packing slips) shipped 2026-07-02. Next candidates TBD — pick from the
Future Brainstorm below.

---

## Future Brainstorm (unscoped)

**Catalog & browsing**
- ~~Duplicate product finder~~ shipped 2026-12-10 (/admin/duplicates,
  lib/duplicates.ts): same name under different SKUs; Hide or Not duplicates
- ~~"Out of stock? Try these"~~ shipped 2026-12-10 (`rankAlternatives` in
  lib/related-products.ts): sold-out product pages list up to 4 in-stock similar items
- ~~Typo-forgiving search~~ shipped 2026-12-10 (`lib/search-forgive.ts`):
  an empty search shows corrected or shortened results; sizes as one word
- ~~Product comparison (side-by-side spec view)~~ shipped 2026-12-09
  (`/compare`, Compare button on product pages)

**Ordering & quotes**
- ~~Manager approval step~~ built 2026-12-09 (migration 0112): rep custom
  prices hold an order until an admin approves them.
- ~~"Usually buys" for reps~~ built 2026-12-09 (migration 0111). Shows
  for a rep's customers once Rep codes are matched and the first invoice
  pull with lines has run.

**Reps**
- ~~Rep quote share link~~ built 2026-12-10 (migration 0117, lib/quotes.ts):
  saved order -> /quote/<token>, printable, customer approves or asks for changes
- ~~Rep activity for the office~~ built 2026-12-09 (`/admin/rep-activity`);
  shows customers per rep once Rep codes are matched.
- ~~"Due to reorder"~~ built 2026-12-09 (`lib/due-to-reorder.ts`). Shows
  once the sales summaries are rebuilt after the first invoice pull with
  lines, and for reps once their Rep codes are matched.
- ~~Rep's own numbers~~ built 2026-12-09 (`lib/rep-sales.ts`, "Your sales"
  on the rep home page, "Sales, 30 days" on Rep activity). Uses the invoice
  headers already pulled; shows for a rep once their Rep codes are matched.

**Sales data (QuickBooks invoice lines)**
- ~~Best Sellers and "Customers also ordered" from real sales~~ built
  2026-12-09 (migration 0115, `lib/sales-stats.ts`). Live once the first
  invoice pull with lines has run and the summaries are rebuilt.
- ~~Slow-moving stock report~~ built 2026-12-09 (`/admin/slow-movers`);
  says "no sales data yet" until the sales summaries are rebuilt after the
  first invoice pull with lines.
- ~~SKU match report~~ built 2026-12-09 (`/admin/sku-match`): share of
  invoiced dollars matched, QuickBooks SKUs not on the site (Add via New
  products), possible SKU mix-ups, products selling but hidden.
- ~~"Buy again" from full history~~ built 2026-12-10 (`lib/buy-again.ts`,
  top of /my-orders): QuickBooks invoice lines (confirmed email tied to
  exactly one customer, via `qb_customer_links` or the directory) plus open
  website orders, no quantities or amounts. Website orders only until then.

**Inventory & fulfillment**
- Multi-warehouse stock visibility
- ~~Low-stock alert settings in the admin~~ built 2026-12-09 (migration
  0114): default threshold and recipients on /admin/products; per-product
  thresholds were already there.
- ~~RMA / returns tracking~~ shipped 2026-12-04 (/admin/returns, migration 0091)
- Shipping-carrier rate quotes + label generation (UPS/FedEx)
- Shipment tracking built 2026-12-10 (migration 0116, `lib/shipments.ts`):
  packages on a converted order, carrier links on the buyer's order page,
  "shipped" email, `order.shipped` webhook, "Converted, not shipped" filter.
- Order approval checklist built 2026-12-10 (`lib/order-checklist.ts`): flags before Converted
  (new customer, over 3x their median invoice, over stock, resale cert,
  QuickBooks customer match, manager hold, custom prices / promo); Converted
  asks to confirm when anything is flagged. No migration.
- Warehouse pick list by bin (scoped 2026-12-10, waiting): no product has a
  bin (Erply can't report it), so it needs a product-to-bin migration and a
  way to fill it first. Open: is there a SKU-to-bin sheet, and does the
  warehouse pick by bin code today?

**Integrations**
- EDI for large retail customers
- ~~Outbound webhook for order events~~ built 2026-12-09 (migration 0113,
  `/admin/webhooks`); sends nothing until a URL is added there.
- QuickBooks Online API (vs. current manual QB Desktop entry)

**Marketing & growth**
- ~~Newsletter / new-arrivals email signup~~ collecting since 2026-12-09
  (footer form, `/admin/newsletter`). Sending to the list is a separate
  decision, not scoped.

---

## What Still Needs to Happen (your side)

- [ ] **Fix the email sender** (found 2026-12-15): every email since
      2026-12-04 (order confirmations, rep alerts, invites, returns) goes out
      from the SMTP login mailbox, not sales@ly-usa.com: Titan refuses
      `SALES_ALERT_FROM` ("not owned by user"). Either make sales@ an alias of
      that mailbox in Titan, or set `TITAN_SMTP_USER` / `TITAN_SMTP_PASS` to
      the sales@ mailbox in Vercel and redeploy. Then "Send test email" on
      `/admin/emails` should show `sent`, not `sent_fallback`.
- [ ] **Check the first real case-priced order in QuickBooks** (#446): when an
      order with full cases plus extra pieces syncs, open its sales order and
      confirm two lines ("3 cases of 12 @ $6.00/ea, case price" + "11 extra @
      $7.20/ea") and the same total as the order.
- [ ] **Match the QuickBooks Rep codes to rep logins** (0 of 43 matched on
      2026-12-08). Until then every rep's customer list, Gone quiet, Call
      next and calls are empty. Ask the reps to answer "Which QuickBooks Rep
      code is yours?" on their home page, then Approve / Decline on
      `/admin/customer-reps` (a dashboard tile shows when answers wait).
      "Use all" there covers 12 codes at once. Owner questions
      (`docs/memory/project-rep-customers-calls-20261208.md`): T/TLSHO and
      CML/CLSHO are two different people sharing a first name; JASHO and
      JACKY may be one person; LA and ML have no login.
- [ ] **Homepage trust numbers (optional):** the homepage banner (2026-12-08)
      only says what the site already states. Years in business, how many
      stores buy from you, or certifications would make it stronger: send
      the real figures and they go in `components/catalog/HomeHero.tsx`.
- [ ] **Apply the missing-info suggestions from Erply**: run
      `node data/suggest-missing-info-from-erply-20261208.mjs --apply`
      (preview found 71; it writes a log, an audit row and supports
      `--undo`). They then wait on `/admin/customer-info`.

- [ ] **Pick customer tiers** on `/admin/customer-tiers` (#329). 3,462 of 3,485
      Erply customers are Wholesale; Distribution-Chain has none. Press Refresh
      from Erply first. Who gets which price is the owner's call.
- [ ] **Publish the products shown from Cleanup on 2026-12-02**: Apply
      anyway on the refused run at `/admin/sync` (the show/hide job refuses
      more than 100 publishes per run; it was still refusing 178 on
      2026-12-08).
- [ ] **QuickBooks changes and Show review** waiting for the owner:
      `/admin/quickbooks-changes` (20 as of 2026-12-03),
      `/admin/show-review` (47 ready).
- [ ] **Product checks for the owner or warehouse** (each a look at the
      product or invoice, no code): the 7 held barcode pairs incl. F286573
      (all hidden, `project-duplicate-barcode-families`); the 41 cross-family
      barcode collisions (`docs/BARCODE-CROSS-FAMILY-COLLISIONS.md`); ~25
      case-count / pack-structure leftovers (`project-case-count-review-20261104`);
      F287826's colour name (`project-carton-name-fixes-20261013`); photo
      leftovers such as Brown Bear vs capybara, 13 size variants sharing one
      photo, and possible duplicates like D701041/D701043
      (`project-photo-review-fixes-20261130`); and whether Base and Exclusive
      tiers can ever come from volume (`project-tier-auto-suggestion-blocked`).

- [ ] **986 cartons still need physically measuring** (as of 2026-09-14) —
      395 on the storefront, 591 hidden. Nothing upstream has a figure for
      these, so no code can fill them: someone has to put a tape measure and
      a scale on a carton. Run
      `node scripts/build-measurement-worklist.mjs` for the fill-in
      spreadsheet (inches and pounds — a sheet filled in in cm/kg is
      undetectable), then
      `node scripts/import-measurement-worklist.mjs --apply` to load it back.
      Single products can be done at `/admin/measurements` instead.
      A further **28 products** hold figures that can't be real and need
      re-measuring — they're on the worklist's "Implausible - Recheck" sheet
      and the matching admin tab.
- [ ] **Decide where Erply bin dimensions and weight limits will live** —
      bin capacity planning is blocked on this. Erply's bin records expose no
      dimension or weight-limit field at all (only `maximumAmount`, a bare
      quantity, unset on all 518 bins), so the sizes have to be stored
      outside Erply. The 516 racks are `aisle-rack-level` codes, so this is
      realistically a handful of rack *types* × dimensions, not 518
      measurements.
- [ ] **Two accounts still stuck unconfirmed** (as of 2026-09-09) — one
      registered 2026-08-13, one 2026-09-01 (see `/admin/users`); both registered while password/
      confirmation email was broken, never confirmed, and have never signed in.
      An unconfirmed account can't sign in even with a correct password, so
      "Set password" on `/admin/users` is the fix — it confirms the address at
      the same time. They may also have given up and moved on; worth a call
      before assuming they still want an account.
- [ ] Formally test mobile layout on iOS Safari + Android Chrome. The rep
      and customer pages are checked in Chrome's iPhone 13 Mini and Pixel 7 emulation by
      `npm run test:e2e:browser` since 2026-12-08 (no sideways scroll, 24 px
      tap targets, axe); a look on real phones is still worth doing.

---

## Known gaps (not on any list above)

- **Erply stock: 1,806 active products still read the fake 1000** (2026-12-03) from the August connectivity test. Left alone by decision; anything that trusts Erply stock (in-store sales, low-stock alerts, in-stock badges) is wrong for those.
- **Erply customer data:** 375 customers have no email (can't sync or be emailed), 25 hold several addresses in one field, and 6 ly-usa.com accounts match two Erply records sharing an address (customer sync dry run, 2026-12-03).

- **Barcode backfill** — 11 known stripped-zero rows still need backfilling in the DB; needs the external source-spreadsheet folder mounted to complete (see `docs/BARCODE-LEADING-ZERO-FIX-HANDOFF.md`).
- **QuickBooks customer matching is unexercised in production** (as of 2026-09-08) — the tiered match, the `needs_review` hold, and its "Use \<match\>" / "create new" buttons are verified against live *data* but no real order has flowed through them yet, and nothing has landed in the review band. Worth checking Admin → QuickBooks after the first order that isn't an exact match.
- **Duplicate customers in QuickBooks, left as-is by decision** (2026-09-08) — a scan of the 4,874-customer directory found ~15 near-certain duplicate pairs (`A Dodsons`/`ADODSONS`, `NVflorist`/`NV FLORIST`, `PALMETTO VILLE`/`PALMETTOVILLE`, …). Merging is a QuickBooks Desktop-only action (rename one to match exactly, accept the merge prompt); qbXML cannot do it. Nothing depends on this — duplicate names now hold for review instead of being guessed at — and the self-heal above cleans up the links afterward.
- **187 emails are shared across multiple QuickBooks customers** (as of 2026-09-08) — reps, buyers spanning venues, and shared AP inboxes (one personal address on 64 records, one venue chain's invoice inbox on 25). Not a defect to fix, but it's why an email match must be unique to auto-link; anyone revisiting the matching tiers should keep that constraint.
