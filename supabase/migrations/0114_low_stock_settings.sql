-- 0114: low-stock alert settings in the admin (lib/alert-settings.ts).
--
-- The default reorder threshold and who gets the low-stock email were env
-- vars only (REORDER_THRESHOLD, REORDER_ALERT_TO). They can now be set on
-- /admin/products next to the on/off switch (0077). Empty (null) keeps using
-- the env var, so nothing changes until someone saves a value.
-- Per-product thresholds stay on products.low_stock_threshold (Threshold
-- column on /admin/products), and still win over the default.
--
-- alert_settings already has grants and RLS (0077); adding columns needs none.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select low_stock_email_enabled, low_stock_threshold, low_stock_recipients
--     from alert_settings where id = 1;    -- expect true (or as set), null, null

alter table alert_settings add column if not exists low_stock_threshold integer
  check (low_stock_threshold is null or low_stock_threshold between 0 and 100000);
alter table alert_settings add column if not exists low_stock_recipients text
  check (low_stock_recipients is null or char_length(low_stock_recipients) <= 500);

notify pgrst, 'reload schema';
