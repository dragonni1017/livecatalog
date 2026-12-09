-- 0110: newsletter / new-arrivals email signups (footer form, /api/newsletter).
--
-- One row per email (lower-cased). Collected only: nothing emails these
-- addresses yet, and sending anything is a separate decision. The office sees
-- the list on /admin/newsletter (CSV export, remove on request).
--
-- Typed by people, so it's in the nightly backup (lib/backup.ts).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from newsletter_signups;                       -- expect 0
--   select grantee from information_schema.role_table_grants
--    where table_name = 'newsletter_signups' group by grantee;     -- same roles as products
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists newsletter_signups (
  email       text primary key check (email = lower(email) and char_length(email) between 3 and 254),
  source      text not null default 'footer' check (source in ('footer')),
  created_at  timestamptz not null default now()
);

create index if not exists newsletter_signups_created on newsletter_signups (created_at desc);

alter table newsletter_signups enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table newsletter_signups to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

comment on table newsletter_signups is
  'Newsletter / new-arrivals signups from the site footer. Collected only; nothing is sent yet. See migration 0110.';
