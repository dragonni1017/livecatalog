-- 0118: each product's pick bin (lib/pick-bins.ts, /admin/bins/assign).
--
-- The warehouse's 518 bins are already mirrored from Erply into `bins`
-- (0046; codes like 1314-08-1 = aisle-rack-level). This records which bin a
-- product is picked from: one pick bin per product (decided 2026-12-15),
-- loaded from the warehouse's SKU-to-bin spreadsheet on /admin/bins/assign.
-- It's what a pick list sorted by bin needs (roadmap, scoped 2026-12-10).
--
-- Column on products (an existing table: no new table grants). Like every
-- products column added after 0095, it is NOT readable with the public key
-- (no column grant on purpose: bin locations are internal; the site reads
-- products with the secret key).
--   pick_bin_id  -> bins.id, null = not assigned; a deleted bin clears it.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where pick_bin_id is not null) as with_bin,
--          count(*) as products from products;      -- expect with_bin = 0
-- Until this runs /admin/bins/assign says it isn't set up yet.

alter table products add column if not exists pick_bin_id uuid references bins(id) on delete set null;

create index if not exists idx_products_pick_bin_id on products (pick_bin_id);

notify pgrst, 'reload schema';
