-- cap_signups — email list signups + consent record (backend standard layer 11).
-- Project: Gas Noir (zvwriojpfjbcyszovggk). NOT applied by the retrofit agent.
-- Only the edge function `capture` writes here (secret key, server-side).
-- No anon/authenticated grants at all; RLS on with no policies = browser keys get nothing.
-- No IP address column, by design.

create table if not exists public.cap_signups (
  id                uuid primary key default gen_random_uuid(),
  client_id         uuid not null unique,                         -- browser-generated; makes retries idempotent
  site              text not null check (char_length(site) between 3 and 100),
  email             text not null check (char_length(email) between 3 and 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  first_name        text check (first_name is null or char_length(first_name) <= 80),

  -- consent record: exact wording shown, its version, when, where
  consent_text      text not null check (char_length(consent_text) between 20 and 1000),
  consent_version   text not null check (char_length(consent_version) between 1 and 40),
  consented_at      timestamptz not null,
  source            text not null check (source ~ '^[a-z0-9-]{1,60}$'),   -- which form, e.g. blog-newsletter
  location          text not null default 'inline'
                    check (location in ('hero','inline','footer','popup','exit','nav','sticky')),
  page              text not null check (char_length(page) between 1 and 300),
  doi_confirmed_at  timestamptz,                                  -- double opt-in click (set by the email tool sync)

  -- email-tool sync: 'held' = no email tool yet (sync OFF), 'pending' = waiting to sync
  sync_status       text not null default 'held' check (sync_status in ('held','pending','synced','failed')),
  sync_attempts     integer not null default 0 check (sync_attempts >= 0),
  synced_at         timestamptz,
  sync_error        text check (sync_error is null or char_length(sync_error) <= 500),

  -- suppression
  unsubscribed_at   timestamptz,
  bounced_at        timestamptz,

  created_at        timestamptz not null default now()
);

comment on table public.cap_signups is
  'Email list signups + consent records. Written only by edge function capture. Email tool (MailerLite, not set up yet) becomes the list of record; this table is the buffer + consent record.';

create index if not exists cap_signups_site_email_idx on public.cap_signups (site, lower(email));
create index if not exists cap_signups_sync_idx on public.cap_signups (sync_status, created_at)
  where sync_status in ('pending','failed');

alter table public.cap_signups enable row level security;
revoke all on table public.cap_signups from anon, authenticated;
-- Intentionally NO policies. service_role (used by the function) bypasses RLS.

-- Post-apply proof (run with the PUBLISHABLE key, all must fail / return nothing):
--   POST   /rest/v1/cap_signups          → 401/403 (42501)
--   GET    /rest/v1/cap_signups?select=* → 401/403 or []
--   PATCH / DELETE                       → 401/403, 0 rows
-- And: select * from pg_policies where tablename = 'cap_signups';  → 0 rows
--      select grantee, privilege_type from information_schema.role_table_grants
--        where table_name = 'cap_signups' and grantee in ('anon','authenticated');  → 0 rows
