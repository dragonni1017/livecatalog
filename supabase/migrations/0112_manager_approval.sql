-- 0112: manager approval for rep custom prices (lib/manager-approval.ts).
--
-- A rep can type a hand price on a line ("Custom price for this order").
-- Such an order is now held: the office can't mark it Converted (which queues
-- it for QuickBooks) or tick "entered in QuickBooks" until an admin approves
-- the prices on the order page. Orders without a hand price are unchanged.
--
-- Columns on order_requests (an existing table: no new grants needed):
--   needs_manager_approval  set by /api/orders right after submit_order() when
--                           any line has a rep hand price
--   manager_custom_prices   what to look at: [{ sku, name, qty, unit_price_cents,
--                           list_unit_price_cents }] per hand-priced line
--   manager_approved_at/by  the approval; cleared never (one-way, audited)
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where needs_manager_approval) as held,
--          count(*) as orders from order_requests;          -- expect held = 0
-- Until this runs the code treats every order as not held (as today).

alter table order_requests add column if not exists needs_manager_approval boolean not null default false;
alter table order_requests add column if not exists manager_custom_prices jsonb;
alter table order_requests add column if not exists manager_approved_at timestamptz;
alter table order_requests add column if not exists manager_approved_by text;

-- The dashboard tile and the orders list ask "which are waiting?".
create index if not exists idx_order_requests_manager_waiting
  on order_requests (created_at) where needs_manager_approval and manager_approved_at is null;

notify pgrst, 'reload schema';
