-- Server error log (lib/error-log.ts, /admin/errors). Vercel Hobby keeps
-- runtime logs for an hour, so an overnight failure left no trace. Errors are
-- captured from instrumentation.ts (uncaught request errors via
-- onRequestError, and console.error calls, which is how most routes report
-- the errors they catch), scrubbed of emails/tokens/keys BEFORE they get here,
-- and grouped: one row per fingerprint (source + route + normalized message)
-- per hour, with a count, so a crash loop is one row, not ten thousand.
-- Only the production deployment writes here (local runs share this database).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from error_log;                                  -- expect 0
--   select log_error('readback', 'job', '/readback', null, 'migration read-back', null);
--   select fingerprint, count, source from error_log;                -- expect 1 row: readback, 1, job
--   delete from error_log where fingerprint = 'readback';
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists error_log (
  id           bigint generated always as identity primary key,
  fingerprint  text not null,
  hour_bucket  timestamptz not null,
  -- request: uncaught, from onRequestError. console: a console.error some
  -- route made after catching. job: a cron / sync job (logServerError).
  source       text not null check (source in ('request', 'console', 'job')),
  route        text,
  method       text,
  message      text not null,
  detail       text,                -- stack / digest / context, truncated to 4 KB
  count        integer not null default 1,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  text,
  unique (fingerprint, hour_bucket)
);

create index if not exists idx_error_log_last_seen on error_log(last_seen desc);
create index if not exists idx_error_log_unresolved on error_log(last_seen desc) where resolved_at is null;

alter table error_log enable row level security;

-- One call per error: a new hour starts a new row, the same hour adds to the
-- count. A repeat of a resolved error reopens it. About 1 call in 200 also
-- deletes rows older than 90 days, so the table can't grow without bound.
create or replace function log_error(
  p_fingerprint text,
  p_source text,
  p_route text,
  p_method text,
  p_message text,
  p_detail text,
  p_count integer default 1
) returns void
language plpgsql
-- security invoker (the default), on purpose: RLS (on, no policies) then stops
-- the public anon/authenticated roles from writing through this function,
-- while the server's secret key, which bypasses RLS, works.
security invoker
set search_path = public
as $$
begin
  insert into error_log (fingerprint, hour_bucket, source, route, method, message, detail, count)
  values (p_fingerprint, date_trunc('hour', now()), p_source, p_route, p_method, left(p_message, 2000), left(p_detail, 4096), greatest(p_count, 1))
  on conflict (fingerprint, hour_bucket) do update
    set count = error_log.count + greatest(excluded.count, 1),
        last_seen = now(),
        resolved_at = null,
        resolved_by = null;
  if random() < 0.005 then
    delete from error_log where last_seen < now() - interval '90 days';
  end if;
end;
$$;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction). Same role list
-- as the other server-only tables; RLS is what keeps the public roles out.
revoke all on function log_error(text, text, text, text, text, text, integer) from public;
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table error_log to %I', role_name);
      execute format('grant execute on function log_error(text, text, text, text, text, text, integer) to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
