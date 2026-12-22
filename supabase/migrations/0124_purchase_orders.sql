-- 0124: purchase orders (docs/PURCHASE-ORDERS-PLAN.md, phase 1).
--
-- Stock between ordering and arrival. In the app only: nothing goes to
-- QuickBooks or Erply; stock still enters Erply only through receiving.
--
-- 1. purchase_orders: one order to the supplier: draft -> sent ->
--    partly_received -> received (or cancelled). Only sent / partly received
--    orders count as "on order" in the reorder report.
-- 2. purchase_order_lines: one product on it, in pieces (cases x the case
--    size when ordered). received_pieces is the sum of its receipts.
-- 3. purchase_order_receipts: pieces of one applied shipment line credited to
--    one order line (an order can arrive over several containers). Unique per
--    (order line, shipment line) so matching a shipment twice adds nothing.
--
-- Admin-only, read and written by the server with the secret key: RLS on, no
-- policies. Grants per CLAUDE.md (looped over pg_roles: a missing role must
-- not abort the script, which the SQL editor runs as one transaction).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from purchase_orders;          -- 0
--   select count(*) from purchase_order_lines;     -- 0
--   select count(*) from purchase_order_receipts;  -- 0
--   select table_name, grantee from information_schema.role_table_grants
--    where table_name like 'purchase_order%'
--    group by 1, 2 order by 1, 2;                -- same roles as products, for all three

create table if not exists purchase_orders (
  id           uuid primary key default gen_random_uuid(),
  ref          text not null unique,               -- 'PO-2026-001'
  supplier     text not null default '',
  status       text not null default 'draft'
               check (status in ('draft', 'sent', 'partly_received', 'received', 'cancelled')),
  sent_at      timestamptz,
  expected_at  date,                               -- when it should be on the shelf
  notes        text not null default '',
  created_by   text not null,                      -- admin email
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  cancelled_at timestamptz
);
create index if not exists idx_purchase_orders_status on purchase_orders (status, created_at desc);

create table if not exists purchase_order_lines (
  id               uuid primary key default gen_random_uuid(),
  po_id            uuid not null references purchase_orders(id) on delete cascade,
  product_id       text not null references products(id) on delete restrict,
  sku              text not null,
  name             text not null,
  -- Snapshots when ordered: the case size and the last price paid.
  case_pieces      integer check (case_pieces is null or case_pieces > 0),
  unit_price_cents integer,
  cases            integer check (cases is null or cases >= 0),
  pieces           integer not null check (pieces >= 0),
  received_pieces  integer not null default 0 check (received_pieces >= 0),
  -- The rest won't come: no longer on order.
  closed_short_at  timestamptz,
  created_at       timestamptz not null default now(),
  unique (po_id, product_id)
);
create index if not exists idx_purchase_order_lines_po on purchase_order_lines (po_id);
create index if not exists idx_purchase_order_lines_sku on purchase_order_lines (upper(sku));

create table if not exists purchase_order_receipts (
  id               uuid primary key default gen_random_uuid(),
  po_line_id       uuid not null references purchase_order_lines(id) on delete cascade,
  -- No FK on shipment_id: FKs to both shipments and shipment_lines would make
  -- this table a second shipments<->shipment_lines path for PostgREST and
  -- break any `shipments(...)` embed with PGRST201 (CLAUDE.md). The line's
  -- FK already cascades when a shipment is deleted.
  shipment_id      uuid not null,
  shipment_line_id uuid not null references shipment_lines(id) on delete cascade,
  pieces           integer not null check (pieces > 0),
  received_at      timestamptz not null,           -- the shipment's applied_at
  created_at       timestamptz not null default now(),
  unique (po_line_id, shipment_line_id)
);
create index if not exists idx_purchase_order_receipts_shipment on purchase_order_receipts (shipment_id);

alter table purchase_orders         enable row level security;
alter table purchase_order_lines    enable row level security;
alter table purchase_order_receipts enable row level security;

do $$
declare
  role_name text;
  t text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      foreach t in array array['purchase_orders', 'purchase_order_lines', 'purchase_order_receipts']
      loop
        execute format('grant all privileges on table %I to %I', t, role_name);
      end loop;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
