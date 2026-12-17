# Erply warehouse sales → QuickBooks: plan and questions

Status: **plan, nothing built** (2026-12-03). Needs answers from whoever keeps
the books (section 1) before any code.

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
