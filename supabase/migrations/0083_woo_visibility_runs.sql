-- History of the WordPress show/hide job (/api/cron/woo-visibility,
-- lib/woo-visibility.ts): each hourly run makes ly-usa.com's published/draft
-- status follow lyusa.app and records what it did (or would do, in dry mode),
-- shown on /admin/sync. Vercel Hobby keeps runtime logs for an hour only, so
-- this table is the record (same reason as sync_runs, 0061).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select count(*) from woo_visibility_runs;  (expect 0)
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists woo_visibility_runs (
  id           bigint generated always as identity primary key,
  mode         text not null check (mode in ('dry', 'apply')),
  status       text not null check (status in ('ok', 'refused', 'partial', 'error')),
  started_at   timestamptz not null,
  finished_at  timestamptz not null default now(),
  woo_products integer not null default 0,
  to_draft     integer not null default 0,
  to_publish   integer not null default 0,
  drafted      integer not null default 0,
  published    integer not null default 0,
  failed       integer not null default 0,
  -- The planned changes (sku, from, to, reason), bounded, and any failures.
  details      jsonb,
  message      text
);

create index if not exists idx_woo_visibility_runs_started on woo_visibility_runs(started_at desc);

alter table woo_visibility_runs enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table woo_visibility_runs to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
