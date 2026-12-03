-- Run history for background jobs that had none (lib/job-runs.ts). First user:
-- the daily customer sync (/api/sync/customers), which until now left no trace
-- unless it wrote something, so "turned off", "refused" and "never ran" all
-- looked the same. Read by the dashboard's job health panel (lib/job-health.ts).
-- The nightly Erply sync (sync_runs, 0061) and the WordPress show/hide job
-- (woo_visibility_runs, 0083) keep their own tables.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select count(*) from job_runs;  (expect 0)
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists job_runs (
  id           bigint generated always as identity primary key,
  job          text not null,              -- e.g. 'customer_sync'
  -- ok: ran and did its work. off: switched off by a setting. refused: a
  -- safety limit stopped it, nothing written. error: failed.
  status       text not null check (status in ('ok', 'off', 'refused', 'error')),
  started_at   timestamptz not null,
  finished_at  timestamptz not null default now(),
  message      text,
  details      jsonb
);

create index if not exists idx_job_runs_job_started on job_runs(job, started_at desc);

alter table job_runs enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table job_runs to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
