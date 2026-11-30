-- products.id default: stop truncating sequence values past 99,999.
--
-- The default was 'prod-' || lpad(nextval('products_id_seq')::text, 5, '0').
-- lpad() TRUNCATES a longer string to the given length, so once the sequence
-- passed 99,999 every value collapsed onto five digits: 104006 -> 'prod-10400',
-- 104007 -> 'prod-10400' again, and inserts died with duplicate key
-- products_pkey (2026-11-30; F287923 got prod-10400, F288257 collided).
--
-- The sequence climbs far faster than products are created (87,399 ->
-- 104,006 between 2026-11-25 and 11-30 for ~100 new products): every row of a
-- bulk upsert evaluates the column default, even when it ends up updating an
-- existing product, so the nightly sync burns roughly one value per product.
-- Reseeding (0052) only buys days. With this default a high value is harmless:
-- ids just get a sixth digit (prod-104007). Existing ids are unchanged.
--
-- Applied manually in the Supabase SQL editor.

create or replace function public.next_product_id() returns text
language plpgsql volatile as $$
declare
  n bigint := nextval('public.products_id_seq');
begin
  -- Pad to five digits as before; never cut a longer number down.
  return 'prod-' || case when n < 100000 then lpad(n::text, 5, '0') else n::text end;
end
$$;

alter table public.products alter column id set default public.next_product_id();
