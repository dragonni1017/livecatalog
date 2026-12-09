---
name: project-manager-approval-20261209
description: 2026-12-09 manager approval (0112): only rep hand prices hold an order; admins approve; held = no Converted (QB queue) and no "entered in QB"; hold flag written AFTER submit_order (best-effort, logged); every 0112 read is its own query
type: project
---

Decisions (user, 2026-12-09): **only orders with a rep custom price** are held
(not a dollar threshold, not every rep order); **any admin approves** (no
manager role); **held = out of QuickBooks**: `PATCH /admin/api/orders`
answers 409 `HELD_MESSAGE` for `status: 'converted'` (the only thing that
inserts `qb_sync_queue`) and for `enteredInQb: true`. Other statuses,
dismissing and un-ticking still work. Approval is one-way
(`/admin/api/orders/manager-approve`, audited `order_custom_prices_approved`).

- **Where the flag comes from:** `/api/orders` records each overridden line
  (price before the override = "usual", per piece, before tier discount)
  and calls `markNeedsApproval` right after `submit_order()`. The RPC's
  signature was left alone (same pattern as units/backorders/tax), so the
  write is best-effort: tried twice, then `console.error` with the reference.
  A failed write means that order is NOT held.
- **Never break existing queries:** the PATCH's own `current` select (which
  carries the stock-decrement guard) and the orders list select do NOT name
  the 0112 columns; `loadHold` / `waitingIds` are separate queries that read
  "not held" on any error. Before 0112 everything behaves as before.
- Only `role: 'rep'` sessions can send hand prices at all (re-checked
  server-side), so customer orders are never held.

**Why:** roadmap "Manager approval step", scoped down to the one risky case.
**How to apply:** if someone wants more orders held (amount threshold, all
rep orders) extend `customPriceLines` / the hold reason, not the PATCH guard.
If held orders slip through, check the server log for "could not mark ... for
manager approval".
