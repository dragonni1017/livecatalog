-- 0107: follow-up calls to QuickBooks customers (lib/followups.ts).
--
-- "Log a call" on /admin/gone-quiet and on a rep's customer page records
-- who called which customer, when, and how it went, so the gone-quiet list
-- works as a call list: last contact per customer, and a filter to leave out
-- anyone called recently. People type these, so it's in the nightly backup.
-- Small: one row per call.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from customer_followups;   -- expect 0
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists customer_followups (
  id                   uuid primary key default gen_random_uuid(),
  qb_customer_list_id  text not null,      -- qb_customer_directory.qb_customer_list_id (no FK: the pull may re-create rows)
  outcome              text not null check (outcome in ('reached', 'will_order', 'left_message', 'no_answer', 'not_interested', 'other')),
  note                 text check (note is null or char_length(note) <= 1000),
  logged_by            text not null,      -- email of the admin or rep
  logged_at            timestamptz not null default now()
);
create index if not exists idx_customer_followups_customer on customer_followups(qb_customer_list_id, logged_at desc);

alter table customer_followups enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table customer_followups to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
