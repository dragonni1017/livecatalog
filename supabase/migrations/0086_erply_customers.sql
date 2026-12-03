-- Erply's customer list, copied here for /admin/customer-tiers (lib/customer-tiers.ts).
-- Reading all ~3,500 customers from Erply takes ~40s, too slow for a page load,
-- so "Refresh from Erply" on that page re-reads them into this table. A tier
-- change writes Erply's customer group first, reads it back, then updates the
-- row here. Erply stays the source of truth; this is a copy.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select count(*) from erply_customers;  (expect 0 until
-- the first Refresh from Erply on /admin/customer-tiers)
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists erply_customers (
  customer_id  bigint primary key,           -- Erply customerID
  -- Erply's email field as stored, sometimes several addresses joined by ";".
  email        text,
  name         text,                         -- person (first + last), or Erply's fullName
  company      text,
  group_id     integer,
  group_name   text,                         -- Wholesale / Retail / ... / Default group
  pulled_at    timestamptz not null default now()
);

create index if not exists idx_erply_customers_group on erply_customers(group_id);

alter table erply_customers enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table erply_customers to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
