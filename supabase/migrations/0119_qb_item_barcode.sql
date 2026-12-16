-- 0119: QuickBooks item barcodes in qb_item_directory (lib/qbxml.ts
-- parseItemFullQueryRs, app/api/qbwc/route.ts item pull).
--
-- The item pull mirrors QuickBooks' item list (0050) but kept only name,
-- description, price and active, so a new product created from QuickBooks
-- (/admin/new-products) never got the barcode typed on the QuickBooks item
-- (user, 2026-12-16). This stores QuickBooks' BarCodeValue, as typed (text:
-- a leading zero matters). The new-products page then proposes it when
-- nothing was typed or scanned and no container file has one. It only fills
-- a NEW product's barcode; existing products' barcodes are never changed.
--
-- Column on qb_item_directory (an existing table: no new grants needed).
-- Filled by the next QuickBooks item pull (daily, or the pull button);
-- until then it's empty and nothing changes.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where barcode is not null) as with_barcode,
--          count(*) as items from qb_item_directory;   -- expect with_barcode = 0
-- Re-run the read-back after the next item pull to see how many QuickBooks
-- items carry a barcode.

alter table qb_item_directory add column if not exists barcode text;

notify pgrst, 'reload schema';
