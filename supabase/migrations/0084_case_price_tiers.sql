-- Case-price tiers (decided 2026-12-01, lib/order-rules.ts tierUnitPriceCents).
--
-- The QuickBooks Desktop sales price is the CASE price. Each customer tier is
-- a markup on it, rounded UP to the nickel:
--   Distribution Chain  case x1.1  (full cases, large quantities)
--   Wholesale           case x1.2  (item/pack, under a case)
--   Exclusive           case x1.5  (Wholesale +25%)
-- Retail (case x2, rounded up to the quarter) stays products.price_cents, set
-- through Erply. Until now every tier was a percent off retail
-- (price_tiers.discount_percent); that stays as the fallback for any product
-- without a case price, so applying this changes no price until case prices
-- are loaded.
--
-- products.case_price_cents: the QuickBooks case price, kept exactly. Read by
-- the public catalog to show a tier customer their price, like the tier
-- percents already are (retail and the percents already let anyone work out
-- every tier price). Existing table and grants, so no new grants needed.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project
-- aguorduaxfqrvvywgrdi) and run once, BEFORE the code that reads these
-- columns is deployed. Then:
--   select code, discount_percent, case_multiplier from price_tiers order by display_order;
--   select count(*) filter (where case_price_cents is not null) from products;  (expect 0)

alter table products
  add column if not exists case_price_cents integer
    check (case_price_cents is null or case_price_cents > 0);

alter table price_tiers
  add column if not exists case_multiplier numeric
    check (case_multiplier is null or (case_multiplier > 0 and case_multiplier < 2));

update price_tiers set case_multiplier = 1.1 where code = 'distribution_chain';
update price_tiers set case_multiplier = 1.2 where code = 'wholesale';
update price_tiers set case_multiplier = 1.5 where code = 'exclusive';

notify pgrst, 'reload schema';
