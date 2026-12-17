-- 0121: stock counts (docs/STOCK-COUNT-PLAN.md, phase 1).
--
-- Real counts replace Erply's fake stock (~1,800 products still on the 1000
-- left by the August test), a bin (or, until the bin sheet is uploaded, a
-- category) at a time, from a phone. Erply is the master for stock and only
-- takes deltas, so a count is applied as a correction:
--   change = counted_qty - snapshot_qty
-- where snapshot_qty is Erply's stock read when the line was opened. Anything
-- sold at the register between the snapshot and Apply is kept.
--
-- 1. stock_counts: one counting session (a bin or a category), who, when,
--    and its state: open -> submitted -> applied (or cancelled).
-- 2. stock_count_lines: one product counted in it. applied_at is set once the
--    change reached Erply: a line is applied at most once (an Erply delta
--    sent twice is silently doubled).
--
-- Admin-only, read and written by the server with the secret key: RLS on, no
-- policies. Grants per CLAUDE.md (looped over pg_roles: a missing role must
-- not abort the script, which the SQL editor runs as one transaction).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from stock_counts;        -- 0
--   select count(*) from stock_count_lines;   -- 0
--   select table_name, grantee from information_schema.role_table_grants
--    where table_name in ('stock_counts','stock_count_lines')
--    group by 1, 2 order by 1, 2;            -- same roles as products, for both

create table if not exists stock_counts (
  id            uuid primary key default gen_random_uuid(),
  -- What was counted: a bin, or (before bins are assigned) a category.
  bin_id        uuid references bins(id) on delete set null,
  category_id   text,
  label         text not null,                -- '01-01-1' or 'Tumblers', for lists
  status        text not null default 'open'
                check (status in ('open', 'submitted', 'applied', 'cancelled')),
  started_by    text not null,                -- admin email
  started_at    timestamptz not null default now(),
  submitted_at  timestamptz,
  applied_at    timestamptz,
  applied_by    text,
  note          text not null default ''
);
create index if not exists idx_stock_counts_status on stock_counts (status, started_at desc);
create index if not exists idx_stock_counts_bin on stock_counts (bin_id, started_at desc);

create table if not exists stock_count_lines (
  id                uuid primary key default gen_random_uuid(),
  count_id          uuid not null references stock_counts(id) on delete cascade,
  product_id        text not null references products(id) on delete cascade,
  sku               text not null,
  erply_product_id  integer,
  -- Erply's warehouse-1 stock when the line was opened, and when.
  snapshot_qty      integer,
  snapshot_at       timestamptz,
  counted_qty       integer check (counted_qty is null or counted_qty >= 0),
  counted_at        timestamptz,
  -- counted_qty - snapshot_qty, fixed at Apply; what was sent to Erply.
  change_qty        integer,
  applied_at        timestamptz,
  result            text,                     -- 'ok', or why it wasn't applied
  -- Found in this bin but assigned elsewhere (or nowhere).
  added_in_count    boolean not null default false,
  created_at        timestamptz not null default now(),
  unique (count_id, product_id)
);
create index if not exists idx_stock_count_lines_count on stock_count_lines (count_id);
create index if not exists idx_stock_count_lines_product on stock_count_lines (product_id, counted_at desc);

alter table stock_counts      enable row level security;
alter table stock_count_lines enable row level security;

do $$
declare
  role_name text;
  t text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      foreach t in array array['stock_counts', 'stock_count_lines']
      loop
        execute format('grant all privileges on table %I to %I', t, role_name);
      end loop;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
