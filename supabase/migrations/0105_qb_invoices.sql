-- 0105: QuickBooks invoice history for "customers gone quiet" (/rep/customers).
--
-- The site only sees website orders (49) and Erply sales (10 in a year); the
-- real wholesale history is QuickBooks invoices. The Web Connector now pulls
-- the last 12 months of invoice headers (app/api/qbwc/route.ts,
-- invoice_query; lib/qbxml.ts buildInvoicePullRq), asking for four fields
-- only: TxnID, CustomerRef, TxnDate, Subtotal. No line items, no addresses.
--
-- 1. qb_invoices: one row per invoice in the window. A finished pull deletes
--    rows it didn't see again (voided/deleted in QuickBooks, or older than
--    the window), so the table is always "the last 12 months as QuickBooks
--    has them". Rebuilt by every pull, so not in the nightly backup.
-- 2. qb_invoice_pull_state: the singleton pull progress row, same shape as
--    qb_customer_pull_state / qb_item_pull_state plus the window start.
-- 3. qb_sessions.pending_request_kind gains 'invoice_query'.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from qb_invoices;                          -- expect 0
--   select status from qb_invoice_pull_state where id = 1;    -- expect 'idle'
-- Then press "Pull invoice history" on /admin/quickbooks/customers.
-- Server-only tables (secret-key client), so RLS on, no policies.

create table if not exists qb_invoices (
  txn_id            text primary key,       -- QuickBooks TxnID
  customer_list_id  text not null,          -- CustomerRef ListID (= qb_customer_directory.qb_customer_list_id)
  customer_name     text,                   -- CustomerRef FullName, as invoiced
  txn_date          date not null,
  subtotal_cents    bigint,
  pulled_at         timestamptz not null default now()
);
create index if not exists idx_qb_invoices_customer_date on qb_invoices(customer_list_id, txn_date desc);
create index if not exists idx_qb_invoices_pulled_at on qb_invoices(pulled_at);

create table if not exists qb_invoice_pull_state (
  id             integer primary key default 1 check (id = 1),
  status         text not null default 'idle'
                   check (status in ('idle','requested','in_progress','done','error')),
  iterator_id    text,
  pulled_count   integer not null default 0,
  from_date      date,                      -- window start, fixed for the whole pull
  error_message  text,
  requested_at   timestamptz,
  completed_at   timestamptz,
  updated_at     timestamptz not null default now()
);
insert into qb_invoice_pull_state (id) values (1) on conflict (id) do nothing;

alter table qb_sessions drop constraint qb_sessions_pending_request_kind_check;
alter table qb_sessions add constraint qb_sessions_pending_request_kind_check
  check (pending_request_kind in ('customer_query','customer_add','item_query','item_add','sales_order_add','customer_full_query','item_full_query','invoice_query'));

alter table qb_invoices           enable row level security;
alter table qb_invoice_pull_state enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_invoices to %I', role_name);
      execute format('grant all privileges on table qb_invoice_pull_state to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
