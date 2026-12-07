-- Make product prices unreadable through Supabase's public API.
--
-- The publishable (anon) key ships to every browser, and products has a
-- "Public can read" RLS policy, so until now anyone could query
-- /rest/v1/products?select=price_cents directly, whatever "Show prices only to
-- approved customers" (0093) said. This keeps the public read of every OTHER
-- column (catalog, sitemap, any external reader) and removes the price columns:
--   price_cents, case_price_cents, held_price_cents, volume_tiers
-- for the anon and authenticated roles (a signed-in customer's browser key is
-- 'authenticated'). The site itself reads products only through the
-- server-side secret key (getAdminClient), which this doesn't touch; prices
-- reach visitors only through server code that respects the 0093 gate
-- (lib/price-access.ts, /api/prices). tests/no-anon-price-reads.test.ts keeps
-- it that way.
--
-- How: Postgres column grants only bite when there is no table-level SELECT,
-- so revoke table-level SELECT, then grant SELECT on each non-price column
-- that exists right now (read from information_schema, not a hand list).
--
-- !! A column ADDED to products LATER is NOT readable by anon/authenticated
-- !! until it gets its own `grant select (new_col) on products to anon,
-- !! authenticated` (looped as below). Only matters if something outside the
-- !! site reads products with the public key; the site uses the secret key.
--
-- HOW TO APPLY: only AFTER the PR that adds this file is deployed (the old
-- code read products, prices included, with the public key; applied earlier,
-- the catalog would break until the deploy). Paste into the Supabase SQL editor
-- (project aguorduaxfqrvvywgrdi), run once, then read back:
--   select grantee, privilege_type, column_name from information_schema.column_privileges
--    where table_name = 'products' and grantee in ('anon', 'authenticated')
--      and column_name in ('price_cents', 'case_price_cents', 'held_price_cents', 'volume_tiers');
--   (expect 0 rows)
--   select grantee, count(*) from information_schema.column_privileges
--    where table_name = 'products' and privilege_type = 'SELECT' and grantee in ('anon', 'authenticated')
--    group by grantee;
--   (expect each role = number of products columns minus 4)
-- Then run `node scripts/check-price-lockdown.mjs` (read-only): anon price
-- reads must be refused, non-price reads must work, and lyusa.app must still
-- list products (CLAUDE.md: confirm real product counts on the homepage).
--
-- ROLLBACK (restores the old, fully readable table):
--   do $$ declare r text; begin
--     foreach r in array array['anon', 'authenticated'] loop
--       if exists (select 1 from pg_roles where rolname = r) then
--         execute format('grant select on table products to %I', r);
--       end if;
--     end loop;
--   end $$;
--   notify pgrst, 'reload schema';

do $$
declare
  role_name text;
  cols text;
begin
  select string_agg(format('%I', column_name), ', ' order by ordinal_position)
    into cols
    from information_schema.columns
   where table_schema = 'public'
     and table_name = 'products'
     and column_name not in ('price_cents', 'case_price_cents', 'held_price_cents', 'volume_tiers');

  if cols is null then
    raise exception 'products has no columns? refusing to revoke anything';
  end if;

  -- Loop over pg_roles (CLAUDE.md): a missing role must not abort the script,
  -- which the SQL editor runs as one transaction.
  foreach role_name in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke select on table products from %I', role_name);
      execute format('grant select (%s) on table products to %I', cols, role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
