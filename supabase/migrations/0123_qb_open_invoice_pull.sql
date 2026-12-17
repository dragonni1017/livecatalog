-- 0123: daily pull of UNPAID QuickBooks invoices, any age
-- (docs/CUSTOMER-INVOICES-PLAN.md phase 2, lib/qb-open-invoice-pull.ts).
--
-- The weekly invoice pull (0105) covers 12 months; a payment can take a week
-- to show and an unpaid invoice older than 12 months is missed. This small
-- daily pull asks QuickBooks only for unpaid invoices (PaidStatus NotPaidOnly,
-- no date limit, no lines) with their details (0122), so balances are current
-- within a day. After a complete pull, an invoice still marked unpaid that
-- QuickBooks didn't return has been paid (or voided): it's marked paid.
--
-- 1. qb_open_invoice_pull_state: one row, like the other pull states.
-- 2. qb_sessions.pending_request_kind gains 'open_invoice_query' (the check
--    constraint lists every kind; a new one would be refused). Same script,
--    so the table and the constraint land together: the app only uses the
--    new kind once this table exists.
--
-- Grants looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- script, which the SQL editor runs as one transaction).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select id, status from qb_open_invoice_pull_state;    -- 1, idle
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'qb_sessions_pending_request_kind_check';   -- includes 'open_invoice_query'

create table if not exists qb_open_invoice_pull_state (
  id             integer primary key default 1 check (id = 1),
  status         text not null default 'idle'
                   check (status in ('idle','requested','in_progress','done','error')),
  iterator_id    text,
  pulled_count   integer not null default 0,
  error_message  text,
  requested_at   timestamptz,
  completed_at   timestamptz,
  updated_at     timestamptz not null default now()
);
insert into qb_open_invoice_pull_state (id) values (1) on conflict (id) do nothing;
alter table qb_open_invoice_pull_state enable row level security;

alter table qb_sessions drop constraint if exists qb_sessions_pending_request_kind_check;
alter table qb_sessions add constraint qb_sessions_pending_request_kind_check
  check (pending_request_kind in ('customer_query','customer_add','item_query','item_add','sales_order_add','customer_full_query','item_full_query','invoice_query','sales_rep_query','open_invoice_query'));

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_open_invoice_pull_state to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
