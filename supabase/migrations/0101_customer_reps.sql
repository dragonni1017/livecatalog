-- Customers' sales reps (lib/customer-reps.ts).
--
-- 1. qb_customer_directory.sales_rep: the Rep set on each customer in
--    QuickBooks Desktop (CustomerRet > SalesRepRef > FullName, usually the
--    rep's initials), filled by the QuickBooks customer pull
--    (app/api/qbwc/route.ts, customer_full_query).
-- 2. qb_rep_map: QuickBooks rep initials -> a rep account's email (set on
--    /admin/customer-reps). Unmapped initials give no rep.
-- 3. customer_rep_assignments: a rep set on the website for one QuickBooks
--    customer. Wins over QuickBooks. A separate table so the QuickBooks pull
--    (which upserts qb_customer_directory) can never overwrite it.
-- Effective rep = site assignment ?? mapped QuickBooks rep ?? website profile
-- (customers.assigned_rep_email, matched by email) ?? none.
-- One-way: nothing here is written back to QuickBooks.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) filter (where sales_rep is not null) as with_qb_rep, count(*) from qb_customer_directory;
--   (expect with_qb_rep = 0 until the next QuickBooks customer pull)
--   select count(*) from qb_rep_map;                -- expect 0
--   select count(*) from customer_rep_assignments;  -- expect 0
-- Then run a customer pull (/admin/quickbooks/customers) and map the
-- initials on /admin/customer-reps.
-- Server-only tables (secret-key client), so RLS on, no policies.

alter table qb_customer_directory add column if not exists sales_rep text;
create index if not exists idx_qb_customer_directory_sales_rep on qb_customer_directory(sales_rep);

create table if not exists qb_rep_map (
  initials    text primary key,          -- QuickBooks SalesRepRef FullName, as pulled
  rep_email   text not null,             -- lowercased rep account email
  updated_by  text,
  updated_at  timestamptz not null default now()
);

create table if not exists customer_rep_assignments (
  qb_customer_list_id  text primary key,  -- qb_customer_directory.qb_customer_list_id (no FK: the pull may re-create rows)
  rep_email            text not null,
  set_by               text,
  set_at               timestamptz not null default now()
);
create index if not exists idx_customer_rep_assignments_rep on customer_rep_assignments(rep_email);

alter table qb_rep_map               enable row level security;
alter table customer_rep_assignments enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table qb_rep_map to %I', role_name);
      execute format('grant all privileges on table customer_rep_assignments to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
