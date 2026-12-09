---
name: project-order-webhooks-20261209
description: 2026-12-09 outbound order webhooks (0113): order.created from /api/orders, order.status_changed from the admin PATCH only; after() with a fallback; no automatic retries; private-IP check is on the URL text, hostnames not resolved; client-safe constants in lib/webhook-events.ts
type: project
---

Built on request with no receiving system named yet, so defaults were chosen
(listed in the PR, #420): two events, admin-managed endpoints, HMAC-SHA256
signing over `"<timestamp>.<raw body>"`, 8 s timeout, `redirect: 'manual'`,
deliveries logged 30 days (data-retention rule), manual Resend only.

- **Where events fire:** `order.created` at the end of `/api/orders` and
  `order.status_changed` in `PATCH /admin/api/orders` (only a real change).
  The QuickBooks Web Connector's own auto-revert of a failed order's status
  (`app/api/qbwc/route.ts`) does NOT fire an event.
- **Never delays the caller:** `emitOrderEventLater` uses `after()`; outside a
  request (unit tests) `after()` throws, so it falls back to fire-and-forget.
- **Client bundle:** the admin page imports constants/types from
  `lib/webhook-events.ts`; `lib/webhooks.ts` pulls in `crypto` and
  `next/server` and must stay server-only.
- **URL check limits:** blocks https-less, credentials, localhost/.local/
  .internal/bare names and private/loopback/link-local IP literals. A public
  hostname that *resolves* to a private IP is not caught (admin-only input;
  DNS isn't resolved).
- No automatic retry: a failed delivery waits for Resend. If a receiver needs
  guaranteed delivery, add a retry in the nightly job rather than in the
  request path.

**Why:** roadmap "Outbound webhook for order events".
**How to apply:** new events go in `ORDER_EVENTS` (lib/webhook-events.ts) plus
an `emitOrderEventLater` call at the source; keep the payload backward
compatible (receivers may already parse it).
