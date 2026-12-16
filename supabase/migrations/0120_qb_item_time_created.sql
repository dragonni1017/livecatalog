-- 0120: when each QuickBooks item was created (lib/qbxml.ts
-- parseItemFullQueryRs, app/api/qbwc/route.ts item pull).
--
-- For the "New item" auto-skip on /admin/quickbooks-changes (lib/qb-autoskip.ts).
-- "No sales in 12 months" alone can't tell junk from a new product: of the 104
-- new items the office created 2026-12-07..16, 78 had no sales and were on no
-- container list (a new product hasn't sold yet). What separates them is age
-- in QuickBooks: junk has sat there for years unsold; a new product was just
-- created. This stores QuickBooks' TimeCreated (every ItemRet carries it).
--
-- Column on qb_item_directory (an existing table: no new grants needed).
-- Filled by the next QuickBooks item pull (daily, or the pull button); until
-- then it's empty and nothing is auto-skipped (an item with no date is never
-- auto-skipped).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where time_created is not null) as with_date,
--          count(*) as items from qb_item_directory;   -- expect with_date = 0
-- Re-run the read-back after the next item pull: with_date should be ~all items.

alter table qb_item_directory add column if not exists time_created timestamptz;

notify pgrst, 'reload schema';
