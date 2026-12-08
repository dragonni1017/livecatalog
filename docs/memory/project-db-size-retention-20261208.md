---
name: project-db-size-retention-20261208
description: 2026-12-08: Supabase FREE plan (500 MB db, 1 GB storage); db 55 MB; nightly clean-up windows (sessions 30d, analytics 6mo, audit 1yr except hide decisions); /admin/database via db_usage(); backup list guard
type: project
---

- **Size:** Supabase is on the **free plan**: 500 MB database, 1 GB storage.
  On 2026-12-08 the database was **55 MB** (audit_log 15.5 MB the largest)
  and storage 13 MB. Backups level off around 150 MB.
- **Where to see it:** `/admin/database` and the dashboard tile read
  `db_usage()` (0106: security definer, server roles only; anon and
  authenticated are refused). The dashboard alerts from 80%.
  `DB_SIZE_LIMIT_MB` overrides the 500 MB limit if the plan changes.
- **Nightly clean-up** (`lib/data-retention.ts`, #395) runs only after a
  successful backup. It keeps:
  - `qb_sessions` 30 days (one row per Web Connector poll, about 35k a year);
  - `analytics_events` 6 months;
  - `audit_log` 1 year, **except** the hide / keep-hidden decisions
    `/admin/show-review` reads back, which are kept forever.

  The user prefers recent data over all of it.
- **Backups:** `lib/backup.ts` has `BACKUP_TABLES` plus `NOT_BACKED_UP`
  (with reasons). `tests/backup.test.ts` fails when a migration creates a
  table that is in neither list. Eight user-typed tables had silently been
  missing until #389.
- **Cloudinary** is on Plus (16% of credits). Its 27 sign-up demo samples
  were deleted 2026-12-08, and every remaining original is referenced.

**Why:** the user asked to keep Supabase, Vercel and Cloudinary from filling
up.
**How to apply:** state a new table's expected size and cap it (windowed
pulls, retention). Add every new table to one of the two backup lists. For
HEAD counts, a null count is a failure, not 0 (CLAUDE.md); `rep-summary`
nearly repeated that mistake. See [[reference-backups-20261207]].
