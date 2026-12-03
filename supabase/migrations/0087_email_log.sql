-- Every email the app sends, and whether the mail server took it (lib/email.ts
-- sendMail). Until now a failed send only reached Vercel's runtime log, which
-- Hobby keeps for an hour: order emails failed from 2026-11-30 ("553 Sender
-- address rejected: not owned by user", SALES_ALERT_FROM is not the SMTP
-- mailbox) and nothing showed it. Shown on /admin/emails and as a dashboard
-- To do when sends fail.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then: select count(*) from email_log;  (expect 0)
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists email_log (
  id            bigint generated always as identity primary key,
  sent_at       timestamptz not null default now(),
  kind          text,                -- e.g. order_customer, order_reps, test
  recipient     text not null,
  subject       text not null,
  from_address  text,                -- the From that was finally used
  -- sent: as asked. sent_fallback: the server refused the asked-for From, so it
  -- went from the SMTP mailbox itself (Reply-To kept). failed: not sent.
  status        text not null check (status in ('sent', 'sent_fallback', 'failed')),
  error         text
);

create index if not exists idx_email_log_sent_at on email_log(sent_at desc);

alter table email_log enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table email_log to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
