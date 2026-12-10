-- 0116: shipment tracking on orders (lib/shipments.ts).
--
-- Once an order is Converted, the office records how it went out: one or more
-- packages, each { carrier, tracking, shipped_on }. The buyer's order page
-- shows them with carrier tracking links, a "shipped" email goes out (unless
-- unticked), and an order.shipped webhook fires.
--
-- Columns on order_requests (an existing table: no new grants needed):
--   shipments   [{ carrier: ups|fedex|usps|truck|pickup|other,
--                  tracking: text|null, shipped_on: yyyy-mm-dd }]
--   shipped_at  first time any shipment was saved; cleared if all are removed
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where shipped_at is not null) as shipped,
--          count(*) filter (where shipments <> '[]'::jsonb) as with_packages,
--          count(*) as orders from order_requests;     -- expect 0, 0, <all>
-- Until this runs the order pages show no shipping box and nothing changes.

alter table order_requests add column if not exists shipments jsonb not null default '[]'::jsonb;
alter table order_requests add column if not exists shipped_at timestamptz;

-- The orders list asks "converted, not shipped yet?".
create index if not exists idx_order_requests_to_ship
  on order_requests (created_at) where status = 'converted' and shipped_at is null;

notify pgrst, 'reload schema';
