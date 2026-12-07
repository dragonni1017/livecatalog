-- Saved orders: a cart someone started and wants to finish later (lib/saved-orders.ts).
-- A rep can park customer A's half-built order, work on customer B's, and
-- resume A's on any device. Customers, reps and admins can save; each sees
-- only their own (/saved-orders), admins see all (/admin/saved-orders). Kept
-- until deleted. A saved order never becomes an order by itself: it only
-- refills the cart, and the normal submit (/api/orders) places the order;
-- afterwards submitted_at/submitted_reference record that it was used.
--
-- qty is in PIECES like order_items; unit/unit_size only record how it's
-- counted. custom_price_cents is a rep/admin price override (never accepted
-- from a customer session).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from saved_orders;        -- expect 0
--   select count(*) from saved_order_items;   -- expect 0
-- Server-only tables (secret-key client), so RLS on, no policies.
--
-- No embeds: the code loads saved orders with two plain queries (like
-- lib/order-guide-db.ts), so the FK to products adds no ambiguous relationship
-- path to existing products(...) embeds (CLAUDE.md PGRST201).

create table if not exists saved_orders (
  id                  uuid primary key default gen_random_uuid(),
  owner_user_id       text not null,                 -- auth user id of whoever saved it
  owner_email         text not null,                 -- lowercased
  owner_role          text not null check (owner_role in ('customer', 'rep', 'admin')),
  label               text not null,
  customer_email      text,                          -- who the order is for (lowercased)
  contact             jsonb not null default '{}'::jsonb,  -- checkout form (CheckoutContact)
  notes               text,
  po_number           text,
  required_ship_date  text,                          -- YYYY-MM-DD as typed in the cart
  tier_code           text,                          -- rep's chosen price tier
  promo_code          text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  submitted_at        timestamptz,
  submitted_reference text
);

create index if not exists idx_saved_orders_owner on saved_orders(owner_user_id, submitted_at, updated_at desc);
create index if not exists idx_saved_orders_updated on saved_orders(updated_at desc);

create table if not exists saved_order_items (
  id                  uuid primary key default gen_random_uuid(),
  saved_order_id      uuid not null references saved_orders(id) on delete cascade,
  product_id          text not null references products(id) on delete cascade,
  qty                 integer not null check (qty > 0),  -- pieces
  unit                text not null default 'pc' check (unit in ('pc', 'pack', 'case')),
  unit_size           integer check (unit_size is null or unit_size > 0),
  custom_price_cents  integer check (custom_price_cents is null or custom_price_cents > 0),
  position            integer not null default 0,
  unique (saved_order_id, product_id)
);

create index if not exists idx_saved_order_items_order on saved_order_items(saved_order_id, position);

alter table saved_orders      enable row level security;
alter table saved_order_items enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table saved_orders to %I', role_name);
      execute format('grant all privileges on table saved_order_items to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
