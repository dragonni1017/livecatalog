-- Rate limits shared by every server instance (lib/rate-limit.ts). Until now
-- each instance counted in its own memory, so with several Fluid Compute
-- instances a client could get N x the limit. hit_rate_limit() counts in one
-- row per (limiter, hashed client) and answers "allowed?" atomically.
--
-- Fixed window: the first hit opens a window of p_window_seconds; hits inside
-- it count up; the first hit after it ends starts a new window at 1.
-- INSERT ... ON CONFLICT DO UPDATE locks the row, so concurrent calls for the
-- same key are serialized and never lose a count.
--
-- Keys are '<limiter>:<hmac of client IP>' (no raw IPs stored). Rows older
-- than a day are pruned from inside the function about 1 call in 100 (the
-- longest window in use is 1 hour), so the table stays small without a cron.
--
-- If this isn't applied, or the call fails, lib/rate-limit.ts falls back to
-- the old per-instance memory limiter (fails open to it, never blocks).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select hit_rate_limit('readback:test', 1, 60);   -- expect true
--   select hit_rate_limit('readback:test', 1, 60);   -- expect false
--   delete from rate_limit_hits where key = 'readback:test';
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists rate_limit_hits (
  key           text primary key,
  window_start  timestamptz not null,
  count         integer not null
);

create index if not exists idx_rate_limit_hits_window on rate_limit_hits(window_start);

alter table rate_limit_hits enable row level security;

create or replace function hit_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
returns boolean
language sql
volatile
as $$
  -- Occasional prune: the scalar subquery runs once per statement, so about
  -- 1 call in 100 clears every row whose window ended over a day ago.
  delete from rate_limit_hits
  where window_start < now() - interval '1 day'
    and (select random()) < 0.01;

  insert into rate_limit_hits as r (key, window_start, count)
  values (p_key, now(), 1)
  on conflict (key) do update set
    window_start = case when r.window_start <= now() - make_interval(secs => p_window_seconds) then now() else r.window_start end,
    count        = case when r.window_start <= now() - make_interval(secs => p_window_seconds) then 1 else r.count + 1 end
  returning count <= p_limit;
$$;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table rate_limit_hits to %I', role_name);
      execute format('grant execute on function hit_rate_limit(text, integer, integer) to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
