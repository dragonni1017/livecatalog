# Customer invoices and balance plan (2026-12-17)

Goal: a signed-in customer sees their **QuickBooks invoices**: what's open,
what's overdue, what they owe in total, a printable invoice and statement,
and their paid history, so the office gets fewer "send me my invoice / what
do I owe" calls. Builds on the weekly invoice pull (0105, 0111) and the
login-to-QuickBooks-customer matching already used by Buy again.

## What exists (checked 2026-12-17)

- **Weekly invoice pull** (`lib/qb-invoice-pull.ts`, Web Connector): about
  12 months of invoices into `qb_invoices`, with lines in `qb_invoice_lines`.
  But only four header fields are asked for (`INVOICE_PULL_FIELDS`: TxnID,
  CustomerRef, TxnDate, Subtotal): **no invoice number, no amount still
  owed, no paid flag, no due date, no terms, no PO number.**
- **Matching a login to a QuickBooks customer**: `qbCustomerForEmail`
  (`lib/buy-again.ts`): only an explicit `qb_customer_links` row, or a
  **confirmed** email that belongs to **exactly one** QuickBooks customer.
  187 emails are shared by several customers (reps, AP inboxes): those get
  nothing rather than someone else's history. Admins can link a login by
  hand (`/admin/quickbooks/customers`).
- Rule from 2026-12-08: a QuickBooks query asking for every field failed
  the whole customer pull, so only the fields we parse are requested
  (`IncludeRetElement`), and a deploy applies from the next Web Connector
  poll.

## Phases (each its own PR)

| # | What | Size |
|---|---|---|
| 1 | **Fuller invoice data** (done 2026-12-17, #481, migration 0122 applied). Migration 0122: `qb_invoices` gains `ref_number` (invoice #), `due_date`, `balance_cents` (still owed), `is_paid`, `terms`, `po_number`. The pull asks for RefNumber, DueDate, BalanceRemaining, IsPaid, TermsRef, PONumber; if QuickBooks refuses, it falls back to today's four fields (like the lines fallback), so the pull never stops. | M |
| 2 | **Open invoices, daily** (done 2026-12-17, migration 0123, `lib/qb-open-invoice-pull.ts`; the weekly cleanup keeps unpaid invoices; after a complete pull, unpaid ones not returned are marked paid). A second, small pull of **unpaid invoices of any age** (`PaidStatus NotPaidOnly`), daily, so balances are current within a day and old open invoices beyond the 12-month window still show. | M |
| 3 | **Customer page** (done 2026-12-17: `/account/invoices`, `/account/invoices/<txn>`, `/account/invoices/statement`, `lib/customer-invoices.ts`; browser suite section "Customer invoices"). `/account/invoices` (linked from My orders): total owed, overdue flagged, open invoices (number, date, due date, PO, amount, still owed), paid history (12 months), invoice detail with lines (printable), and a printable **statement**. Signed-in + confirmed email + `qbCustomerForEmail`; otherwise a "we couldn't match your account, contact us" message (no data). | M-L |
| 4 | **Reps** (done 2026-12-17: `components/rep/CustomerBalance.tsx` on `/rep/customers/<listId>`, which 404s for another rep's customer): a rep's customer page shows that customer's open balance and overdue invoices. | S |

## Privacy and safety

- Same matching rule as Buy again; nothing shown on an uncertain match.
- Server-only reads (RLS on, secret key), per-request check that the
  invoice belongs to the signed-in customer (no guessable invoice URLs).
- Amounts are QuickBooks' own; the page says "as of <last pull>".
- No online payment (out of scope): payment instructions are text.

## ⚠️ Switched off (2026-12-22)

The first daily open-invoice pull: **2,393 "unpaid" invoices, $4.4M across
1,310 customers, back to 2018; 2,202 with nothing applied; 2,267 overdue;
one customer at $700K.** QuickBooks evidently records payments without
applying them to invoices (sales receipts / deposits / COD), so its open
balances aren't what customers owe. `INVOICES_ENABLED = false`
(`lib/customer-invoices.ts`): no invoice pages for customers (a "call the
office" note), no rep balance, no links. The pulls keep running. Turn on
only once the office confirms (or cleans up) QuickBooks' open invoices.

## Decisions (owner, 2026-12-17)

1. **Show the amount owed**: total owed, overdue, and "still owed" per invoice.
2. **Daily** open-invoice pull (phase 2).
3. **Payment instructions**: "Call the office to pay" with the office phone,
   to start; mailing / wire details can be added later.
4. **Where**: an "Invoices" page in the account menu, linked from My orders.
5. **Reps**: yes, phase 4: a rep's customer page shows open balance and
   overdue invoices.
