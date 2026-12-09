-- 0111: QuickBooks invoice LINES, for "Usually buys" on /rep/customers/[listId].
--
-- The weekly invoice pull (0105, lib/qb-invoice-pull.ts) now also asks for
-- line items (IncludeLineItems, only InvoiceLineRet / InvoiceLineGroupRet),
-- and stores each line here: which item, how many, what it came to. A rep
-- sees a customer's regular items and can start an order with them.
--
-- 1. qb_invoice_lines: one row per invoice line in the 12-month window,
--    customer and date copied from the invoice so a customer's lines read
--    without a join. Rebuilt by every pull like qb_invoices (a finished pull
--    drops lines it didn't see again), so not in the nightly backup.
--    ~50k rows / ~10 MB at today's volume.
-- 2. qb_invoice_pull_state.with_lines: whether the running pull asks for
--    lines. A pull that fails while asking for them restarts once without
--    (lines_error says why), so invoice headers ("gone quiet", "last
--    invoice") never stop because of a bad line. Each new pull tries again.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from qb_invoice_lines;                                -- expect 0
--   select with_lines, lines_error from qb_invoice_pull_state where id = 1; -- expect true, null
--   select grantee from information_schema.role_table_grants
--    where table_name = 'qb_invoice_lines' group by grantee;               -- same roles as products
-- Then press "Pull invoice history" on /admin/quickbooks/customers (or wait
-- for the weekly pull). Server-only table (secret-key client), so RLS on, no policies.

create table if not exists qb_invoice_lines (
  txn_id            text not null,          -- QuickBooks invoice TxnID (qb_invoices.txn_id)
  line_no           integer not null,       -- position on the invoice, from 1
  customer_list_id  text not null,          -- copied from the invoice
  txn_date          date not null,          -- copied from the invoice
  item_list_id      text,                   -- ItemRef ListID
  item_full_name    text,                   -- ItemRef FullName, e.g. "Backpack:F286716"
  sku               text,                   -- last ":" segment of the FullName (as qb_item_directory.sku)
  qty               numeric(14,4),          -- Quantity as invoiced (QuickBooks units)
  amount_cents      bigint,
  pulled_at         timestamptz not null default now(),
  primary key (txn_id, line_no)
);
create index if not exists idx_qb_invoice_lines_customer on qb_invoice_lines(customer_list_id, txn_date desc);
create index if not exists idx_qb_invoice_lines_pulled_at on qb_invoice_lines(pulled_at);

alter table qb_invoice_pull_state add column if not exists with_lines boolean not null default true;
alter table qb_invoice_pull_state add column if not exists lines_error text;

alter table qb_invoice_lines enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_invoice_lines to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';

comment on table qb_invoice_lines is
  'QuickBooks invoice lines, last 12 months, rebuilt by the weekly invoice pull. Feeds "Usually buys" for reps. See migration 0111.';
