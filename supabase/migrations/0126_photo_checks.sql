-- 0126: photo quality checks (lib/photo-check.ts).
--
-- One row per photo URL: what the automatic check found. A product waiting
-- for a photo (awaiting_photo) is not shown while its photo is unusable
-- (level 'hold': doesn't load, can't be read, tiny, blank). 'warn' is shown
-- but listed on /admin/catalog-health (background not white, .bmp snapshot,
-- small, same picture as another product). Keyed by URL, so a new photo is a
-- new check and an unchanged one is never measured twice.
--
-- Admin-only, read and written by the server with the secret key: RLS on, no
-- policies. Grants per CLAUDE.md (looped over pg_roles: a missing role must
-- not abort the script, which the SQL editor runs as one transaction).
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi),
-- select all (Ctrl+A), run once, then read back:
--   select count(*) from photo_checks;             -- 0
--   select grantee from information_schema.role_table_grants
--    where table_name = 'photo_checks' group by 1 order by 1;  -- same roles as products

create table if not exists photo_checks (
  image_url    text primary key,
  product_id   text,                      -- the product it was checked for (informational)
  sku          text not null default '',
  level        text not null check (level in ('ok', 'warn', 'hold')),
  issues       jsonb not null default '[]'::jsonb,   -- [{ code, level, message }]
  width        integer,
  height       integer,
  border_white smallint,                  -- % of the outer edge that is white
  dhash        text,                      -- 64-bit difference hash, hex: same-picture matching
  checked_at   timestamptz not null default now()
);
create index if not exists idx_photo_checks_level on photo_checks (level) where level <> 'ok';

alter table photo_checks enable row level security;

do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated', 'service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant all privileges on table photo_checks to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
