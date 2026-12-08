-- 0106: db_usage() -- the database's own size, for /admin/database and the
-- dashboard warning (lib/db-usage.ts). The Supabase free plan caps the
-- database at 500 MB, and until now the only way to see the size was the SQL
-- editor (user request 2026-12-08).
--
-- Returns { database_bytes, tables: [{ name, bytes }] } for the 15 largest
-- public tables (pg_total_relation_size: rows + indexes + toast). Read-only.
-- security definer so it can read the catalog sizes; execute is NOT granted
-- to anon / authenticated (the public site key and signed-in users have no
-- business seeing table names and sizes), only to the server-side roles.
--
-- HOW TO APPLY: paste into the Supabase SQL editor (project aguorduaxfqrvvywgrdi)
-- and run once, then read back:
--   select db_usage()->>'database_bytes';   -- a number of bytes

create or replace function public.db_usage()
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select jsonb_build_object(
    'database_bytes', pg_database_size(current_database()),
    'tables', coalesce((
      select jsonb_agg(jsonb_build_object('name', s.relname, 'bytes', s.bytes) order by s.bytes desc)
      from (
        select c.relname, pg_total_relation_size(c.oid) as bytes
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by 2 desc
        limit 15
      ) s
    ), '[]'::jsonb)
  )
$$;

revoke all on function public.db_usage() from public;

-- Looped over pg_roles (CLAUDE.md): a missing role must not abort the script.
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon', 'authenticated']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('revoke all on function public.db_usage() from %I', role_name);
    end if;
  end loop;
  foreach role_name in array array['service_role', 'postgres', 'authenticator']
  loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      execute format('grant execute on function public.db_usage() to %I', role_name);
    end if;
  end loop;
end $$;

notify pgrst, 'reload schema';
