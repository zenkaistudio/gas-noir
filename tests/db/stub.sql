-- Stands in for the parts of Supabase and the live project the files touch. Test database only.
create role anon; create role authenticated; create role service_role bypassrls;
-- Supabase hands everything new to the public keys, so our files have to take it back by name.
-- service_role gets nothing here, so our files have to give it what the functions need.
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
grant usage on schema storage to service_role; grant select on storage.buckets to service_role;
create schema extensions;
create extension pgcrypto schema extensions;

-- Two live tables that aren't in this repo's files, copied 2026-12-30. The first is what Jerome's phone alert reads.
create table gnd_site_requests (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  kind       text not null check (kind in ('booking','contact','optin','newsletter')),
  name       text check (char_length(name) <= 200),
  email      text not null check (char_length(email) between 5 and 254 and email like '%_@_%._%') check (email ~ '^[^[:space:]@<>",;]+@[^[:space:]@<>",;]+\.[^[:space:]@<>",;]+$'),
  business   text check (char_length(business) <= 300),
  service    text check (char_length(service) <= 120),
  budget     text check (char_length(budget) <= 120),
  times      text check (char_length(times) <= 600),
  message    text check (char_length(message) <= 5000),
  page       text check (char_length(page) <= 300),
  referrer   text check (char_length(referrer) <= 600),
  status     text not null default 'new'
);
create table ops_tokens (name text primary key, token_hash text not null, revoked_at timestamptz);
alter table gnd_site_requests enable row level security;
alter table ops_tokens enable row level security;
revoke all on gnd_site_requests, ops_tokens from anon, authenticated;
