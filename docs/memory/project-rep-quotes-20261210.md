---
name: project-rep-quotes-20261210
description: 2026-12-10 rep quote links (0117): saved order -> /quote/<token> snapshot; customer approves/asks changes, rep emailed, rep still places the order; formatPrice from lib/cart-context is client-only and 500s a server component
type: project
---

A rep's saved order can be shared as `/quote/<token>` (Share quote with
customer on /saved-orders). The share route prices it like the rep's
checkout (saved tier_code, hand prices) and stores `quote_snapshot`; the
link shows that snapshot, not live prices. The customer answers Approve /
Ask for changes (`/api/quotes/[token]/respond`, public, token-keyed,
rate-limited), the rep gets a `quote_response` email, and the rep places
the order from the saved order as before. **No order is created from the
link**, so custom prices, manager approval (0112) and QuickBooks stay on
the existing rep checkout path.

- Sharing again keeps the same token, re-prices, clears the old answer.
  "Turn off link" nulls the token. A placed saved order can't be shared or
  answered (409).
- Share state is read in its own query (`loadShareStates`), so
  /saved-orders works before 0117.

**Gotcha:** `formatPrice` in `lib/cart-context.tsx` is a client module
export; calling it in a server component 500s ("Attempted to call
formatPrice() from the server"). Server code uses `formatPriceCents` from
`lib/order-rules.ts`. Caught only by rendering the page, not by tsc/tests.

**Why:** roadmap brainstorm item, built 2026-12-10.
**How to apply:** check a new server-rendered page in a real dev render,
not just typecheck.
