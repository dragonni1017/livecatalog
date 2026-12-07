-- Nightly backups (lib/backup.ts, /admin/backups, /api/cron/backup at 11:00 UTC).
-- One gzipped JSON per table per night in this PRIVATE bucket:
-- <YYYY-MM-DD>/<table>.json.gz + <YYYY-MM-DD>/manifest.json. Kept: the newest
-- 30 days plus the 1st of each month for 12 months (pruned by the same run).
-- Files open only through 5-minute signed links from /admin/api/backups.
-- Runs are recorded in job_runs (job 'backup') for the dashboard.
--
-- No table: the manifest lives next to the files. Until this is applied the
-- backup run records a job_runs error "run migration 0098" and nothing else.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select id, public, file_size_limit from storage.buckets where id = 'backups';
--   (expect one row, public = false)
-- Then click "Run backup now" on /admin/backups to make the first one.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'backups',
  'backups',
  false,
  104857600, -- 100 MB per file (products is the largest, a few MB gzipped)
  array['application/gzip', 'application/json']
)
on conflict (id) do nothing;
