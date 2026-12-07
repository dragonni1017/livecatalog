-- Search synonyms editable from /admin/zero-results. A customer's search word
-- that the catalog calls something else ("balloon", "capybara", a misspelling)
-- also searches the words it expands to. Added on top of the built-in list in
-- lib/search-terms.ts (SEARCH_SYNONYMS); both only ever broaden a search.
-- Read server-side only (getAdminClient, lib/search-synonyms.ts), cached a few
-- minutes per server instance.
--
-- term and every expansion are single lowercase words (letters, digits, '-'):
-- they go into a PostgREST ilike filter, where spaces and commas would break it.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select count(*) from search_synonyms;   -- expect 0
-- Server-only table (secret-key client), so RLS on, no policies.

create table if not exists search_synonyms (
  id          uuid primary key default gen_random_uuid(),
  term        text not null unique check (term ~ '^[a-z0-9][a-z0-9-]*$'),
  expands_to  text[] not null check (cardinality(expands_to) between 1 and 10),
  note        text,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table search_synonyms enable row level security;

-- Grants, looped over pg_roles (CLAUDE.md: a missing role must not abort the
-- whole script, which the SQL editor runs as one transaction).
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table search_synonyms to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
