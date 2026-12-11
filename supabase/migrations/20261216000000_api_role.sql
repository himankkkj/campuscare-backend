-- campuscare_api: the login the backend should use. It can read and change rows in the app's
-- tables and nothing else: no schema changes, no Supabase auth or storage tables, no new roles.
-- It skips row level security because the API checks who may do what itself; RLS still guards
-- the public Supabase key. It can't sign in until the owner sets a password (see .env.example).
do $$
begin
  if not exists (select from pg_roles where rolname = 'campuscare_api') then
    create role campuscare_api nologin bypassrls;
  end if;
end $$;

grant usage on schema public to campuscare_api;
grant select, insert, update, delete on all tables in schema public to campuscare_api;
grant usage, select on all sequences in schema public to campuscare_api;
-- Tables added by later migrations (run by the owner) get the same rights.
alter default privileges in schema public grant select, insert, update, delete on tables to campuscare_api;
alter default privileges in schema public grant usage, select on sequences to campuscare_api;

-- Status history is the audit trail: the API adds to it, never rewrites it.
revoke update, delete on public.status_changes from campuscare_api;
-- Which migrations ran is for the migration runner only.
revoke insert, update, delete on public.schema_migrations from campuscare_api;
