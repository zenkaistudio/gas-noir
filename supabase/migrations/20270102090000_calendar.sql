-- Community events calendar. Project: Gas Noir (zvwriojpfjbcyszovggk). Applies on top of cap_signups and net_001 to net_006.
-- Only the edge functions use these tables (service_role). The public keys can run three functions: cal_list, cal_count, cal_feed.
-- p_now is the clock. Live callers leave it out, tests move it.
-- Safe to run twice.

-- ---------- tables ----------
create table if not exists public.cal_events (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null unique,                        -- made in the browser, so a retry can't make a second event
  slug               text not null unique check (slug ~ '^[a-z0-9-]{1,80}$'),   -- in share links, never changes
  status             text not null default 'pending' check (status in ('pending','approved','declined','cancelled','removed','expired')),
  rev                integer not null default 1,                  -- goes up on every change
  title              text not null check (char_length(title) between 3 and 90),
  blurb              text check (char_length(blurb) between 1 and 400),
  starts_at          timestamptz not null,
  ends_at            timestamptz check (ends_at > starts_at),
  venue              text check (char_length(venue) between 1 and 120),
  area               text check (char_length(area) between 1 and 60),
  in_creative        boolean not null,
  in_culture         boolean not null,
  is_free            boolean not null,
  price_from         numeric(8,2),
  price_exact        boolean not null default false,              -- "$15" instead of "From $15"
  age_limit          text not null default 'all' check (age_limit in ('all','18+','19+')),
  ticket_url         text check (char_length(ticket_url) <= 500 and ticket_url ~ '^https://[^\s]+$'),
  handle             text check (handle ~ '^[A-Za-z0-9._]{1,30}$'),
  is_ours            boolean not null default false,              -- only the review page sets this
  flyer_path         text check (flyer_path ~ '^[0-9a-f-]{36}/[0-9a-f]{8}\.jpg$'),   -- the file in cal-pending
  flyer_public       text,                                        -- the copy that's in cal-flyers right now
  flyer_trash        text[] not null default '{}',                -- replaced files still to delete from cal-pending
  organizer_name     text check (char_length(organizer_name) between 1 and 120),   -- private, cleared after 12 months
  organizer_email    text check (char_length(organizer_email) between 5 and 254 and organizer_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  help_wanted        text[] not null default '{}' check (help_wanted <@ array['flyers','content','tickets','promo']),
  permission_text    text not null,                               -- the exact wording they agreed to
  permission_version text not null,
  decline_reason     text check (char_length(decline_reason) <= 300),
  decided_at         timestamptz,                                 -- when it got the status it has now
  contact_added_at   timestamptz,
  src                text check (src ~ '^[a-z0-9-]{1,40}$'),
  created_at         timestamptz not null default now(),
  check (venue is not null or area is not null),
  check (in_creative or in_culture),
  check (case when is_free then price_from is null and not price_exact else price_from is not null and price_from > 0 end)
);
create index if not exists cal_events_status_idx on public.cal_events (status, starts_at);
create index if not exists cal_events_email_idx on public.cal_events (lower(organizer_email), created_at);

-- One row per monthly email.
create table if not exists public.cal_issues (
  month        date primary key check (extract(day from month) = 1),   -- the month it covers
  status       text not null default 'planned'
               check (status in ('planned','previewed','approved','held','stopped','sending','sent','failed','skipped')),
  hold_reason  text check (hold_reason in ('first','few_events','no_preview','late_preview','no_events','no_people','few_emails','stopped_there','gone','brevo')),
  previewed_at timestamptz,
  campaign_id  bigint,                                            -- Brevo's number for it. Saved once, and then it's this one for good
  attempts     integer not null default 0,
  asked_again  boolean not null default false,
  tried_at     timestamptz,                                       -- when attempts last went up
  claimed_at   timestamptz,
  claim_key    uuid,                                              -- the run that holds it right now
  event_ids    uuid[] not null default '{}',
  recipients   integer,
  decided_at   timestamptz,
  sent_at      timestamptz,
  created_at   timestamptz not null default now(),
  check (status <> 'held' or hold_reason is not null)
);

-- Every single email to Jerome or an organizer. It holds references only, the email is written when it sends.
create table if not exists public.cal_outbox (
  id          uuid primary key default gen_random_uuid(),
  ref         text not null unique,                               -- so nothing can be queued twice
  kind        text not null check (kind in ('alert','reminder','yes','no','preview')),
  event_id    uuid references public.cal_events(id) on delete cascade,
  month       date,
  status      text not null default 'pending' check (status in ('pending','sending','sent','failed','dropped')),
  attempts    integer not null default 0,
  asked_again boolean not null default false,
  claimed_at  timestamptz,
  send_key    uuid not null default gen_random_uuid(),            -- sent to Brevo so one send can't go out twice
  sent_at     timestamptz,
  created_at  timestamptz not null default now(),
  check (case when kind = 'preview' then month is not null else event_id is not null end)
);
create index if not exists cal_outbox_event_idx on public.cal_outbox (event_id);

-- Daily totals. No visitor id, no personal data.
create table if not exists public.cal_counts (
  day      date not null,
  kind     text not null check (kind in ('view_creative','view_culture','ticket','share','calendar','ours')),
  event_id uuid not null default '00000000-0000-0000-0000-000000000000',
  n        integer not null default 0,
  primary key (day, kind, event_id)
);

-- One row: the four switches, all off to start, and when the scheduler last ran.
create table if not exists public.cal_state (
  id              boolean primary key default true check (id),
  confirm_on      boolean not null default false,
  submit_on       boolean not null default false,
  is_open         boolean not null default false,
  email_on        boolean not null default false,
  last_tick_at    timestamptz,
  last_cleanup_on date
);
insert into public.cal_state default values on conflict do nothing;

alter table public.cap_signups
  add column if not exists guide_asked_again boolean not null default false,   -- Brevo didn't answer, so we asked once more
  add column if not exists contact_added_at timestamptz;                       -- used for the contact list, once

-- ---------- rights ----------
alter table public.cal_events enable row level security;          -- on, with no policies: the public keys get nothing
alter table public.cal_issues enable row level security;
alter table public.cal_outbox enable row level security;
alter table public.cal_counts enable row level security;
alter table public.cal_state  enable row level security;
revoke all on public.cal_events, public.cal_issues, public.cal_outbox, public.cal_counts, public.cal_state from anon, authenticated;
grant select, insert, update, delete on public.cal_events, public.cal_issues, public.cal_outbox, public.cal_counts, public.cal_state to service_role;
grant select, insert, delete on public.gnd_site_requests to service_role;      -- alerts and help requests, and their clean-up

-- JPEG only, 700 KB at most. The function checks the real bytes too.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('cal-pending', 'cal-pending', false, 716800, array['image/jpeg']),
  ('cal-flyers', 'cal-flyers', true, 716800, array['image/jpeg'])
on conflict (id) do nothing;

-- ---------- dates ----------
-- The database runs on world time. Everything about days is worked out in Toronto time here.
create or replace function public.cal_day(p_now timestamptz) returns date language sql stable set search_path = '' as $$
  select (p_now at time zone 'America/Toronto')::date $$;

-- The monthly email covers month M and goes out on the last Thursday before M starts. Checked against tests/fixtures/event-dates.json.
create or replace function public.cal_month_dates(p_month date, out closes date, out preview timestamptz, out send timestamptz, out skip timestamptz)
language sql stable set search_path = '' as $$
  select thu - 3, (thu - 2 + time '10:00') at time zone 'America/Toronto', (thu + time '10:00') at time zone 'America/Toronto',
         (p_month + 7)::timestamp at time zone 'America/Toronto'
  from (select last - (extract(isodow from last)::int + 3) % 7 as thu from (select p_month - 1 as last) a) b $$;

-- The month whose email we're busy with: next month once its preview time has come, this month until then.
create or replace function public.cal_month_now(p_now timestamptz) returns date language sql stable set search_path = '' as $$
  select case when p_now >= (public.cal_month_dates(next)).preview then next else this end
  from (select m::date as this, (m + interval '1 month')::date as next from date_trunc('month', public.cal_day(p_now)::timestamp) m) t $$;

-- An event is over at its end time, or 4 hours after it starts.
create or replace function public.cal_over_at(e public.cal_events) returns timestamptz language sql stable set search_path = '' as $$
  select coalesce(e.ends_at, e.starts_at + interval '4 hours') $$;

revoke all on function public.cal_day(timestamptz), public.cal_month_dates(date), public.cal_month_now(timestamptz), public.cal_over_at(public.cal_events)
  from public, anon, authenticated;
grant execute on function public.cal_day(timestamptz), public.cal_month_dates(date), public.cal_month_now(timestamptz), public.cal_over_at(public.cal_events)
  to service_role;

-- ---------- an event, on the way in and out ----------
-- Lays form fields over an event. The names are the ones the submit form sends. Fields that aren't there stay as they are.
create or replace function public.cal_fill(e public.cal_events, p jsonb) returns public.cal_events
language plpgsql stable set search_path = '' as $$
declare
  tz constant text := 'America/Toronto';
  v_date text; v_start text; v_end text; v_price text;
begin
  e := jsonb_populate_record(e, (select jsonb_object_agg(key, nullif(btrim(value), '')) from jsonb_each_text(p)
                                 where key in ('title','blurb','venue','area','ticket_url','handle')));
  if p ?| array['date','start','end'] then
    v_date  := coalesce(p->>'date', to_char(e.starts_at at time zone tz, 'YYYY-MM-DD'));
    v_start := coalesce(p->>'start', to_char(e.starts_at at time zone tz, 'HH24:MI'));
    v_end   := nullif(case when p ? 'end' then p->>'end' else to_char(e.ends_at at time zone tz, 'HH24:MI') end, '');
    e.starts_at := (v_date || ' ' || v_start)::timestamp at time zone tz;
    e.ends_at   := (v_date || ' ' || v_end)::timestamp at time zone tz;
    if e.ends_at <= e.starts_at then                              -- 9 PM to 2 AM ends the next day
      e.ends_at := ((v_date || ' ' || v_end)::timestamp + interval '1 day') at time zone tz;
    end if;
  end if;
  if p ? 'views' then e.in_creative := p->'views' ? 'creative'; e.in_culture := p->'views' ? 'culture'; end if;
  if p ? 'age' then e.age_limit := p->>'age'; end if;
  if p ?| array['price','amount'] then
    v_price := coalesce(p->>'price', case when e.is_free then 'free' when e.price_exact then 'exact' else 'from' end);
    e.is_free := v_price = 'free';
    e.price_exact := v_price = 'exact';
    e.price_from := case when v_price <> 'free' then coalesce(nullif(p->>'amount', '')::numeric, e.price_from) end;
  end if;
  return e;
end $$;

-- What the page may see. The organizer's name and email are never in it.
create or replace function public.cal_public(e public.cal_events) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', e.id, 'slug', e.slug, 'title', e.title, 'blurb', e.blurb, 'starts_at', e.starts_at, 'ends_at', e.ends_at,
    'venue', e.venue, 'area', e.area, 'creative', e.in_creative, 'culture', e.in_culture, 'free', e.is_free, 'price', e.price_from,
    'price_exact', e.price_exact, 'age', e.age_limit, 'ticket_url', e.ticket_url, 'handle', e.handle, 'ours', e.is_ours,
    'cancelled', e.status = 'cancelled', 'flyer', e.flyer_public) $$;

-- ---------- submitting ----------
-- One lead alert per ref. Contact rows are the ones that reach Jerome's phone, and this path doesn't use Brevo.
create or replace function public.cal_alert(p_ref text, p_message text, p_now timestamptz default now()) returns void
language sql set search_path = '' as $$
  insert into public.gnd_site_requests (id, created_at, kind, name, email, service, message, page)
  values (md5('cal-alert:' || p_ref)::uuid, p_now, 'contact', 'Events calendar', 'jerome.gasnoirdigital@gmail.com', 'Events alert', p_message, '/events/')
  on conflict (id) do nothing $$;

-- Saves the event, Jerome's alert and any help request together, or not at all. The function checks the fields first,
-- the table's own rules are the second lock. 5 a day per organizer, 40 a day in total.
create or replace function public.cal_submit(p jsonb, p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare e public.cal_events; v_email text := lower(btrim(p->>'email')); v_total int; v_slug text;
begin
  perform pg_advisory_xact_lock(hashtext('cal_submit'));          -- one at a time, so the limits hold
  select * into e from public.cal_events where client_id = (p->>'client_id')::uuid;
  if found then return jsonb_build_object('ok', true, 'id', e.id, 'rev', e.rev, 'again', true); end if;
  if not (select submit_on from public.cal_state) then return '{"error":"closed"}'; end if;
  if (select count(*) from public.cal_events where lower(organizer_email) = v_email and created_at > p_now - interval '24 hours') >= 5 then
    return '{"error":"day_limit"}';
  end if;
  select count(*) into v_total from public.cal_events where created_at > p_now - interval '24 hours';
  if v_total >= 40 then return '{"error":"full"}'; end if;

  e := public.cal_fill(null, p);
  loop                                                            -- two events can share a name and a day, so keep drawing until the link is free
    v_slug := coalesce(nullif(public.net_norm_tag(e.title), ''), 'event') || '-' || (p->>'date') || '-' || left(md5(gen_random_uuid()::text), 4);
    exit when not exists (select 1 from public.cal_events where slug = v_slug);
  end loop;
  insert into public.cal_events (client_id, slug, title, blurb, starts_at, ends_at, venue, area, in_creative, in_culture, is_free, price_from, price_exact,
    age_limit, ticket_url, handle, organizer_name, organizer_email, help_wanted, permission_text, permission_version, src, created_at)
  values ((p->>'client_id')::uuid, v_slug, e.title, e.blurb, e.starts_at, e.ends_at, e.venue, e.area, e.in_creative, e.in_culture, e.is_free, e.price_from, e.price_exact,
    coalesce(e.age_limit, 'all'), e.ticket_url, e.handle, btrim(p->>'name'), v_email,
    array(select jsonb_array_elements_text(p->'help')), p->>'permission_text', p->>'permission_version', nullif(p->>'src', ''), p_now)
  returning * into e;

  insert into public.cal_outbox (ref, kind, event_id, created_at) values ('alert:' || e.id, 'alert', e.id, p_now);
  if e.help_wanted <> '{}' then
    insert into public.gnd_site_requests (id, created_at, kind, name, email, service, message, page)
    values (md5('cal-help:' || e.id)::uuid, p_now, 'contact', e.organizer_name, e.organizer_email, 'Event help',
      'Wants help with ' || array_to_string(e.help_wanted, ', ') || ' for "' || e.title || '" on ' || to_char(public.cal_day(e.starts_at), 'FMMonth FMDD')
      || '. https://gasnoir.digital/events/?e=' || e.slug, '/events/submit/');
  end if;
  if v_total = 39 then
    perform public.cal_alert('full:' || public.cal_day(p_now), '40 events came in within 24 hours, so the form says it''s full. It opens again by itself as the 24 hours pass.', p_now);
  end if;
  return jsonb_build_object('ok', true, 'id', e.id, 'rev', e.rev, 'again', false);
end $$;

revoke all on function public.cal_fill(public.cal_events, jsonb), public.cal_public(public.cal_events), public.cal_alert(text, text, timestamptz),
  public.cal_submit(jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.cal_fill(public.cal_events, jsonb), public.cal_public(public.cal_events), public.cal_alert(text, text, timestamptz),
  public.cal_submit(jsonb, timestamptz) to service_role;
