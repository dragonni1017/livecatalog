-- 0117: share a rep's saved order with the customer as a quote (lib/quotes.ts).
--
-- A rep clicks "Share quote" on a saved order: the server prices it the way
-- the rep's checkout would (their tier, hand prices), stores that snapshot
-- and a random link token. The customer opens /quote/<token> (no login),
-- prints it, and answers Approve / Ask for changes. The rep is emailed and
-- then submits the saved order as today; nothing here creates an order.
--
-- Columns on saved_orders (an existing table: no new grants needed):
--   share_token           random, unguessable; null = not shared
--   shared_at             when the current snapshot was made
--   quote_snapshot        { lines: [...], subtotal_cents, tier_label, unavailable: [...] }
--   customer_response     approved | changes, the latest answer
--   customer_response_at
--   customer_message      what they wrote with it (up to 1,000 chars)
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) filter (where share_token is not null) as shared,
--          count(*) as saved from saved_orders;      -- expect shared = 0
-- Until this runs the Share quote button says it isn't set up yet.

alter table saved_orders add column if not exists share_token text;
alter table saved_orders add column if not exists shared_at timestamptz;
alter table saved_orders add column if not exists quote_snapshot jsonb;
alter table saved_orders add column if not exists customer_response text;
alter table saved_orders add column if not exists customer_response_at timestamptz;
alter table saved_orders add column if not exists customer_message text;

do $$ begin
  alter table saved_orders add constraint saved_orders_customer_response_check
    check (customer_response is null or customer_response in ('approved', 'changes'));
exception when duplicate_object then null; end $$;

-- The quote page looks a link up by its token.
create unique index if not exists idx_saved_orders_share_token on saved_orders (share_token) where share_token is not null;

notify pgrst, 'reload schema';
