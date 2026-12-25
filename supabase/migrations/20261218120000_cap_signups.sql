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
  src               text check (src is null or src ~ '^[a-z0-9-]{1,40}$'),  -- ?src=ig-bio on the link they came through
  doi_confirmed_at  timestamptz,                                  -- opened the link in the guide email, so the address is real

  -- email-tool sync: 'held' = no email tool yet (sync OFF), 'pending' = waiting to sync
  sync_status       text not null default 'held' check (sync_status in ('held','pending','synced','failed')),
  sync_attempts     integer not null default 0 check (sync_attempts >= 0),
  synced_at         timestamptz,
  sync_error        text check (sync_error is null or char_length(sync_error) <= 500),

  -- free guide email (source 'free-guide' only)
  guide_status      text not null default 'none' check (guide_status in ('none','pending','sending','sent','failed')),
  guide_attempts    integer not null default 0 check (guide_attempts between 0 and 5),
  guide_claimed_at  timestamptz,
  guide_sent_at     timestamptz,
  guide_message_id  text,
  guide_send_key    uuid not null default gen_random_uuid(),      -- sent to Brevo so one send can't go out twice
  guide_token       uuid unique,                                  -- the code in the emailed link; no personal details

  -- suppression
  unsubscribed_at   timestamptz,
  bounced_at        timestamptz,

  created_at        timestamptz not null default now()
);

comment on table public.cap_signups is
  'Email list signups + consent records. Written only by edge function capture. Brevo sends the guide follow-ups; this table is the consent record.';

create index if not exists cap_signups_site_email_idx on public.cap_signups (site, lower(email));
create index if not exists cap_signups_sync_idx on public.cap_signups (sync_status, created_at)
  where sync_status in ('pending','failed');

create index if not exists cap_signups_guide_idx on public.cap_signups (created_at)
  where guide_status in ('pending','sending');
create index if not exists cap_signups_guide_claimed_idx on public.cap_signups (guide_claimed_at)
  where guide_claimed_at is not null;

alter table public.cap_signups enable row level security;
revoke all on table public.cap_signups from anon, authenticated;
grant select, insert, update on table public.cap_signups to service_role;   -- the functions' key; Supabase no longer adds this by default everywhere
-- Intentionally NO policies. service_role (used by the function) bypasses RLS.

-- Takes one guide email for sending, or returns nothing. Every send goes through here, so two
-- runs can't both take a row and the limits hold: 3 a day per address, 250 a day in total
-- (Brevo's free plan stops at 300). Over the address limit: no email. Over the total: it waits.
create or replace function public.guide_claim(p_id uuid)
returns setof public.cap_signups
language plpgsql set search_path = '' as $$
declare
  r public.cap_signups;
begin
  perform pg_advisory_xact_lock(hashtext('guide_claim'));   -- one claim at a time
  select * into r from public.cap_signups where id = p_id;
  if not found or r.guide_attempts >= 5 or r.unsubscribed_at is not null
     or not (r.guide_status = 'pending'
             or (r.guide_status = 'sending' and r.guide_claimed_at < now() - interval '10 minutes')) then
    return;
  end if;
  if (select count(*) from public.cap_signups c
      where c.site = r.site and c.id <> r.id
        and regexp_replace(lower(c.email), '\+[^@]*@', '@') = regexp_replace(lower(r.email), '\+[^@]*@', '@')   -- ada+1@ is ada@
        and c.guide_claimed_at > now() - interval '24 hours') >= 3 then
    update public.cap_signups set guide_status = 'none' where id = p_id;
    return;
  end if;
  if (select count(*) from public.cap_signups c
      where c.id <> r.id and c.guide_claimed_at > now() - interval '24 hours') >= 250 then
    return;
  end if;
  return query
    update public.cap_signups
    set guide_status = 'sending', guide_attempts = guide_attempts + 1, guide_claimed_at = now()
    where id = p_id
    returning *;
end $$;
revoke all on function public.guide_claim(uuid) from public, anon, authenticated;
grant execute on function public.guide_claim(uuid) to service_role;

-- Private folder for the PDF. Readers get a link that expires.
insert into storage.buckets (id, name, public) values ('guides', 'guides', false)
on conflict (id) do nothing;

-- Post-apply proof (run with the PUBLISHABLE key, all must fail / return nothing):
--   POST   /rest/v1/cap_signups          → 401/403 (42501)
--   GET    /rest/v1/cap_signups?select=* → 401/403 or []
--   PATCH / DELETE                       → 401/403, 0 rows
-- And: select * from pg_policies where tablename = 'cap_signups';  → 0 rows
--      select grantee, privilege_type from information_schema.role_table_grants
--        where table_name = 'cap_signups' and grantee in ('anon','authenticated');  → 0 rows
