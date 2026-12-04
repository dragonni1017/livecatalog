# L&Y USA Catalog — Open / Not Yet Done

Split out from `docs/ROADMAP.md` on 2026-07-02.
Companion file: `docs/ROADMAP-COMPLETED.md` (everything already shipped).

**Updated 2026-12-03.** No open code items in the backlog. 3 design items
awaiting design input, 5 items blocked on a setting or an outside answer, 7
items on your side, and the unscoped brainstorm ideas below. The dashboard's
**Background jobs** panel (lib/job-health.ts) now shows whether each scheduled
job ran and worked. (The custom domain shipped as `lyusa.app`, so it moved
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
| **Sales-tax estimate by ship-to state** | Built 2026-10-19 (migration 0066, `lib/sales-tax.ts`, Admin → Sales Tax), estimate only and never sent to QuickBooks. Shows nothing until rates are entered: `sales_tax_states` still empty as of 2026-11-11, all 9 orders since saved as `not_collected`. Waiting on whoever owns tax to answer the questions in `docs/SALES-TAX-PLAN.md` |

---

## Design Backlog (open)

Priority order agreed 2026-07-02. Full direction/rationale in `docs/DESIGN-BRIEF.md`.

- [ ] **4. Logo & secondary accent color** — no real logo asset (it's a CSS-built 40×40px box with 9–10px text); only one brand color (`--brand-red`) exists, so status badges ("low stock," "new arrival") compete with CTAs for attention. Needs actual design input (asset + accent color choice) before code. Logo swap happens once in the shared `app/(catalog)/layout.tsx` + `Footer.tsx`.
- [ ] **5. Homepage hero / trust signals** — goes straight from header to best-sellers grid; no banner, no "why buy wholesale from us" trust signals (years in business, customer count, certifications). Blocked on trust-signal copy/numbers — sequence last.
- [ ] **5. Visual merchandising is thin** — no category banner images or lifestyle photography; the only imagery on the site is individual product shots. Blocked on sourcing photography — sequence last, same tier as hero/trust signals.

---

## Recommended Next

All four prior candidates (volume pricing, cross-sell, credit applications,
packing slips) shipped 2026-07-02. Next candidates TBD — pick from the
Future Brainstorm below.

---

## Future Brainstorm (unscoped)

**Catalog & browsing**
- Product comparison (side-by-side spec view)

**Ordering & quotes**
- Manager approval step (rep → manager → admin)

**Inventory & fulfillment**
- Multi-warehouse stock visibility
- ~~RMA / returns tracking~~ shipped 2026-12-04 (/admin/returns, migration 0091)
- Shipping-carrier rate quotes + label generation (UPS/FedEx)

**Integrations**
- EDI for large retail customers
- Outbound webhook for order events
- QuickBooks Online API (vs. current manual QB Desktop entry)

**Marketing & growth**
- Newsletter / new-arrivals email signup

---

## What Still Needs to Happen (your side)

- [ ] **Pick customer tiers** on `/admin/customer-tiers` (#329). 3,462 of 3,485
      Erply customers are Wholesale; Distribution-Chain has none. Press Refresh
      from Erply first. Who gets which price is the owner's call.
- [ ] **Publish the 200 products shown from Cleanup on 2026-12-02**: Apply
      anyway on the refused run at `/admin/sync` (the show/hide job refuses
      more than 100 publishes per run).
- [ ] **QuickBooks changes and Show review** waiting for the owner:
      `/admin/quickbooks-changes` (20 as of 2026-12-03),
      `/admin/show-review` (47 ready).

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
- [ ] Formally test mobile layout on iOS Safari + Android Chrome

---

## Known gaps (not on any list above)

- **Erply stock: 1,806 active products still read the fake 1000** (2026-12-03) from the August connectivity test. Left alone by decision; anything that trusts Erply stock (in-store sales, low-stock alerts, in-stock badges) is wrong for those.
- **Erply customer data:** 375 customers have no email (can't sync or be emailed), 25 hold several addresses in one field, and 6 ly-usa.com accounts match two Erply records sharing an address (customer sync dry run, 2026-12-03).

- **Barcode backfill** — 11 known stripped-zero rows still need backfilling in the DB; needs the external source-spreadsheet folder mounted to complete (see `docs/BARCODE-LEADING-ZERO-FIX-HANDOFF.md`).
- **QuickBooks customer matching is unexercised in production** (as of 2026-09-08) — the tiered match, the `needs_review` hold, and its "Use \<match\>" / "create new" buttons are verified against live *data* but no real order has flowed through them yet, and nothing has landed in the review band. Worth checking Admin → QuickBooks after the first order that isn't an exact match.
- **Duplicate customers in QuickBooks, left as-is by decision** (2026-09-08) — a scan of the 4,874-customer directory found ~15 near-certain duplicate pairs (`A Dodsons`/`ADODSONS`, `NVflorist`/`NV FLORIST`, `PALMETTO VILLE`/`PALMETTOVILLE`, …). Merging is a QuickBooks Desktop-only action (rename one to match exactly, accept the merge prompt); qbXML cannot do it. Nothing depends on this — duplicate names now hold for review instead of being guessed at — and the self-heal above cleans up the links afterward.
- **187 emails are shared across multiple QuickBooks customers** (as of 2026-09-08) — reps, buyers spanning venues, and shared AP inboxes (one personal address on 64 records, one venue chain's invoice inbox on 25). Not a defect to fix, but it's why an email match must be unique to auto-link; anyone revisiting the matching tiers should keep that constraint.
