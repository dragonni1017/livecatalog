-- Missing customer info suggested by reps (lib/customer-info-suggestions.ts).
--
-- A rep fills in a QuickBooks customer's missing email, phone or company (or a
-- note) on /rep/customers/[listId]; the office sees the open ones on
-- /admin/customer-info, keys them into QuickBooks and marks them done. The next
-- QuickBooks customer pull brings the values onto the site. Nothing here is
-- written to qb_customer_directory or QuickBooks: QuickBooks stays the master.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from customer_info_suggestions;   -- expect 0
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists customer_info_suggestions (
  id                   uuid primary key default gen_random_uuid(),
  qb_customer_list_id  text not null,      -- qb_customer_directory.qb_customer_list_id (no FK: the pull may re-create rows)
  customer_name        text not null,      -- QuickBooks name when suggested, so the list reads on its own
  field                text not null check (field in ('email', 'phone', 'company', 'note')),
  value                text not null check (char_length(value) between 1 and 500),
  qb_value             text,               -- what QuickBooks had for that field when suggested
  suggested_by         text not null,      -- rep email, lowercased
  suggested_at         timestamptz not null default now(),
  status               text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  resolved_by          text,
  resolved_at          timestamptz
);
create index if not exists idx_customer_info_suggestions_status on customer_info_suggestions(status, suggested_at desc);
create index if not exists idx_customer_info_suggestions_customer on customer_info_suggestions(qb_customer_list_id);

alter table customer_info_suggestions enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table customer_info_suggestions to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
