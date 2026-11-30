-- Supabase advisor fixes (2026-11-30): security + performance lints.
-- Applied manually in the Supabase SQL editor. Re-runnable.

-- 1. Old one-off backup tables. price_rebase_backup_20260821 was the only
--    ERROR-level lint (public schema, RLS disabled); neither table is read by
--    any code. Full copies were exported before dropping (kept outside the
--    repo, which is public).
drop table if exists public.price_rebase_backup_20260821;
drop table if exists public.products_manually_hidden_backup_20260713;

-- 2. Pin search_path on every public function the linter flagged, so a role
--    with a different search_path can't redirect the unqualified names inside
--    them. 'public' keeps their current resolution (pg_catalog is always
--    searched first).
alter function public.claim_promotion_use(uuid) set search_path = public;
alter function public.release_promotion_use(uuid) set search_path = public;
alter function public.latest_arrival_for_sku(text) set search_path = public;
alter function public.next_product_id() set search_path = public;
alter function public.product_case_pieces(text) set search_path = public;
alter function public.product_pack_match(text) set search_path = public;
alter function public.product_sold_by(text) set search_path = public;
alter function public.products_set_arrived_at() set search_path = public;
alter function public.qb_match_customer(text, text) set search_path = public;
alter function public.shipments_recompute_arrived_at() set search_path = public;
alter function public.stock_qty_as_of_bulk(text[], timestamptz) set search_path = public;
alter function public.sync_primary_category_to_product_categories() set search_path = public;

-- 3. Index the foreign keys the linter found uncovered. order_items.product_id
--    matters most: order lookups by product, and deleting/updating a product
--    scans order_items without it.
create index if not exists idx_order_items_product_id on public.order_items (product_id);
create index if not exists idx_case_count_review_items_product_id on public.case_count_review_items (product_id);
create index if not exists idx_name_review_items_product_id on public.name_review_items (product_id);
create index if not exists idx_price_review_items_product_id on public.price_review_items (product_id);
create index if not exists idx_owner_questions_product_id on public.owner_questions (product_id);
create index if not exists idx_customers_price_tier_code on public.customers (price_tier_code);
create index if not exists idx_order_requests_applied_tier_code on public.order_requests (applied_tier_code);
create index if not exists idx_promotions_scope_category_id on public.promotions (scope_category_id);
create index if not exists idx_promotions_scope_collection_id on public.promotions (scope_collection_id);
create index if not exists idx_qb_sessions_pending_order_id on public.qb_sessions (pending_order_id);
create index if not exists idx_stock_adjustments_changed_by_user_id on public.stock_adjustments (changed_by_user_id);
