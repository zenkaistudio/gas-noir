-- Stands in for the parts of Supabase the migration touches. Test database only.
create role anon; create role authenticated; create role service_role bypassrls;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean);
-- No default table grants: the migration must grant what the function needs.
