-- Customer order guides: one saved "usual items" list per customer email
-- (lib/order-guide.ts). The customer edits it on /account/order-guide and adds
-- it to the cart in one click; an admin (/admin/customers) or the customer's
-- own sales rep (customers.assigned_rep_email, /rep/order-guides) can set it up
-- for them. qty is in PIECES like order_items; unit/unit_size only record how
-- it's counted ("2 cases" = unit 'case', unit_size 120, qty 240).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from order_guides;        -- expect 0
--   select count(*) from order_guide_items;   -- expect 0
-- Server-only tables (secret-key client), so RLS on, no policies.
--
-- No embeds: the code loads guides with two plain queries (like
-- lib/returns-db.ts), so the FK to products adds no ambiguous relationship
-- path to existing products(...) embeds (CLAUDE.md PGRST201).

create table if not exists order_guides (
  id          uuid primary key default gen_random_uuid(),
  email       text not null unique,              -- lowercased customer email
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  text                               -- 'customer' or the admin/rep email
);

create table if not exists order_guide_items (
  id          uuid primary key default gen_random_uuid(),
  guide_id    uuid not null references order_guides(id) on delete cascade,
  product_id  text not null references products(id) on delete cascade,
  qty         integer not null check (qty > 0),  -- pieces
  unit        text not null default 'pc' check (unit in ('pc', 'pack', 'case')),
  unit_size   integer check (unit_size is null or unit_size > 0),
  position    integer not null default 0,
  note        text,
  unique (guide_id, product_id)
);

create index if not exists idx_order_guide_items_guide on order_guide_items(guide_id, position);

alter table order_guides      enable row level security;
alter table order_guide_items enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table order_guides to %I', role_name);
      execute format('grant all privileges on table order_guide_items to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
