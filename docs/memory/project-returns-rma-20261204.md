---
name: project-returns-rma-20261204
description: 2026-12-04: return requests (RMA) — converted orders, 30 days, optional photos, approve/decline emails, no QuickBooks; migration 0091 must be applied before it shows
type: project
---

Return requests shipped (PR "Returns", migration 0091). Decisions the user made
2026-12-04, all the recommended options:
- **Eligible:** only `converted` orders, for 30 days from `status_changed_at`
  (`lib/returns.ts` RETURN_WINDOW_DAYS). Older orders say "Returns are closed".
- **Photos:** optional, up to 4, private bucket `return-photos`, folder = the
  order's id (so the emailed order link works without signing in). Admin opens
  them through 5-minute signed URLs.
- **QuickBooks:** nothing automatic. Approve only records + emails; whoever does
  credits issues the credit memo by hand and ticks "Credit issued in QuickBooks".
  Keying credit memos via the Web Connector was explicitly not chosen.
- **Emails:** new requests go to SALES_ALERT_TO, CC the order's rep (like new
  orders); the customer is emailed on approve/decline (untickable per request).

**Why:** no returns process existed; the owner wanted it tracked without touching
the QuickBooks keying path.
**How to apply:** until 0091 is applied the order page hides the section and
/admin/returns shows a "run the migration" hint (no errors). Units in open or
approved requests can't be requested again; declined ones free them up. Stock is
never changed by a return. If credit memos via QuickBooks are wanted later, that
is a new, high-risk piece of work (see app/admin/CLAUDE.md).
