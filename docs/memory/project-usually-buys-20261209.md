---
name: project-usually-buys-20261209
description: 2026-12-09 "Usually buys" (0111 qb_invoice_lines): lines ride on the weekly invoice pull; any refusal/failed line write restarts the pull headers-only so gone-quiet never depends on lines; qty is QuickBooks units, cart starts at 1 default unit
type: project
---

The weekly invoice pull (0105, [[feedback-qbxml-list-fields-20261208]]) now
also asks for line items: `IncludeLineItems` plus `IncludeRetElement`
`InvoiceLineRet` / `InvoiceLineGroupRet` only, 50 invoices a page instead of
100. Lines go to `qb_invoice_lines` (customer + date copied in, `sku` = last
":" segment of the item FullName like `qb_item_directory.sku`).

- **Lines never cost the headers.** `qb_invoice_pull_state.with_lines`: any
  QuickBooks error on a page that asked for lines, or a failed line write,
  calls `restartWithoutLines` (status back to requested, iterator dropped,
  `lines_error` + audit row `qb_invoice_pull_lines_dropped`), and the pull
  runs again headers-only. Each new pull (manual or weekly) sets
  `with_lines` true again. A headers-only finish doesn't drop lines.
- **Before 0111 is applied** the code falls back to headers-only by itself
  (state select retried without the columns; request retried without
  `with_lines` on PGRST204/42703), so merge order vs migration doesn't
  matter for the existing pull.
- **Quantities are QuickBooks units** (QB prices per case for many items,
  [[pricing-rules-case-price]] in the user's memory), so "Last qty" is a hint
  only; "Start an order with N items" adds one of each product's default
  unit (pack if it has one) at price 0 for the cart to reprice, like Resume.
- Product match: `products.sku` keeps its case and has no upper column, so
  `lib/usually-buys.ts` uses escaped exact `ilike` in `.or()` chunks of 50 and
  re-checks equality; SKUs with `,()"` are skipped.
- Visible only to the customer's rep (rep customer page's own check), so
  empty until Rep codes are matched.

**Why:** roadmap "Usually buys", built 2026-12-09.
**How to apply:** if invoice lines stop arriving, look at `lines_error` on
/admin/quickbooks/customers before touching the header pull.
