---
name: reference-backups-20261207
description: 2026-12-07 nightly backups: 35 tables to the private `backups` bucket at 11:00 UTC (0098), 30 days + monthly for a year, restore ONE table with scripts/restore-from-backup.mjs (dry run first, never deletes)
type: reference
---

Nightly backup of the business data (lib/backup.ts), so one bad script or
edit can be undone. Migration **0098** only creates the private storage
bucket `backups`; there is no table. Each night writes
`<YYYY-MM-DD>/<table>.json.gz` (rows + the primary key) and
`<YYYY-MM-DD>/manifest.json` (row counts, sizes, skipped tables).

- **When:** Vercel cron `/api/cron/backup` daily 11:00 UTC (CRON_SECRET, fails
  closed), or "Run backup now" on /admin/backups. One run at a time
  (job lock 'backup'); each run is a job_runs row, shown on the dashboard's
  Background jobs panel ("Nightly backup", warns after 26 h without one,
  and since 2026-12-08 when it saved fewer tables than BACKUP_TABLES lists,
  naming the ones the database doesn't have yet). "Nightly clean-up" and
  the QuickBooks pulls have their own rows there too.
- **What:** 35 tables in BACKUP_TABLES (orders, customers, returns, products,
  categories, prices, settings, review queues, link tables, warehouse) plus
  audit_log for the last 30 days. Left out on purpose: logs, analytics,
  QuickBooks/Erply mirrors (re-pullable), rate limits. A table missing live is
  skipped and listed in the manifest. First dry run (2026-12-07): 64,023 rows,
  3.2 MB gzipped, ~18 s; audit_log is 80% of it.
- **Kept:** newest 30 days + the 1st of each month for 12 months; the same
  run prunes the rest (backupsToPrune).
- **Restore (deliberately not a button):** `node scripts/restore-from-backup.mjs
  --date=YYYY-MM-DD --table=<t>` is a dry run that writes the plan to a CSV in
  data/; `--only=key1,key2` narrows it; `--apply` audit-logs each row, then
  upserts by the recorded primary key. It puts back deleted rows and sets
  changed rows back (only the backed-up columns); rows created since are LEFT
  ALONE, it never deletes.

**Gotchas:**
- Listing a storage bucket that doesn't exist returns an empty list, not an error. Check with `storage.getBucket()`.
- `back_in_stock_requests.id` is `generated always as identity`, so restoring a deleted row there needs `overriding system value`. That's not supported by the script; do it in the SQL editor.
- A column dropped since the backup makes the upsert fail. Remove it from the file first.
- New tables aren't backed up until they're added to BACKUP_TABLES.
