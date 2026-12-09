-- 0115: sales summaries from QuickBooks invoice lines (lib/sales-stats.ts).
--
-- qb_invoice_lines (0111) holds ~12 months of real wholesale sales. These
-- small tables summarise it per catalog product (matched by SKU), rebuilt
-- by the nightly job (/api/cron/backup) when newer lines exist, or by
-- "Rebuild sales summaries" on /admin/quickbooks/customers:
--
-- 1. product_sales_stats: per product, stores that bought it in 90 days and
--    12 months, invoices it was on, last sold. Feeds Best Sellers (ranked by
--    stores, 90 days) and the slow-moving stock report.
-- 2. product_pairs: per product, the top 8 products on the same invoices
--    (3+ invoices together). Feeds "Customers also ordered".
-- 3. customer_item_cadence: per QuickBooks customer and product with 3+
--    purchases, the usual days between them and the last one. Feeds "Due to
--    reorder" for reps (not built yet).
--
-- Only the server reads these (secret-key client: the storefront pages run
-- on the server), so RLS on, no policies. Rebuilt from qb_invoice_lines, so
-- not in the nightly backup. Counts only: no customer names reach the
-- storefront. ~5 MB at today's volume.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from product_sales_stats;    -- 0
--   select count(*) from product_pairs;          -- 0
--   select count(*) from customer_item_cadence;  -- 0
--   select table_name, grantee from information_schema.role_table_grants
--    where table_name in ('product_sales_stats','product_pairs','customer_item_cadence')
--    group by 1, 2 order by 1, 2;              -- same roles as products, for all three

create table if not exists product_sales_stats (
  product_id     text primary key,          -- products.id
  sku            text not null,
  stores_90d     integer not null default 0,
  stores_365d    integer not null default 0,
  invoices_365d  integer not null default 0,
  last_sold      date,
  built_at       timestamptz not null default now()
);
create index if not exists idx_product_sales_stats_rank on product_sales_stats (stores_90d desc, invoices_365d desc);

create table if not exists product_pairs (
  product_id        text not null,
  other_product_id  text not null,
  together          integer not null,       -- invoices with both
  built_at          timestamptz not null default now(),
  primary key (product_id, other_product_id)
);

create table if not exists customer_item_cadence (
  customer_list_id  text not null,          -- qb_customer_directory.qb_customer_list_id
  product_id        text not null,
  purchases         integer not null,       -- distinct invoice dates in 12 months (3+)
  median_gap_days   integer not null,
  last_date         date not null,
  built_at          timestamptz not null default now(),
  primary key (customer_list_id, product_id)
);

alter table product_sales_stats   enable row level security;
alter table product_pairs         enable row level security;
alter table customer_item_cadence enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
  t text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      foreach t in array array['product_sales_stats', 'product_pairs', 'customer_item_cadence']
      loop
        execute format('grant all privileges on table %I to %I', t, role_name);
      end loop;
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
