---
name: project-woo-visibility-hourly-20261203
description: 2026-12-03 GitHub's hourly schedule fired 1 of ~43 times; the WordPress show/hide job now rides the QuickBooks Web Connector (#327); refused runs need Apply anyway on /admin/sync
type: project
---

**GitHub Actions schedules are not a clock.** `.github/workflows/woo-visibility.yml`
(`23 * * * *`) fired once in the ~43 hours after it was added (2026-12-01..03);
only the daily Vercel cron (09:30 UTC) ran reliably. Don't use a GitHub schedule
for anything that has to run hourly here.

**The Web Connector is the reliable hourly.** `qb_sessions` shows 4 sessions an
hour around the clock (RunEveryNMinutes 15, office PC always on). Since #327,
`authenticate` in `app/api/qbwc/route.ts` runs `maybeRunWooVisibility` via
`after()` when the last `woo_visibility_runs` row is 55+ min old
(`lib/woo-visibility-run.ts`; off with `WOO_VISIBILITY_QBWC=off`). If the Web
Connector stops, the job drops back to the daily cron.

**A refused run is refused again every hour until someone acts.** The caps
(draft 150 / publish 100) are deliberate. A bulk show on /admin/cleanup (200
products, 2026-12-02 21:48 UTC) made every run refuse. `/admin/sync` now has
Apply anyway on the newest refused run: caps raised to the shown counts for that
run only, a bigger fresh plan still refused, audit `performed_by` "<email> (apply
anyway)". Expect this after any big show/hide batch.
