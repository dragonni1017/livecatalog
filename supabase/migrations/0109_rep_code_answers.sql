-- 0109: reps say which QuickBooks Rep code is theirs (lib/rep-code-questions.ts).
--
-- A rep's home page (/rep) asks "QuickBooks rep TL is <name>: is that you?"
-- for unmatched codes whose QuickBooks name (or letters) fit the rep's login.
-- The rep answers yes or no; a yes waits on /admin/customer-reps until the
-- office approves it (which maps the code, qb_rep_map) or declines it. A rep's
-- answer never maps anything by itself.
--
-- One row per code per rep. Typed by people, so it's in the nightly backup.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from rep_code_answers;                         -- expect 0
--   select grantee from information_schema.role_table_grants
--    where table_name = 'rep_code_answers' group by grantee;       -- same roles as products
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists rep_code_answers (
  code         text not null,             -- QuickBooks Rep code, upper-cased (qb_rep_map.initials)
  rep_email    text not null,             -- the rep login that answered, lower-cased
  answer       text not null check (answer in ('yes', 'no')),
  qb_name      text,                      -- the QuickBooks name shown when they answered
  answered_at  timestamptz not null default now(),
  decision     text check (decision in ('approved', 'declined')),  -- the office, for a yes
  decided_by   text,
  decided_at   timestamptz,
  primary key (code, rep_email)
);

create index if not exists rep_code_answers_waiting on rep_code_answers (answered_at) where answer = 'yes' and decision is null;

alter table rep_code_answers enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table rep_code_answers to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
