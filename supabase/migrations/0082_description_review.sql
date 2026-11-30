-- Description review queue (/admin/description-review,
-- lib/description-review.ts).
--
-- One row per proposed product description (written from the product's
-- photo), with any problem the photo showed. Approving a row writes the
-- description to the catalog, and only while the product still has no real
-- description (lib/product-description.ts), so a description written
-- meanwhile is never overwritten. Descriptions are catalog-owned: the Erply
-- sync sets one only when a product is created. Rows are loaded by
-- scripts/load-description-review.ts.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project
-- aguorduaxfqrvvywgrdi) and run once. Then confirm the table exists.
--
-- Server-read only (secret-key client): RLS on, no policies.

create table if not exists description_review_items (
  id                   uuid primary key default gen_random_uuid(),
  batch                text not null,
  product_id           text not null
                       references products(id) on delete cascade,
  sku                  text not null,
  proposed             text not null,
  problem              text not null default '',
  status               text not null default 'pending'
                       check (status in
                         ('pending', 'approved', 'skipped')),
  decided_description  text,
  decided_at           timestamptz,
  created_at           timestamptz not null default now(),
  unique (batch, product_id)
);

create index if not exists description_review_items_status_idx
  on description_review_items (status);

create index if not exists description_review_items_product_id_idx
  on description_review_items (product_id);

alter table description_review_items enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not
-- abort the whole script).
do $$
declare
  role_name text;
begin
  foreach role_name in array array[
    'anon', 'authenticated', 'service_role',
    'postgres', 'authenticator'
  ]
  loop
    if exists (select 1 from pg_roles
               where rolname = role_name) then
      execute format(
        'grant all privileges on table description_review_items to %I',
        role_name);
    end if;
  end loop;
end $$;
