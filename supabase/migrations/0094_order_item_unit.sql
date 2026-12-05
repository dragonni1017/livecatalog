-- Order by piece / pack / case (lib/order-units.ts). order_items.qty stays in
-- PIECES (what QuickBooks, stock, backorders and returns use); these two
-- columns only record how the buyer counted it, for display ("2 cases (240
-- pcs)"): order_unit 'pack' / 'case' and unit_size = pieces in one. Null =
-- pieces, which is every order before this and any piece order after.
-- Written by lib/order-submission.ts saveOrderUnits() after submit_order(),
-- whose signature is unchanged. Before this runs, orders still save (the unit
-- update fails and is only logged).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) filter (where order_unit is not null) as with_unit, count(*) from order_items;
--   (expect with_unit = 0)
-- order_items already has its grants and RLS (0001); new columns inherit them.

alter table order_items
  add column if not exists order_unit text check (order_unit in ('pc', 'pack', 'case')),
  add column if not exists unit_size integer check (unit_size is null or unit_size > 0);

notify pgrst, 'reload schema';
