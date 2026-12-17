-- 0122: invoice number, due date, amount still owed, paid flag, terms and PO
-- on qb_invoices (docs/CUSTOMER-INVOICES-PLAN.md, phase 1).
--
-- The weekly invoice pull (0105, lib/qb-invoice-pull.ts) asked QuickBooks for
-- four fields only (TxnID, CustomerRef, TxnDate, Subtotal): enough for "gone
-- quiet", not for showing a customer their invoices and what they owe. The
-- pull now also asks for RefNumber, DueDate, BalanceRemaining, IsPaid,
-- TermsRef and PONumber.
--
-- qb_invoice_pull_state.with_details: whether the running pull asks for
-- them. Like with_lines (0111): a pull that fails while asking restarts once
-- without them (details_error says why), so invoice headers and lines never
-- stop because of the new fields. Each new pull tries again.
--
-- Columns on existing tables: no new grants needed. Filled by the next
-- invoice pull (weekly, or the pull button on /admin/quickbooks/customers).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where ref_number is not null) as with_number,
--          count(*) as invoices from qb_invoices;       -- with_number = 0 until the next pull
--   select with_details, details_error from qb_invoice_pull_state;   -- false, null

alter table qb_invoices add column if not exists ref_number   text;
alter table qb_invoices add column if not exists due_date     date;
alter table qb_invoices add column if not exists balance_cents bigint;
alter table qb_invoices add column if not exists is_paid      boolean;
alter table qb_invoices add column if not exists terms        text;
alter table qb_invoices add column if not exists po_number    text;
create index if not exists idx_qb_invoices_open on qb_invoices (customer_list_id, due_date) where is_paid = false;

alter table qb_invoice_pull_state add column if not exists with_details  boolean not null default false;
alter table qb_invoice_pull_state add column if not exists details_error text;

notify pgrst, 'reload schema';
