-- 0108: QuickBooks' sales rep list (lib/qb-sales-reps.ts), so each Rep code on
-- /admin/customer-reps shows who it is ("LA = Laura A...") and the suggested
-- rep login can match the person's name, not just guess from initials.
--
-- The Web Connector pulls it (app/api/qbwc/route.ts, sales_rep_query):
-- SalesRepQueryRq, all reps active or not, reading only the code (Initial),
-- whether it's active, and the name of the person/employee it's linked to.
-- One request, no paging (a handful of reps). It requests itself the first
-- time and then weekly; /admin/customer-reps has a button to refresh now.
--
-- Rebuilt from QuickBooks by every pull, so not in the nightly backup.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from qb_sales_reps;                           -- expect 0
--   select status from qb_sales_rep_pull_state where id = 1;     -- expect 'idle'
-- Server-only tables (secret-key client), so RLS on, no policies.

create table if not exists qb_sales_reps (
  initial      text primary key,          -- the Rep code customers carry (SalesRepRet Initial), upper-cased
  name         text,                      -- SalesRepEntityRef FullName: the person or employee
  is_active    boolean,
  qb_list_id   text,
  pulled_at    timestamptz not null default now()
);

create table if not exists qb_sales_rep_pull_state (
  id             integer primary key default 1 check (id = 1),
  status         text not null default 'idle' check (status in ('idle','requested','in_progress','done','error')),
  error_message  text,
  requested_at   timestamptz,
  completed_at   timestamptz,
  updated_at     timestamptz not null default now()
);
insert into qb_sales_rep_pull_state (id) values (1) on conflict (id) do nothing;

alter table qb_sessions drop constraint qb_sessions_pending_request_kind_check;
alter table qb_sessions add constraint qb_sessions_pending_request_kind_check
  check (pending_request_kind in ('customer_query','customer_add','item_query','item_add','sales_order_add','customer_full_query','item_full_query','invoice_query','sales_rep_query'));

alter table qb_sales_reps           enable row level security;
alter table qb_sales_rep_pull_state enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_sales_reps to %I', role_name);
      execute format('grant all privileges on table qb_sales_rep_pull_state to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
