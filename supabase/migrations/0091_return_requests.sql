-- Return requests (RMA). A customer asks to return lines from a converted
-- order from the order page (/order/<ref>, same access as viewing it:
-- lib/order-access.ts); admin approves or declines on /admin/returns.
-- Recording only: nothing goes to QuickBooks. Whoever handles credits issues
-- the credit memo there by hand and ticks "credit issued" (credit_issued_*).
-- Rules (30-day window, quantities, photos) live in lib/returns.ts.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from return_requests;        -- expect 0
--   select count(*) from return_request_items;   -- expect 0
--   select id, public from storage.buckets where id = 'return-photos';  -- expect 1 row, public = false
--   select next_rma_number();                    -- expect RMA-0001 (burns one number; harmless)
-- Server-only tables (secret-key client), so RLS on, no policies.

create sequence if not exists return_rma_seq;

-- RMA-0001 .. RMA-9999, then RMA-10000: grows a digit instead of truncating
-- (lpad(..., 4) would cut 10000 to '1000' and collide; see CLAUDE.md on
-- products_id_seq).
create or replace function next_rma_number() returns text
language sql volatile as $$
  select 'RMA-' || case when n < 10000 then lpad(n::text, 4, '0') else n::text end
  from (select nextval('return_rma_seq') as n) s
$$;

create table if not exists return_requests (
  id                uuid primary key default gen_random_uuid(),
  rma_number        text unique not null default next_rma_number(),
  order_id          uuid not null references order_requests(id) on delete cascade,
  status            text not null default 'requested'
                      check (status in ('requested', 'approved', 'declined')),
  reason            text not null
                      check (reason in ('damaged', 'defective', 'wrong_item', 'short', 'not_as_described', 'other')),
  details           text,
  -- Objects in the private 'return-photos' bucket, '<order id>/<uuid>.<ext>'.
  photo_paths       text[] not null default '{}',
  -- Signed-in email, or 'order link' when sent from the emailed link.
  requested_by      text,
  created_at        timestamptz not null default now(),
  decided_at        timestamptz,
  decided_by        text,
  decision_note     text,
  credit_issued_at  timestamptz,
  credit_issued_by  text
);

-- No order_id here on purpose: a second path between order_requests and
-- order_items could make existing order_items(...) embeds ambiguous (PGRST201).
create table if not exists return_request_items (
  id                uuid primary key default gen_random_uuid(),
  return_id         uuid not null references return_requests(id) on delete cascade,
  order_item_id     uuid references order_items(id) on delete set null,
  -- Snapshot of the order line, like order_items keeps of the product.
  sku               text not null,
  name              text not null,
  unit_price_cents  integer not null,
  qty               integer not null check (qty > 0)
);

create index if not exists idx_return_requests_order   on return_requests(order_id);
create index if not exists idx_return_requests_status  on return_requests(status, created_at desc);
create index if not exists idx_return_request_items_rq on return_request_items(return_id);

alter table return_requests      enable row level security;
alter table return_request_items enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table return_requests to %I', role_name);
      execute format('grant all privileges on table return_request_items to %I', role_name);
      execute format('grant usage, select on sequence return_rma_seq to %I', role_name);
      execute format('grant execute on function next_rma_number() to %I', role_name);
    end if;
  end loop;
end $$;

-- Private bucket: files open only through short-lived signed URLs minted by
-- /admin/api/returns/[id]/photo (admin) after an upload the order page signed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'return-photos',
  'return-photos',
  false,
  10485760, -- 10 MB
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

notify pgrst, 'reload schema';
