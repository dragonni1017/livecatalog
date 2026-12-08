-- 0104: products.awaiting_photo -- "hidden only because it has no photo yet".
--
-- The photo twin of awaiting_price (0067). manually_hidden says nothing about
-- WHY a product is hidden, and ~340 priced products with photos are hidden on
-- purpose, so a photo arriving could never safely show a product. With this
-- flag, lib/photo-release.ts shows a product once it has a photo AND a price
-- (and isn't awaiting_price), clearing the flag; any deliberate visibility
-- change (/admin/products toggle, Ready to show) clears it too, so a product
-- hidden by hand never comes back by itself. (User request 2026-12-08.)
--
-- Backfill: every active product hidden with no photo today (800 on
-- 2026-12-08). Their audit history shows no hand-hide: the August import, the
-- 2026-12-04 "hide no-photo products" script, one wrong photo removed.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) filter (where awaiting_photo) as awaiting_photo,
--          count(*) filter (where awaiting_photo and not manually_hidden) as should_be_0
--     from products;
--   (expect about 800 and 0)

alter table public.products
  add column if not exists awaiting_photo boolean not null default false;

update public.products
   set awaiting_photo = true
 where is_active
   and manually_hidden
   and coalesce(btrim(image_url), '') = '';

-- 0095 replaced the table-wide SELECT for anon/authenticated with a column
-- list, so a new column isn't readable by them until granted. Not sensitive;
-- granted to match the other non-price columns. Looped over pg_roles (CLAUDE.md).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant select (awaiting_photo) on table public.products to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
