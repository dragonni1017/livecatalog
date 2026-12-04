-- A customer's sales rep (/admin/customers "Sales rep"). New orders from this
-- customer's email are given this rep as their owner (order_requests.
-- assigned_rep_email) ahead of the other auto-assign rules: lib/order-owner.ts
-- chooseAutoOwner. Must be an active rep account's email; null = no rep.
-- Nothing else changes: pricing, emails and the rep's credit (placed_by_rep)
-- are untouched.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) filter (where assigned_rep_email is not null) as with_rep, count(*) from customers;
--   (expect with_rep = 0)
-- customers already has its grants and RLS (0036); a new column inherits them.

alter table customers add column if not exists assigned_rep_email text;

notify pgrst, 'reload schema';
