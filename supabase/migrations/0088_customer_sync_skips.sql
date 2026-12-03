-- ly-usa.com accounts the customer sync (lib/customer-sync.ts) never pushes to
-- Erply: pre-2026 test/junk accounts and a few real customers with no address
-- match in Erply. Until now the list was typed into the code, which put
-- customer emails in this public repo; the rows are loaded by a local script
-- (data/customer-sync/seed-sync-skips.mjs, gitignored), never committed.
-- An apply run refuses while this table is empty, so a missing seed can't turn
-- into new Erply customers.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select count(*) from customer_sync_skips;  (expect 0, then
-- 22 after the seed script)
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists customer_sync_skips (
  email     text primary key check (email = lower(email)),
  reason    text,
  added_at  timestamptz not null default now()
);

alter table customer_sync_skips enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table customer_sync_skips to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
