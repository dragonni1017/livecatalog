-- QuickBooks changes review (/admin/quickbooks-changes, lib/qb-changes.ts).
--
-- Each Web Connector item pull is compared with qb_item_directory before it
-- is overwritten; every difference becomes a row here: the sales (case)
-- price changed, the description changed, a new item appeared, or an item
-- was made inactive. Approving a price change writes Erply (tier price lists
-- and retail, from the case price) and the catalog. Rows stay open
-- (pending/flagged) until decided; a later pull updates an open row's new
-- value instead of adding another.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project
-- aguorduaxfqrvvywgrdi) and run once, BEFORE deploying the code. Then:
--   select count(*) from qb_change_review_items;   (expect 0)
--
-- Server-read only (secret-key client): RLS on, no policies.

create table if not exists qb_change_review_items (
  id              uuid primary key default gen_random_uuid(),
  qb_item_list_id text not null,
  sku             text not null,
  kind            text not null check (kind in ('price', 'description', 'new_item', 'inactive')),
  old_value       text,
  new_value       text,
  old_case_cents  integer,
  new_case_cents  integer check (new_case_cents is null or new_case_cents >= 0),
  product_id      text references products(id) on delete set null,
  status          text not null default 'pending' check (status in ('pending', 'approved', 'skipped', 'flagged')),
  note            text not null default '',
  -- What approving did (e.g. "Erply + catalog: retail 20.00, wholesale 12.00 ...").
  result          text,
  detected_at     timestamptz not null default now(),
  decided_at      timestamptz
);

-- One open row per item and kind.
create unique index if not exists uq_qb_change_open
  on qb_change_review_items (qb_item_list_id, kind)
  where status in ('pending', 'flagged');
create index if not exists idx_qb_change_status on qb_change_review_items (status, detected_at desc);

alter table qb_change_review_items enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_change_review_items to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
