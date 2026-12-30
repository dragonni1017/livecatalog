# Erply warehouse sales → QuickBooks: plan and questions

Status: **plan, nothing built** (2026-12-03; build steps added 2026-12-30,
section 5). Needs answers from whoever keeps the books (section 1) before any
code, **and** real register sales to key: measured 2026-12-30, Erply has no
register sales in the last year (see section 5). The weekly register-sales
watch (`lib/register-sales-run.ts`, job `register_sales`) warns on the
dashboard as soon as the register is used; that's the trigger to build.

The questions in section 1, rewritten as a plain-language answer sheet for the
bookkeeper (2026-12-17): `docs/ERPLY-SALES-BOOKKEEPER-HANDOFF.md`.

## Why

The warehouse is going live on Erply's register (warehouse 1, register
"Warehouse"; Store LA is not in use). Today nothing carries an Erply sale into
QuickBooks Desktop. The only automatic path into QuickBooks is lyusa.app's
order flow: the Web Connector (`app/api/qbwc/route.ts`, every 15 minutes) keys
each approved lyusa.app order as a **Sales Order** (`buildSalesOrderAddRq` in
`lib/qbxml.ts`), creating the customer and items if needed. So once the
register is used, every warehouse sale would have to be typed into QuickBooks
by hand, or the books miss it.

## 1. Questions for the bookkeeper / accountant

Each answer changes what gets built. Suggested defaults in *italics*.

1. **What should one register sale become in QuickBooks?**
   - (a) a **Sales Receipt** per sale (paid on the spot), *suggested for walk-in / paid sales*;
   - (b) an **Invoice** per sale (customer pays later, net terms), *suggested only for sales put on account*;
   - (c) **one summary Sales Receipt per day** per payment type (less detail in QuickBooks, items not tracked per sale).
2. **Walk-in customers:** which QuickBooks customer? *A single customer such as "Warehouse Walk-in".*
3. **Named customers** (a Wholesale customer picked at the register): book under their own QuickBooks customer? *Yes, matched the way lyusa.app orders are: exact name, then a unique email; anything unsure waits for review instead of guessing.*
4. **Payment methods:** how do Erply's payment types map to QuickBooks payment methods and deposit accounts? Erply has: cash, card, wire transfer, check, credit invoice, gift card, store credit. *Cash/card/check → Undeposited Funds; "credit invoice" means on account (an Invoice, not a Receipt).*
5. **Returns and refunds** at the register: a QuickBooks **Credit Memo** (or Refund Receipt)? *Credit Memo per return.*
6. **Sales tax:** Erply's only rate is "tax free 0%". Are all warehouse sales to resellers (tax-exempt)? If not, which QuickBooks sales-tax item/code applies? (See `docs/SALES-TAX-PLAN.md`.)
7. **ly-usa.com orders** also land in Erply (as invoices from register "ly-usa.com"). Do they reach QuickBooks today some other way (by hand)? *If yes, leave them out of this so nothing is booked twice.*
8. **Cut-over date:** from which day should register sales go to QuickBooks automatically, and will people stop entering them by hand from that day? Double entry is the main risk.
9. **Review before keying?** Should each day's sales wait for an approval on an admin screen, or go straight to QuickBooks? *Straight through, with a review hold only for customers that can't be matched.*
10. **Income account(s):** the same account lyusa.app items use (`QB_INCOME_ACCOUNT_NAME`, "Revenue")? A separate one for in-person sales?

## 2. What Erply gives us per sale

Checked against the live account (2026-12-03), via `getSalesDocuments` / `getPayments`:

- **Document:** id and number, type (`CASHINVOICE` at the register, `INVWAYBILL` invoice, `CREDITINVOICE` return), state (`READY` = confirmed), date and time, register (`pointOfSaleID`), warehouse, customer (`clientID`; 3 is the walk-in), totals (`netTotal`, `vatTotal`, `total`), `paymentStatus`, links to base and credit documents.
- **Lines:** `productCode` (= SKU = the QuickBooks item name), quantity, unit price, discount, final net price, line total.
- **Payments:** type (`CASH`, `CARD`, `TRANSFER`, …), amount, date, card type (no card numbers stored here).

Enough to build a QuickBooks Sales Receipt, Invoice or Credit Memo line for line.

## 3. Proposed design (once section 1 is answered)

1. **Pull:** once a day after close (and a "pull now" button), read confirmed
   Erply sales documents for warehouse 1 / register "Warehouse" since the
   last pull. Only `READY` documents; drafts never.
2. **Queue:** new table `erply_sales_qb_queue`, one row per Erply document,
   **unique on the Erply document id**, so a re-pull can never queue the same
   sale twice. Status: pending → keyed / needs_review / error, with the
   QuickBooks TxnID once keyed.
3. **Key:** the Web Connector picks queued rows after lyusa.app orders, using
   new qbXML builders in `lib/qbxml.ts` (`SalesReceiptAdd`, `InvoiceAdd`,
   `CreditMemoAdd`, per the answers). Customers and items reuse what exists:
   the customer matching and review hold from lyusa.app orders, `ItemQuery`
   by SKU, `ItemAdd` for an item QuickBooks doesn't have yet.
4. **Admin screen:** `/admin/erply-sales`: each day's sales, what was keyed,
   what's held (unmatched customer, unknown item, QuickBooks error), with
   retry. A line on the dashboard's Background jobs panel.
5. **Safety:** keyed exactly once (unique id + QuickBooks TxnID stored); a
   QuickBooks error stops that sale only; nothing before the cut-over date;
   audit row per keyed sale.

Size: one migration, one PR (pull + queue + qbXML builders + Web Connector
branch + admin screen + tests), similar to the lyusa.app order flow.

## 4. Until this exists

Warehouse register sales must be entered in QuickBooks by hand, or the
register shouldn't be used for sales yet. Erply's own reports (Sales →
Sales documents, filtered to the Warehouse register) list what needs keying.

## 5. Build steps (added 2026-12-30)

### What Erply actually has (measured 2026-12-30, read-only)

All sales documents, last 365 days: **13**.

- 10 `INVWAYBILL` from register "ly-usa.com" (2026-08-21 → 2026-10-16)
- 3 `ORDER` from register "Warehouse" (2026-08-11 → 08-12): orders, not sales
- **0 `CASHINVOICE`** (register sales), **0 `CREDITINVOICE`** (returns)

So nothing would be keyed today. Build when the `register_sales` watch shows
sales (or the owner sets a go-live date for the register), and the bookkeeper
sheet is back. Question 7 matters less than it looked: ly-usa.com sends about
one invoice a month to Erply, and none since 2026-10-16.

### Three phases, one PR each

Each phase is useful alone and safe to stop after.

**Phase 1: pull and show (no QuickBooks writes).** Migration `0127` (next
free number at time of writing; check first): table `erply_sales_qb_queue`,
primary key the Erply document id, columns for type, number, date, register,
Erply client id, totals, payments (jsonb), lines (jsonb: SKU, qty, net price,
line total), status (`pending` / `held` / `keyed` / `skipped` / `error`),
hold reason, QuickBooks TxnID, keyed_at. Grants looped over `pg_roles`, RLS
on, no policies; listed in `lib/backup.ts` (back it up: it is the only record
of what was keyed). A daily pull in `/api/sync` (and a "Pull now" button) reads
`getSalesDocuments` with `confirmed=1`, `getRowsForAllInvoices=1`, for
warehouse 1 / register "Warehouse" only, since the cut-over date (question 8),
and inserts new ids with `ignoreDuplicates` (every row carries every key).
`/admin/erply-sales` lists them with what each *would* become. This alone
replaces Erply's report as the list of what to key by hand.

**Phase 2: key into QuickBooks.** New qbXML builders and parsers in
`lib/qbxml.ts`, next to `buildSalesOrderAddRq`, per question 1:
`SalesReceiptAdd` (paid sale), `InvoiceAdd` (on account), `CreditMemoAdd`
(return, question 5). The Web Connector (`app/api/qbwc/route.ts`,
`handleSendRequestXML`) takes queued rows **after** `qb_sync_queue` is empty,
one per round trip, with a new `pending_request_kind`. Reuse, don't copy:

- items: `buildItemQueryRq` / `buildItemAddRq` (SKU = QuickBooks item name;
  the income account from question 10, `QB_INCOME_ACCOUNT_NAME` by default)
- customers: walk-in (Erply client 3) → the one customer from question 2;
  named customers matched the way `qb_customer_links` matches website
  orders; no confident match → `held` with the reason, never a guess
- payments: a fixed map from Erply payment type to QuickBooks payment method
  and deposit account (question 4), in one small pure module with tests;
  an unmapped type holds the sale
- tax: question 6; if all sales are exempt, send no tax fields, as
  `buildSalesOrderAddRq` does today (QuickBooks applies the customer's own
  tax code), and make the walk-in customer non-taxable in QuickBooks

Exactly-once: the TxnID is stored with the row in the same update that marks
it `keyed`, and a row is only sent while `pending`. Before sending, a
`SalesReceiptQuery` by RefNumber (the Erply number) catches a sale keyed by
hand or by an earlier session that died before saving the TxnID; a match is
marked `keyed` with that TxnID instead of keying again. A QuickBooks error
stops that one sale (`error`, message shown, Retry button), never the queue.

Ships switched off (a constant in code, like `INVOICES_ENABLED` in
`lib/customer-invoices.ts`, so no Vercel setting is needed), so it can be
merged before the start date and turned on with a one-line PR.

**Phase 3: day-to-day.** A dashboard Background jobs line ("N register sales
keyed yesterday, M held"), held/error sales on the Waiting page, and an audit
row per keyed sale. If question 9 is "approve first", an Approve-day button on
`/admin/erply-sales` moves that day's rows from `held` to `pending`.

### What each answer changes

| Question | Changes |
|---|---|
| 1. Receipt / invoice / daily summary | Which builder; a daily summary would instead group a day's rows into one receipt per payment type |
| 2–3. Customers | Walk-in customer name; whether named customers are matched at all |
| 4. Payment types | The payment map; deposit account per type |
| 5. Returns | `CreditMemoAdd` or `ReceiptRefund` for `CREDITINVOICE` |
| 6. Tax | The tax code on each line |
| 7. ly-usa.com | Whether register "ly-usa.com" is pulled too |
| 8. Start date | The pull's earliest date; the hand-keying stop |
| 9. Review | Straight through vs. the Approve-day button |
| 10. Income account | The account for items QuickBooks doesn't have yet |

### Tests

Offline, like the website-order flow: qbXML builders and parsers against
fixed XML; the payment map; the pull's duplicate guard; the Web Connector
branch (keyed once, held on no match, error stops one sale, the query-first
guard). Live: one real register sale end to end on the start date, read back
in QuickBooks before anyone stops keying by hand.
