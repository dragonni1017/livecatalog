-- 0113: outbound webhooks for order events (lib/webhooks.ts, /admin/webhooks).
--
-- An admin adds an https URL; the site POSTs a signed JSON body to it when an
-- order is placed (order.created) or its status changes (order.status_changed).
-- Signature: X-LYUSA-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>"
-- with the endpoint's secret>, timestamp in X-LYUSA-Timestamp.
--
-- 1. webhook_endpoints: where to send, which events, the signing secret.
--    Typed by people, so in the nightly backup.
-- 2. webhook_deliveries: one row per attempt batch (status, HTTP code, error,
--    attempts) with the exact body sent, so it can be resent. Kept 30 days
--    by the nightly clean-up (lib/data-retention.ts); not backed up.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from webhook_endpoints;    -- expect 0
--   select count(*) from webhook_deliveries;   -- expect 0
--   select table_name, grantee from information_schema.role_table_grants
--    where table_name in ('webhook_endpoints','webhook_deliveries')
--    group by 1, 2 order by 1, 2;              -- same roles as products, for both
-- Server-only tables (secret-key client), so RLS on, no policies.

create table if not exists webhook_endpoints (
  id           uuid primary key default gen_random_uuid(),
  url          text not null check (url ~ '^https://' and char_length(url) <= 500),
  description  text check (description is null or char_length(description) <= 200),
  events       text[] not null default array['order.created', 'order.status_changed'],
  secret       text not null check (char_length(secret) >= 32),
  active       boolean not null default true,
  created_by   text,
  created_at   timestamptz not null default now()
);

create table if not exists webhook_deliveries (
  id              uuid primary key default gen_random_uuid(),
  endpoint_id     uuid not null references webhook_endpoints(id) on delete cascade,
  event           text not null,
  order_id        uuid,
  payload         jsonb not null,
  status          text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  http_status     integer,
  error           text,
  attempts        integer not null default 0,
  created_at      timestamptz not null default now(),
  last_attempt_at timestamptz
);
create index if not exists idx_webhook_deliveries_created on webhook_deliveries (created_at desc);
create index if not exists idx_webhook_deliveries_endpoint on webhook_deliveries (endpoint_id, created_at desc);

alter table webhook_endpoints  enable row level security;
alter table webhook_deliveries enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table webhook_endpoints to %I', role_name);
      execute format('grant all privileges on table webhook_deliveries to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
