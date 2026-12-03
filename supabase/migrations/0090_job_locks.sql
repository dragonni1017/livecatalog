-- One-at-a-time locks for background jobs (lib/job-lock.ts). First user: the
-- Erply stock sync, which can now be started by Erply's webhook (a register
-- sale) as well as the nightly /api/sync. syncStockFromErply applies changes
-- since its last run, so two runs at once would apply the same change twice
-- (the double-counting fixed 2026-10-21, PR #155). The lock serialises them;
-- a request that arrives while one runs, or too soon after the last, is
-- marked pending and picked up later instead of being dropped.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select request_job_run('selftest', 1, 0), finish_job_run('selftest');
-- (expect run, then nothing), and: delete from job_locks where name = 'selftest';
-- Server-only (secret-key client), so RLS on, no policies.

create table if not exists job_locks (
  name             text primary key,
  locked_until     timestamptz,          -- null or past = free
  pending          boolean not null default false,
  last_started_at  timestamptz
);

alter table job_locks enable row level security;

-- 'run': the caller holds the lock (for p_lock_seconds) and should run now.
-- 'queued': someone holds it, or the last run started under p_min_gap_seconds
-- ago; pending is set so a later caller runs it.
create or replace function request_job_run(p_name text, p_lock_seconds integer, p_min_gap_seconds integer)
returns text
language plpgsql
set search_path = public, pg_temp
as $$
declare
  row job_locks%rowtype;
begin
  insert into job_locks (name) values (p_name) on conflict (name) do nothing;
  select * into row from job_locks where name = p_name for update;
  if (row.locked_until is null or row.locked_until < now())
     and (row.last_started_at is null or row.last_started_at <= now() - make_interval(secs => p_min_gap_seconds)) then
    update job_locks
       set locked_until = now() + make_interval(secs => p_lock_seconds), pending = false, last_started_at = now()
     where name = p_name;
    return 'run';
  end if;
  update job_locks set pending = true where name = p_name;
  return 'queued';
end $$;

create or replace function finish_job_run(p_name text)
returns void
language sql
set search_path = public, pg_temp
as $$
  update job_locks set locked_until = null where name = p_name;
$$;

-- Both functions are SECURITY INVOKER (the default): they run with the
-- caller's rights, and job_locks has RLS on with no policies, so a call with
-- the public anon key can't read or change a row (it errors). Only the
-- server's secret key, which bypasses RLS, gets through.

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table job_locks to %I', role_name);
      execute format('grant execute on function request_job_run(text, integer, integer) to %I', role_name);
      execute format('grant execute on function finish_job_run(text) to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
