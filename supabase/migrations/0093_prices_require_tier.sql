-- "Show prices only to approved customers" (/admin/display-settings).
-- When true, catalog pages, public APIs and Google's product data carry no
-- prices; only a signed-in customer whose profile has an ACTIVE price tier,
-- or a rep / admin, sees them (lib/price-access.ts). Guests and customers
-- without a tier can still send a quote request, without prices.
-- Ships OFF: nothing changes until an admin ticks the box.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select id, prices_require_tier from display_settings;   -- expect id 1, false
-- display_settings already has its grants and public read policy (0017, 0022);
-- a new column inherits them.

alter table display_settings add column if not exists prices_require_tier boolean not null default false;

notify pgrst, 'reload schema';
