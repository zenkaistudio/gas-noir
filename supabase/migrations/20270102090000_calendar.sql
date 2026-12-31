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
      || '. Review it from the "New event" email. Its page, once you approve it: https://gasnoir.digital/events/?e=' || e.slug, '/events/submit/');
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

-- ---------- deciding ----------
-- What Jerome can do with an event right now. Anything else is refused. An event that's over can't be approved.
create or replace function public.cal_moves(e public.cal_events, p_now timestamptz default now()) returns text[]
language sql stable set search_path = '' as $$
  select array_remove(case e.status
      when 'pending'   then array['approve','decline','decline_quiet','edit']
      when 'approved'  then array['edit','cancel','remove']
      when 'cancelled' then array['approve','edit']
      when 'declined'  then array['approve']
      when 'removed'   then array['approve']
      else '{}' end, case when public.cal_over_at(e) <= p_now then 'approve' end) $$;

-- Everything the review page and the emails to Jerome need.
create or replace function public.cal_full(e public.cal_events, p_now timestamptz default now()) returns jsonb
language sql stable set search_path = '' as $$
  select public.cal_public(e) || jsonb_build_object('status', e.status, 'rev', e.rev, 'organizer_name', e.organizer_name, 'organizer_email', e.organizer_email,
    'help_wanted', e.help_wanted, 'permission_text', e.permission_text, 'decline_reason', e.decline_reason, 'decided_at', e.decided_at,
    'created_at', e.created_at, 'flyer_path', e.flyer_path, 'flyer_public', e.flyer_public, 'moves', public.cal_moves(e, p_now),
    'email', (select jsonb_build_object('kind', o.kind, 'status', o.status) from public.cal_outbox o
              where o.event_id = e.id and o.kind in ('yes','no') order by o.created_at desc limit 1)) $$;

-- One event with everything, for the review page and the emails. Null when it's gone.
create or replace function public.cal_event(p_id uuid, p_now timestamptz default now()) returns jsonb language sql stable set search_path = '' as $$
  select public.cal_full(e, p_now) from public.cal_events e where e.id = p_id $$;

-- Jerome's decision and the organizer's email are saved together. p.fields = edited form fields, plus `ours`.
-- p.flyer_path = a new flyer. p.reason goes with decline. Every action may carry fields and a flyer.
create or replace function public.cal_decide(p_id uuid, p_rev int, p_action text, p jsonb default '{}', p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare
  e public.cal_events; n public.cal_events; v_reason text := nullif(btrim(p->>'reason'), '');
  v_to text := case p_action when 'approve' then 'approved' when 'decline' then 'declined' when 'decline_quiet' then 'declined'
                             when 'cancel' then 'cancelled' when 'remove' then 'removed' end;
begin
  select * into e from public.cal_events where id = p_id for update;
  if not found then return '{"result":"refused","event":null}'; end if;
  if e.status = v_to then return jsonb_build_object('result', 'already', 'event', public.cal_full(e, p_now)); end if;   -- before the rev: a second tap has an old one
  if e.rev is distinct from p_rev then return jsonb_build_object('result', 'changed', 'event', public.cal_full(e, p_now)); end if;
  begin
    n := public.cal_fill(e, coalesce(p->'fields', '{}'));
    if not coalesce(p_action = any(public.cal_moves(n, p_now)), false) then
      return jsonb_build_object('result', 'refused', 'event', public.cal_full(e, p_now));
    end if;
    if p_action = 'decline' and v_reason is null then
      return jsonb_build_object('result', 'fields', 'event', public.cal_full(e, p_now));
    end if;
    if p ? 'flyer_path' then
      n.flyer_path := p->>'flyer_path';
      n.flyer_trash := array_remove(e.flyer_trash || e.flyer_path, null);
    end if;
    update public.cal_events set rev = rev + 1, status = coalesce(v_to, status),
      decided_at = case when v_to is null then decided_at else p_now end,
      decline_reason = case when p_action = 'decline' then v_reason when v_to is null then decline_reason end,
      title = n.title, blurb = n.blurb, starts_at = n.starts_at, ends_at = n.ends_at, venue = n.venue, area = n.area,
      in_creative = n.in_creative, in_culture = n.in_culture, is_free = n.is_free, price_from = n.price_from, price_exact = n.price_exact,
      age_limit = n.age_limit, ticket_url = n.ticket_url, handle = n.handle, is_ours = coalesce((p->'fields'->>'ours')::boolean, is_ours),
      flyer_path = n.flyer_path, flyer_trash = n.flyer_trash
    where id = p_id returning * into n;
  exception when check_violation or not_null_violation or data_exception then      -- a field that breaks the table's rules
    return jsonb_build_object('result', 'fields', 'event', public.cal_full(e, p_now));
  end;
  if p_action = 'approve' then                                    -- a yes that never went out gets its turn again, one that did stays sent
    insert into public.cal_outbox as o (ref, kind, event_id, created_at) values ('decision:' || p_id || ':approved', 'yes', p_id, p_now)
    on conflict (ref) do update set status = 'pending', attempts = 0, asked_again = false, claimed_at = null, created_at = p_now
      where o.status in ('dropped','failed');
  elsif p_action = 'decline' then
    insert into public.cal_outbox (ref, kind, event_id, created_at) values ('decision:' || p_id || ':declined', 'no', p_id, p_now);
  end if;
  return jsonb_build_object('result', 'ok', 'event', public.cal_full(n, p_now));
end $$;

revoke all on function public.cal_moves(public.cal_events, timestamptz), public.cal_full(public.cal_events, timestamptz), public.cal_event(uuid, timestamptz),
  public.cal_decide(uuid, int, text, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.cal_moves(public.cal_events, timestamptz), public.cal_full(public.cal_events, timestamptz), public.cal_event(uuid, timestamptz),
  public.cal_decide(uuid, int, text, jsonb, timestamptz) to service_role;

-- ---------- single emails ----------
-- One retry rule for every email we send: five tries, with these waits in between, about 31 hours in all.
-- 'sending' means Brevo never answered. Ten minutes later we ask once more with the same key, which doesn't count as a try.
-- Still nothing: that try is used up, and its wait starts. After the fifth try there's no wait, it closes.
create or replace function public.mail_due_at(p_status text, p_attempts int, p_asked_again boolean, p_claimed_at timestamptz, p_created_at timestamptz)
returns timestamptz language sql stable set search_path = '' as $$
  select case
    when p_status = 'pending' and p_attempts = 0 then p_created_at
    when p_status = 'sending' and (not p_asked_again or p_attempts >= 5) then p_claimed_at + interval '10 minutes'
    when p_status in ('pending','sending') then p_claimed_at + (array['10 minutes','1 hour','6 hours','24 hours'])[p_attempts]::interval
  end $$;

-- What's due now: the monthly preview first, then the longest overdue, so ones waiting for a later try never block a new one.
create or replace function public.cal_outbox_due(p_limit int, p_now timestamptz default now()) returns setof public.cal_outbox
language sql stable set search_path = '' as $$
  select o.* from public.cal_outbox o, public.mail_due_at(o.status, o.attempts, o.asked_again, o.claimed_at, o.created_at) due
  where due <= p_now order by o.kind = 'preview' desc, due limit p_limit $$;

-- Says which email never got through. No address in it: organizers' details are deleted after 12 months, and this row isn't.
create or replace function public.cal_outbox_failed(o public.cal_outbox, p_now timestamptz) returns void language sql set search_path = '' as $$
  select public.cal_alert('failed:' || o.ref || ':' || public.cal_day(p_now),
    'The ' || case o.kind when 'alert' then 'email about a new event' when 'reminder' then 'reminder' when 'yes' then 'yes to the organizer'
                          when 'no' then 'no to the organizer' else 'preview of the monthly email' end
    || coalesce(' for "' || (select title from public.cal_events where id = o.event_id) || '"', ' for ' || to_char(o.month, 'FMMonth'))
    || ' failed after 5 tries. ' || case o.kind when 'alert' then 'It is saved and waits for you. A reminder with its review link comes 48 hours after it was sent in.'
                                                when 'reminder' then 'Its review link is in the first email about it.'
                                                when 'preview' then 'The monthly email waits for your Send. Its link comes to your phone on Thursday.'
                                                else 'Open its review link and press Send again.' end, p_now) $$;

-- Takes one email for sending, or gives nothing. An email that no longer fits is dropped, so a no can't land after a yes.
-- One that's 'sending' may have gone out already, so it closes as sent. Dropped means they never got it, and it can be queued again.
create or replace function public.cal_outbox_claim(p_id uuid, p_now timestamptz default now()) returns setof public.cal_outbox
language plpgsql set search_path = '' as $$
declare o public.cal_outbox; v_now_is text; v_last boolean;
begin
  select * into o from public.cal_outbox where id = p_id for update;
  if not found or coalesce(public.mail_due_at(o.status, o.attempts, o.asked_again, o.claimed_at, o.created_at) > p_now, true) then return; end if;
  if o.kind = 'preview' then select status into v_now_is from public.cal_issues where month = o.month;
  else select status into v_now_is from public.cal_events where id = o.event_id; end if;
  if not coalesce(v_now_is = any(case o.kind when 'yes' then array['approved'] when 'no' then array['declined']
                                             when 'preview' then array['planned','held'] else array['pending'] end), false) then
    update public.cal_outbox set status = case o.status when 'sending' then 'sent' else 'dropped' end where id = p_id;
    return;
  end if;
  v_last := o.status = 'sending' and not o.asked_again;           -- no answer yet: the one extra ask, same key, same try
  if o.attempts >= 5 and not v_last then
    update public.cal_outbox set status = 'failed' where id = p_id;
    perform public.cal_outbox_failed(o, p_now);
    return;
  end if;
  return query update public.cal_outbox set status = 'sending', claimed_at = p_now, asked_again = v_last,
    attempts = o.attempts + case when v_last then 0 else 1 end where id = p_id returning *;
end $$;

-- What Brevo said: 'sent' or 'refused'. The key changes only after a refusal, because Brevo burns a refused key.
-- When the preview goes out, the month moves along with it. An answer that comes too late changes nothing.
create or replace function public.cal_outbox_done(p_id uuid, p_send_key uuid, p_outcome text, p_now timestamptz default now()) returns text
language plpgsql set search_path = '' as $$
declare o public.cal_outbox;
begin
  select * into o from public.cal_outbox where id = p_id for update;
  if o.status is distinct from 'sending' or o.send_key <> p_send_key then return o.status; end if;
  if p_outcome = 'sent' then
    update public.cal_outbox set status = 'sent', sent_at = p_now where id = p_id;
    update public.cal_issues set previewed_at = p_now, status = case status when 'planned' then 'previewed' else status end
      where o.kind = 'preview' and month = o.month;
    return 'sent';
  end if;
  update public.cal_outbox set status = case when attempts >= 5 then 'failed' else 'pending' end, asked_again = false, send_key = gen_random_uuid()
    where id = p_id returning * into o;
  if o.status = 'failed' then perform public.cal_outbox_failed(o, p_now); end if;
  return o.status;
end $$;

-- "Send again" on the review page. The tries start over.
create or replace function public.cal_outbox_again(p_id uuid) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.cal_outbox set status = 'pending', attempts = 0, asked_again = false, claimed_at = null where id = p_id and status = 'failed';
  return found;
end $$;

revoke all on function public.mail_due_at(text, int, boolean, timestamptz, timestamptz), public.cal_outbox_due(int, timestamptz),
  public.cal_outbox_failed(public.cal_outbox, timestamptz), public.cal_outbox_claim(uuid, timestamptz),
  public.cal_outbox_done(uuid, uuid, text, timestamptz), public.cal_outbox_again(uuid) from public, anon, authenticated;
grant execute on function public.mail_due_at(text, int, boolean, timestamptz, timestamptz), public.cal_outbox_due(int, timestamptz),
  public.cal_outbox_failed(public.cal_outbox, timestamptz), public.cal_outbox_claim(uuid, timestamptz),
  public.cal_outbox_done(uuid, uuid, text, timestamptz), public.cal_outbox_again(uuid) to service_role;

-- ---------- sign-up emails: the guide, and "Confirm your email" ----------
create index if not exists cap_signups_email_idx on public.cap_signups (lower(email));

-- ada+1@ is ada@. Gmail also ignores dots, and its two names are one: a.da@googlemail.com is ada@gmail.com
create or replace function public.guide_person(p_email text) returns text language sql immutable set search_path = '' as $$
  select case when plain ~ '@(gmail|googlemail)\.com$' then replace(split_part(plain, '@', 1), '.', '') || '@gmail.com' else plain end
  from (select regexp_replace(lower(p_email), '\+[^@]*@', '@') as plain) p $$;

-- Has this person had 3 emails from us today?
create or replace function public.guide_day_full(r public.cap_signups, p_now timestamptz) returns boolean language sql stable set search_path = '' as $$
  select count(*) >= 3 from public.cap_signups c
  where c.site = r.site and c.id <> r.id and c.guide_claimed_at > p_now - interval '24 hours' and public.guide_person(c.email) = public.guide_person(r.email) $$;

-- What's due now, longest overdue first. People who had their 3 for today are left out, so they can't block the rest.
create or replace function public.guide_due(p_limit int, p_now timestamptz default now()) returns setof public.cap_signups
language sql stable set search_path = '' as $$
  select r.* from public.cap_signups r,
    public.mail_due_at(r.guide_status, r.guide_attempts, r.guide_asked_again, r.guide_claimed_at, r.created_at) due
  where r.guide_status in ('pending','sending') and r.unsubscribed_at is null and due <= p_now and not public.guide_day_full(r, p_now)
  order by due limit p_limit $$;

create or replace function public.guide_failed(r public.cap_signups, p_now timestamptz) returns void language sql set search_path = '' as $$
  select public.cal_alert('failed:signup:' || r.id || ':' || public.cal_day(p_now),
    'The ' || case r.source when 'free-guide' then 'guide' else 'confirm' end || ' email to ' || r.email
    || ' failed after 5 tries. They signed up on ' || r.page || ' and never got it.', p_now) $$;

-- Takes one email for sending, or gives nothing. Replaces the version in cap_signups: same limits (3 a day per person, 250 a day
-- in total, Brevo's free plan stops at 300), new waits from mail_due_at. Over the person's limit, a guide row closes as before.
-- A confirm row waits for tomorrow, one per person, or they'd get one for every press. If they confirm with another one meanwhile, it closes.
-- One that names our events doesn't make way for one that doesn't: pressing that wouldn't put them on the whole list.
drop function if exists public.guide_claim(uuid);
create or replace function public.guide_claim(p_id uuid, p_now timestamptz default now()) returns setof public.cap_signups
language plpgsql set search_path = '' as $$
declare r public.cap_signups; v_last boolean;
begin
  perform pg_advisory_xact_lock(hashtext('guide_claim'));         -- one claim at a time
  select * into r from public.cap_signups where id = p_id;
  if not found or r.unsubscribed_at is not null
     or coalesce(public.mail_due_at(r.guide_status, r.guide_attempts, r.guide_asked_again, r.guide_claimed_at, r.created_at) > p_now, true) then
    return;
  end if;
  if r.source <> 'free-guide' and exists (select 1 from public.cap_signups c where c.site = r.site and c.id <> r.id and lower(c.email) = lower(r.email)
       and c.consent_version = r.consent_version and c.unsubscribed_at is null and c.doi_confirmed_at > r.created_at) then
    update public.cap_signups set guide_status = 'none' where id = p_id;
    return;
  end if;
  v_last := r.guide_status = 'sending' and not r.guide_asked_again;   -- no answer yet: the one extra ask, same key, same try
  if not v_last then
    if r.guide_attempts >= 5 then
      update public.cap_signups set guide_status = 'failed' where id = p_id;
      perform public.guide_failed(r, p_now);
      return;
    end if;
    if public.guide_day_full(r, p_now) then
      update public.cap_signups set guide_status = 'none' where id = p_id
        and (source = 'free-guide' or exists (select 1 from public.cap_signups c
             where c.site = r.site and c.id <> r.id and c.source <> 'free-guide' and c.guide_status = 'pending' and c.unsubscribed_at is null
               and (public.cal_names_invites(c.consent_version) or not public.cal_names_invites(r.consent_version))
               and public.guide_person(c.email) = public.guide_person(r.email)));
      return;
    end if;
    if (select count(*) from public.cap_signups c where c.id <> r.id and c.guide_claimed_at > p_now - interval '24 hours') >= 250 then return; end if;
  end if;
  return query update public.cap_signups set guide_status = 'sending', guide_claimed_at = p_now, guide_asked_again = v_last,
    guide_attempts = r.guide_attempts + case when v_last then 0 else 1 end where id = p_id returning *;
end $$;

-- What Brevo said: 'sent' or 'refused'. Same rules as cal_outbox_done.
create or replace function public.guide_done(p_id uuid, p_send_key uuid, p_outcome text, p_message_id text default null, p_now timestamptz default now())
returns text language plpgsql set search_path = '' as $$
declare r public.cap_signups;
begin
  select * into r from public.cap_signups where id = p_id for update;
  if r.guide_status is distinct from 'sending' or r.guide_send_key <> p_send_key then return r.guide_status; end if;
  if p_outcome = 'sent' then
    update public.cap_signups set guide_status = 'sent', guide_sent_at = p_now, guide_message_id = p_message_id where id = p_id;
    return 'sent';
  end if;
  update public.cap_signups set guide_status = case when guide_attempts >= 5 then 'failed' else 'pending' end, guide_asked_again = false,
    guide_send_key = gen_random_uuid() where id = p_id returning * into r;
  if r.guide_status = 'failed' then perform public.guide_failed(r, p_now); end if;
  return r.guide_status;
end $$;

-- ---------- confirming and unsubscribing ----------
-- Both take the contact list's address lock first, so the two never cross.

-- Does this wording name Gas Noir's events? The calendar's does, and so do the boxes on /list/ and /rsvp/.
-- Older wording says "news" or "event updates": not until the lawyer answers.
create or replace function public.cal_names_invites(p_version text) returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_version in ('gnd-events-2027-01-v1-draft', 'gnd-join-2027-01-v1-draft', 'gnd-rsvp-2027-01-v1-draft'), false) $$;

-- They pressed the button. It counts only for a sign-up made after they last left, on either side. An old link changes nothing.
-- Neither does any link of somebody who marked us as spam, or whose address bounced: we can't send to them, and the page says so.
create or replace function public.guide_confirm(p_token uuid, p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare r public.cap_signups; v_state text;
begin
  select * into r from public.cap_signups where guide_token = p_token;
  if not found then return '{"state":"unknown","row":null}'; end if;
  perform pg_advisory_xact_lock(hashtext('net_addr:' || lower(r.email)));
  select * into r from public.cap_signups where id = r.id for update;
  if exists (select 1 from public.net_suppressions where channel = 'email' and addr = lower(r.email) and reason <> 'unsubscribed') then v_state := 'blocked';
  elsif r.unsubscribed_at is not null or r.created_at <= public.net_last_opt_out(r.email) then v_state := 'old';
  elsif r.doi_confirmed_at is not null then v_state := 'already';
  else
    v_state := 'confirmed';
    update public.cap_signups set doi_confirmed_at = p_now, sync_status = 'pending' where id = r.id returning * into r;
    perform public.net_lift_unsubscribe(r.email, r.created_at);
  end if;
  return jsonb_build_object('state', v_state, 'row', to_jsonb(r));
end $$;

-- They left, at p_at by Brevo's clock. Marks every sign-up made before that, confirmed or not. A newer confirmed one means
-- they came back since: then the never-again list stays out of it, and the old rows are held so the retry doesn't block them in Brevo.
-- After a spam complaint or a bounce nothing counts as coming back, and the never-again list already says why.
create or replace function public.guide_unsubscribe(p_email text, p_at timestamptz default null, p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare v_email text := lower(btrim(p_email)); v_at timestamptz := least(coalesce(p_at, p_now), p_now); v_never boolean; v_newer boolean; v_invites boolean;
begin
  perform pg_advisory_xact_lock(hashtext('net_addr:' || v_email));
  v_never := exists (select 1 from public.net_suppressions where channel = 'email' and addr = v_email and reason <> 'unsubscribed');
  update public.cap_signups set unsubscribed_at = v_at
    where site = 'gasnoir.digital' and lower(email) = v_email and unsubscribed_at is null and (v_never or created_at < v_at);
  if v_never then return '{"newer":false}'; end if;
  select count(*) > 0, coalesce(bool_or(public.cal_names_invites(consent_version)), false) into v_newer, v_invites from public.cap_signups
    where site = 'gasnoir.digital' and lower(email) = v_email and unsubscribed_at is null and doi_confirmed_at is not null;
  if not v_newer then
    perform public.net_opt_out(v_email, v_at, 'gasnoir.digital email');
    return '{"newer":false}';
  end if;
  update public.cap_signups set sync_status = 'held'
    where site = 'gasnoir.digital' and lower(email) = v_email and unsubscribed_at is not null and doi_confirmed_at is not null and sync_status in ('synced','pending');
  if not v_invites then                                           -- the invite label came from a sign-up they've left
    update public.net_contacts set tags = array_remove(tags, 'gasnoir-list-email'), used_form = true, updated_at = now() where email = v_email;
  end if;
  return '{"newer":true}';
end $$;

revoke all on function public.guide_person(text), public.guide_day_full(public.cap_signups, timestamptz), public.guide_due(int, timestamptz),
  public.guide_failed(public.cap_signups, timestamptz), public.guide_claim(uuid, timestamptz), public.guide_done(uuid, uuid, text, text, timestamptz),
  public.guide_confirm(uuid, timestamptz), public.guide_unsubscribe(text, timestamptz, timestamptz), public.cal_names_invites(text) from public, anon, authenticated;
grant execute on function public.guide_person(text), public.guide_day_full(public.cap_signups, timestamptz), public.guide_due(int, timestamptz),
  public.guide_failed(public.cap_signups, timestamptz), public.guide_claim(uuid, timestamptz), public.guide_done(uuid, uuid, text, text, timestamptz),
  public.guide_confirm(uuid, timestamptz), public.guide_unsubscribe(text, timestamptz, timestamptz), public.cal_names_invites(text) to service_role;

-- ---------- the monthly email ----------
-- The row for the month we're busy with. At preview time it makes the row and queues the preview together.
-- After the 8th it only gives a month that isn't finished yet, so it can be closed.
create or replace function public.cal_issue_plan(p_now timestamptz default now()) returns setof public.cal_issues
language plpgsql set search_path = '' as $$
declare m date := public.cal_month_now(p_now); v_open boolean := p_now < (public.cal_month_dates(m)).skip;
begin
  if v_open then
    insert into public.cal_issues (month, created_at) values (m, p_now) on conflict do nothing;
    if found then
      insert into public.cal_outbox (ref, kind, month, created_at) values ('preview:' || to_char(m, 'YYYY-MM'), 'preview', m, p_now);
    end if;
  end if;
  return query select * from public.cal_issues where month = m and (v_open or status not in ('sent','skipped'));
end $$;

-- One run at a time holds a month, for 10 minutes. After a refused try nobody gets it until that try's wait is over.
create or replace function public.cal_issue_claim(p_month date, p_now timestamptz default now()) returns setof public.cal_issues
language sql set search_path = '' as $$
  update public.cal_issues set claim_key = gen_random_uuid(), claimed_at = p_now
  where month = p_month and (claimed_at is null or claimed_at <= p_now - interval '10 minutes')
    and (status <> 'sending' or attempts = 0 or coalesce(public.mail_due_at('pending', attempts, false, tried_at, null) <= p_now, true))
  returning * $$;

-- What a run may write down about its month. Fields that aren't there stay as they are. One campaign per month: once its number is saved,
-- another one or none is refused, and nothing that came with it is saved. False means refused.
create or replace function public.cal_issue_save(p_month date, p_set jsonb, p_now timestamptz) returns boolean
language plpgsql set search_path = '' as $$
declare n public.cal_issues;
begin
  select (jsonb_populate_record(i, p_set)).* into n from public.cal_issues i where month = p_month;
  update public.cal_issues set hold_reason = n.hold_reason, campaign_id = n.campaign_id,
    tried_at = case when n.attempts > attempts then p_now else tried_at end, attempts = n.attempts, asked_again = n.asked_again,
    event_ids = n.event_ids, recipients = n.recipients
  where month = p_month and (campaign_id is null or campaign_id = n.campaign_id);
  return found;
end $$;

-- Saves that without moving the month. False: another run holds the month now, or that's not its campaign, so stop.
create or replace function public.cal_issue_note(p_month date, p_claim uuid, p_set jsonb, p_now timestamptz default now()) returns boolean
language plpgsql set search_path = '' as $$
begin
  perform 1 from public.cal_issues where month = p_month and claim_key = p_claim for update;
  if not found then return false; end if;
  return public.cal_issue_save(p_month, p_set, p_now);
end $$;

-- Events for the month's email: approved, starting that month, not over. Ours first, then by date.
create or replace function public.cal_issue_events(p_month date, p_now timestamptz default now()) returns setof jsonb
language sql stable set search_path = '' as $$
  select public.cal_full(e, p_now) from public.cal_events e
  where e.status = 'approved' and date_trunc('month', public.cal_day(e.starts_at)::timestamp) = p_month and public.cal_over_at(e) > p_now
  order by e.is_ours desc, e.starts_at, e.title $$;

-- Every move the spec allows, and when. Anything else gives null and changes nothing. Without a claim only Jerome's buttons work.
-- The automatic send has all its rules here, so no mistake in the function can skip one: Thursday 10 AM, a preview at least
-- 24 hours old, 8 events, and never the first one ever.
create or replace function public.cal_issue_move(p_month date, p_to text, p_claim uuid default null, p_set jsonb default '{}', p_now timestamptz default now())
returns jsonb language plpgsql set search_path = '' as $$
declare r public.cal_issues; d record; v_ok boolean;
begin
  select * into d from public.cal_month_dates(p_month);
  select * into r from public.cal_issues where month = p_month for update;
  if not found or (case when p_claim is null then p_to not in ('approved','stopped') else r.claim_key is distinct from p_claim end) then return null; end if;
  v_ok := case p_to
    when 'previewed' then r.status = 'planned'
    when 'approved'  then r.status in ('previewed','held','stopped') or (r.status = 'failed' and r.hold_reason = 'brevo')
    when 'stopped'   then r.status in ('previewed','approved','held','failed')
    when 'held'      then r.status = 'sending' or (r.status in ('planned','previewed') and p_now >= d.send)
    when 'sending'   then (select email_on from public.cal_state) and p_now >= d.send and p_now < d.skip
      and (r.status = 'approved' or (r.status = 'previewed' and r.previewed_at <= p_now - interval '24 hours'
           and exists (select 1 from public.cal_issues where status = 'sent')
           and (select count(*) from public.cal_issue_events(p_month, p_now)) >= 8))
    when 'sent'      then r.status in ('sending','failed')
    when 'failed'    then r.status = 'sending'
    when 'skipped'   then p_now >= d.skip and r.status not in ('sent','skipped')
      and not (r.status = 'sending' and r.campaign_id is not null)          -- Brevo may still be sending it
  end;
  if not coalesce(v_ok, false) then return null; end if;
  if not public.cal_issue_save(p_month, p_set, p_now) then return null; end if;
  update public.cal_issues set status = p_to,
    hold_reason  = case when p_to in ('held','failed') then hold_reason end,
    previewed_at = case when p_to = 'previewed' then p_now else previewed_at end,
    decided_at   = case when p_to in ('approved','stopped') then p_now else decided_at end,
    sent_at      = case when p_to = 'sent' then p_now end,
    attempts     = case when p_to = 'approved' then 0 else attempts end,                -- his yes starts the tries over
    asked_again  = asked_again and p_to <> 'approved'
  where month = p_month returning * into r;
  return to_jsonb(r);
end $$;

-- Opens the calendar, once the first email has passed its checks. Only for the run that's sending it.
create or replace function public.cal_open(p_month date, p_claim uuid) returns boolean language plpgsql set search_path = '' as $$
begin
  update public.cal_state set is_open = true where exists (select 1 from public.cal_issues where month = p_month and status = 'sending' and claim_key = p_claim);
  return found;
end $$;

revoke all on function public.cal_issue_plan(timestamptz), public.cal_issue_claim(date, timestamptz), public.cal_issue_save(date, jsonb, timestamptz),
  public.cal_issue_note(date, uuid, jsonb, timestamptz), public.cal_issue_events(date, timestamptz),
  public.cal_issue_move(date, text, uuid, jsonb, timestamptz), public.cal_open(date, uuid) from public, anon, authenticated;
grant execute on function public.cal_issue_plan(timestamptz), public.cal_issue_claim(date, timestamptz), public.cal_issue_save(date, jsonb, timestamptz),
  public.cal_issue_note(date, uuid, jsonb, timestamptz), public.cal_issue_events(date, timestamptz),
  public.cal_issue_move(date, text, uuid, jsonb, timestamptz), public.cal_open(date, uuid) to service_role;

-- ---------- the contact list ----------
-- Puts one confirmed sign-up or approved organizer on the contact list and stamps it, in one step. Each is used once,
-- so somebody Jerome removed doesn't come back. The label for invites comes only from wording that names them.
create or replace function public.cal_contact_add(p_kind text, p_id uuid, p_now timestamptz default now()) returns boolean
language plpgsql set search_path = '' as $$
declare v_email text; v_name text; v_first text; v_tags text[]; v_id uuid;
begin
  if p_kind = 'signup' then select lower(email) into v_email from public.cap_signups where id = p_id;
  else select lower(organizer_email) into v_email from public.cal_events where id = p_id; end if;
  perform pg_advisory_xact_lock(hashtext('net_addr:' || v_email));                     -- same lock as leaving and coming back
  if p_kind = 'signup' then
    update public.cap_signups set contact_added_at = p_now
      where id = p_id and site = 'gasnoir.digital' and doi_confirmed_at is not null and unsubscribed_at is null and contact_added_at is null
      returning first_name, first_name, array['events-calendar'] || case when public.cal_names_invites(consent_version) then 'gasnoir-list-email' end
      into v_name, v_first, v_tags;
  else                                                            -- no first name: this one is often the name of a group
    update public.cal_events set contact_added_at = p_now where id = p_id and status = 'approved' and contact_added_at is null
      returning organizer_name, array['organizer'] into v_name, v_tags;
  end if;
  if not found then return false; end if;
  v_tags := array_remove(v_tags, null);
  v_id := (public.net_upsert_contact(jsonb_build_object('full_name', coalesce(v_name, left(v_email, 200)), 'first_name', v_first, 'email', v_email,
             'tags', to_jsonb(v_tags), 'source', 'website'))->>'id')::uuid;
  update public.net_contacts set used_form = true,                -- from now on only their own choices count
    tags = case when 'gasnoir-list-email' = any(v_tags) then array_remove(tags, 'email-unconfirmed') else tags end where id = v_id;
  return true;
end $$;

-- Everyone new since last time, one by one, so one bad row can't stop the rest.
create or replace function public.cal_contacts_add(p_limit int, p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare x record; v_added int := 0; v_failed int := 0;
begin
  for x in
    select 'signup' as kind, id, created_at from public.cap_signups
      where site = 'gasnoir.digital' and doi_confirmed_at is not null and unsubscribed_at is null and contact_added_at is null
    union all select 'event', id, created_at from public.cal_events where status = 'approved' and contact_added_at is null
    order by created_at limit p_limit
  loop
    begin
      if public.cal_contact_add(x.kind, x.id, p_now) then v_added := v_added + 1; end if;
    exception when others then v_failed := v_failed + 1;
    end;
  end loop;
  return jsonb_build_object('added', v_added, 'failed', v_failed);
end $$;

-- People who left on the contact list's side, marked us as spam or bounced: marks their sign-ups here, with the time it happened,
-- and gives back the addresses to block in Brevo. Somebody who came back after they left isn't in it. If we only heard late that
-- they had left, that notice is undone, or they'd miss the invites they asked for.
create or replace function public.cal_mirror_optouts(p_now timestamptz default now()) returns setof text
language plpgsql set search_path = '' as $$
declare s record;
begin
  for s in select n.addr, n.at from public.net_suppressions n where n.channel = 'email' and n.reason = 'unsubscribed' and n.at <= p_now
           and exists (select 1 from public.cap_signups c where c.site = 'gasnoir.digital' and lower(c.email) = n.addr
                       and c.unsubscribed_at is null and c.doi_confirmed_at is not null and c.created_at > n.at)
  loop
    perform public.guide_unsubscribe(s.addr, s.at, p_now);        -- the older sign-ups, and the invite label if only the guide brought them back
    delete from public.net_suppressions where channel = 'email' and addr = s.addr and reason = 'unsubscribed' and at = s.at;
    if found then update public.net_contacts set email_status = 'ok', updated_at = now() where email = s.addr and email_status = 'unsubscribed'; end if;
  end loop;
  for s in select n.addr, min(n.at) as at, bool_or(n.reason <> 'unsubscribed') as never from public.net_suppressions n where n.channel = 'email' and n.at <= p_now
           and exists (select 1 from public.cap_signups c where c.site = 'gasnoir.digital' and lower(c.email) = n.addr
                       and c.unsubscribed_at is null and (c.created_at < n.at or n.reason <> 'unsubscribed')) group by n.addr
  loop
    update public.cap_signups set unsubscribed_at = s.at
      where site = 'gasnoir.digital' and lower(email) = s.addr and unsubscribed_at is null and (s.never or created_at < s.at);
    return next s.addr;
  end loop;
end $$;

-- Deletes the contact and stamps everything still waiting under that address, so no old sign-up or event brings them back.
-- It doesn't stop the monthly email and writes no never-again row. That's guide_unsubscribe, and the runbook runs that one first.
create or replace function public.net_remove_contact(p_email text) returns jsonb language plpgsql set search_path = '' as $$
declare v_email text := lower(btrim(p_email)); v_contact int; v_signups int; v_events int;
begin
  perform pg_advisory_xact_lock(hashtext('net_addr:' || v_email));
  delete from public.net_contacts where email = v_email;
  get diagnostics v_contact = row_count;
  update public.cap_signups set contact_added_at = now() where lower(email) = v_email and contact_added_at is null;
  get diagnostics v_signups = row_count;
  update public.cal_events set contact_added_at = now() where lower(organizer_email) = v_email and contact_added_at is null;
  get diagnostics v_events = row_count;
  return jsonb_build_object('contact', v_contact, 'signups', v_signups, 'events', v_events);
end $$;

revoke all on function public.cal_contact_add(text, uuid, timestamptz), public.cal_contacts_add(int, timestamptz), public.cal_mirror_optouts(timestamptz),
  public.net_remove_contact(text) from public, anon, authenticated;
grant execute on function public.cal_contact_add(text, uuid, timestamptz), public.cal_contacts_add(int, timestamptz), public.cal_mirror_optouts(timestamptz),
  public.net_remove_contact(text) to service_role;

-- ---------- every 15 minutes, and once a day ----------
-- Starts a run: notes the time, gives back the switches, and says if today's clean-up is still to do.
create or replace function public.cal_tick_begin(p_now timestamptz default now()) returns jsonb language plpgsql set search_path = '' as $$
declare s public.cal_state;
begin
  select * into s from public.cal_state for update;
  update public.cal_state set last_tick_at = p_now, last_cleanup_on = public.cal_day(p_now) where s.id;
  return jsonb_build_object('clean', s.last_cleanup_on is distinct from public.cal_day(p_now),
    'state', jsonb_build_object('confirm_on', s.confirm_on, 'submit_on', s.submit_on, 'is_open', s.is_open, 'email_on', s.email_on));
end $$;

-- Closes events nobody decided on before they were over. Queues one reminder for the ones waiting more than 48 hours.
create or replace function public.cal_expire(p_now timestamptz default now()) returns int language plpgsql set search_path = '' as $$
declare v_expired int;
begin
  update public.cal_events e set status = 'expired', rev = rev + 1, decided_at = p_now where status = 'pending' and public.cal_over_at(e) <= p_now;
  get diagnostics v_expired = row_count;
  insert into public.cal_outbox (ref, kind, event_id, created_at)
    select 'reminder:' || id, 'reminder', id, p_now from public.cal_events where status = 'pending' and created_at <= p_now - interval '48 hours'
    on conflict (ref) do nothing;
  return v_expired;
end $$;

-- Where storage isn't what it should be. The public copy is there only for an approved or cancelled event.
create or replace function public.cal_flyers_due(p_limit int) returns table (id uuid, flyer_path text, flyer_public text, wanted text, flyer_trash text[])
language sql stable set search_path = '' as $$
  select e.id, e.flyer_path, e.flyer_public, w.wanted, e.flyer_trash
  from public.cal_events e, lateral (select case when e.status in ('approved','cancelled') then e.flyer_path end as wanted) w
  where w.wanted is distinct from e.flyer_public or e.flyer_trash <> '{}'
  order by e.decided_at limit p_limit $$;

-- Saves what's really in storage now: the public copy (or null), and which replaced files are gone. A file replaced in the meantime stays listed.
create or replace function public.cal_flyer_done(p_id uuid, p_public text, p_gone text[] default '{}') returns void
language sql set search_path = '' as $$
  update public.cal_events set flyer_public = p_public, flyer_trash = array(select f from unnest(flyer_trash) f where f <> all(p_gone)) where id = p_id $$;

-- Declined, taken down or expired for 90 days. Their files go first, then cal_cleanup.
create or replace function public.cal_cleanup_due(p_now timestamptz default now()) returns table (id uuid, flyer_path text, flyer_public text, flyer_trash text[])
language sql stable set search_path = '' as $$
  select e.id, e.flyer_path, e.flyer_public, e.flyer_trash from public.cal_events e
  where e.status in ('declined','removed','expired') and e.decided_at <= p_now - interval '90 days' $$;

-- Deletes those events, once their files are gone, with their help request. Twelve months after any other event, clears the
-- organizer's name and email and deletes the help request that copied them. The contact list's people aren't touched, only
-- Brevo's reports on emails that aren't a blast: they hold addresses, and nothing else clears them out between blasts.
create or replace function public.cal_cleanup(p_gone uuid[], p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare v_events uuid[]; v_scrubbed uuid[]; v_helps int;
begin
  with x as (delete from public.cal_events where id = any(p_gone) and id in (select d.id from public.cal_cleanup_due(p_now) d) returning id)
    select coalesce(array_agg(id), '{}') into v_events from x;
  with x as (update public.cal_events e set organizer_name = null, organizer_email = null
             where organizer_email is not null and public.cal_over_at(e) <= p_now - interval '12 months' returning id)
    select coalesce(array_agg(id), '{}') into v_scrubbed from x;
  delete from public.gnd_site_requests where id in (select md5('cal-help:' || x)::uuid from unnest(v_events || v_scrubbed) x);
  get diagnostics v_helps = row_count;
  perform public.net_purge_pending();
  return jsonb_build_object('events', cardinality(v_events), 'scrubbed', cardinality(v_scrubbed), 'helps', v_helps);
end $$;
-- What net_purge_pending needs. The webhook that fills that table writes to it as the same role.
grant select, insert, delete on public.net_pending_events to service_role;
grant select on public.net_sends to service_role;

revoke all on function public.cal_tick_begin(timestamptz), public.cal_expire(timestamptz), public.cal_flyers_due(int), public.cal_flyer_done(uuid, text, text[]),
  public.cal_cleanup_due(timestamptz), public.cal_cleanup(uuid[], timestamptz) from public, anon, authenticated;
grant execute on function public.cal_tick_begin(timestamptz), public.cal_expire(timestamptz), public.cal_flyers_due(int), public.cal_flyer_done(uuid, text, text[]),
  public.cal_cleanup_due(timestamptz), public.cal_cleanup(uuid[], timestamptz) to service_role;

-- ---------- what the page reads ----------
-- The one way the page reads events: approved and cancelled ones that aren't over, public details only. Days are Toronto days,
-- p_to not included, 100 at most. While the calendar is closed it gives only the event asked for by its share link.
create or replace function public.cal_list(p_from date, p_to date, p_slug text default null, p_now timestamptz default now()) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('open', s.is_open, 'events', coalesce((
    select jsonb_agg(public.cal_public(e) order by e.is_ours desc, e.starts_at, e.title) from public.cal_events e
    where e.status in ('approved','cancelled') and public.cal_over_at(e) > p_now
      and (e.slug = p_slug or (s.is_open and public.cal_day(e.starts_at) >= p_from and public.cal_day(e.starts_at) < least(p_to, p_from + 100)))
  ), '[]')) from public.cal_state s $$;

-- Adds one to today's total. Anyone can call this, so it only takes known kinds and events that are really on the page,
-- and it has no p_now: nobody can write to another day.
create or replace function public.cal_count(p_kind text, p_event uuid default null) returns void
language sql security definer set search_path = '' as $$
  insert into public.cal_counts as c (day, kind, event_id, n)
  select public.cal_day(now()), p_kind, case when p_kind like 'view%' then '00000000-0000-0000-0000-000000000000' else p_event end, 1
  where p_kind in ('view_creative','view_culture')
     or (p_kind in ('ticket','share','calendar','ours') and exists (select 1 from public.cal_events e
         where e.id = p_event and e.status in ('approved','cancelled') and public.cal_over_at(e) > now()))
  on conflict (day, kind, event_id) do update set n = c.n + 1 $$;

-- The last 30 days in numbers, for Jerome's Tuesday preview. People are different addresses, not rows.
create or replace function public.cal_numbers(p_now timestamptz default now()) returns jsonb language sql stable set search_path = '' as $$
  with people as (select min(doi_confirmed_at) as since from public.cap_signups
                  where site = 'gasnoir.digital' and doi_confirmed_at is not null and unsubscribed_at is null
                    and lower(email) not in (select addr from public.net_suppressions where channel = 'email')   -- bounced or spam: Brevo leaves them out too
                  group by lower(email)),
       d as (select p_now - interval '30 days' as since)
  select jsonb_build_object(
    'people',     (select count(*) from people),
    'new_people', (select count(*) from people, d where people.since > d.since),
    'submitted',  (select count(*) from public.cal_events e, d where e.created_at > d.since),
    'approved',   (select count(*) from public.cal_events e, d where e.status = 'approved' and e.decided_at > d.since),
    'waiting',    (select count(*) from public.cal_events where status = 'pending'),
    'help',       (select count(*) from public.cal_events e, d where e.help_wanted <> '{}' and e.created_at > d.since),
    'counts',     (select coalesce(jsonb_object_agg(kind, n), '{}') from (select c.kind, sum(c.n) as n from public.cal_counts c
                   where c.day > public.cal_day(p_now) - 30 group by c.kind) k),
    'state',      (select jsonb_build_object('confirm_on', confirm_on, 'submit_on', submit_on, 'is_open', is_open, 'email_on', email_on) from public.cal_state)) $$;

revoke all on function public.cal_list(date, date, text, timestamptz), public.cal_count(text, uuid), public.cal_numbers(timestamptz) from public, anon, authenticated;
grant execute on function public.cal_list(date, date, text, timestamptz), public.cal_count(text, uuid) to anon, authenticated, service_role;
grant execute on function public.cal_numbers(timestamptz) to service_role;

-- ---------- the watcher and the health check ----------
-- The month whose email should have been dealt with by now (Thursday noon) and isn't. Null when all is well.
create or replace function public.cal_month_late(p_now timestamptz) returns date language sql stable set search_path = '' as $$
  select m from public.cal_month_now(p_now) m cross join public.cal_month_dates(m) d left join public.cal_issues i on i.month = m
  where p_now >= d.send + interval '2 hours' and case when i.month is null then p_now < d.skip else i.status not in ('sent','stopped','skipped') end $$;

-- Runs hourly from the database itself, so it still works when the scheduler or the function doesn't. One alert a day for each problem.
-- The first comes at once. Its day starts at 9 AM, so the next ones don't go off just after midnight. Before the first run ever there's nothing to watch.
create or replace function public.cal_watch(p_now timestamptz default now()) returns void language plpgsql set search_path = '' as $$
declare s public.cal_state; i public.cal_issues; m date := public.cal_month_late(p_now); v_day date := public.cal_day(p_now - interval '9 hours');
begin
  select * into s from public.cal_state;
  if s.last_tick_at is null then return; end if;
  if s.last_tick_at < p_now - interval '1 hour' then              -- this is why the month is late too, so one alert is enough
    perform public.cal_alert('tick:' || v_day, 'The events calendar stopped running. The last run was '
      || to_char(s.last_tick_at at time zone 'America/Toronto', 'FMMonth FMDD at FMHH12:MI AM') || '. No emails go out until it runs again.', p_now);
  elsif m is not null then
    select * into i from public.cal_issues where month = m;
    perform public.cal_alert('month:' || v_day, 'The monthly events email for ' || to_char(m, 'FMMonth') || case
      when p_now >= (public.cal_month_dates(m)).skip and i.status <> 'sending' then ' didn''t finish in time, so this month is closed. Nothing to press.'
        || case when i.campaign_id is null then '' else ' Some people may have it.' end
      else ' isn''t out yet. It''s ' || coalesce(i.status, 'missing') || '. ' || case
        when i.status = 'sending' and s.email_on then 'Brevo hasn''t finished it. Nothing to press, we keep asking.'
        when i.hold_reason = 'stopped_there' then 'Brevo stopped it, so some people may not have it yet. Open Brevo, find "GND events ' || to_char(m, 'YYYY-MM')
          || '" under suspended campaigns, and press Resume. It then only goes to people who didn''t get it. The review page notices by itself. If Brevo won''t resume it, press Stop on the review page.'
        when i.hold_reason = 'gone' then 'It was deleted inside Brevo, so nobody can say who got it, and we don''t send another one. Press Stop on the review page to end these alerts.'
        when not s.email_on then 'Its switch is off, so it only goes out if Brevo has it already.'
        else 'Send it or stop it from the review link in the preview email.' end end, p_now);
  end if;
end $$;

-- Four numbers for the daily health check on Jerome's Mac. Same token as gnd_requests_feed. Failed emails count for a week.
create or replace function public.cal_feed(p_token text, p_now timestamptz default now()) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_token is null or not exists (select 1 from public.ops_tokens where name = 'gnd_request_alert' and revoked_at is null
                                    and token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')) then
    raise exception 'unauthorized' using errcode = '28000';
  end if;
  return jsonb_build_object(
    'tick_minutes',  (select floor(extract(epoch from p_now - last_tick_at) / 60)::int from public.cal_state),
    'waiting_48h',   (select count(*) from public.cal_events where status = 'pending' and created_at <= p_now - interval '48 hours'),
    'failed_emails', (select count(*) from public.cal_outbox where status = 'failed' and claimed_at > p_now - interval '7 days')
                   + (select count(*) from public.cap_signups where guide_status = 'failed' and guide_claimed_at > p_now - interval '7 days'),
    'month_late',    public.cal_month_late(p_now) is not null);
end $$;

revoke all on function public.cal_month_late(timestamptz), public.cal_watch(timestamptz), public.cal_feed(text, timestamptz) from public, anon, authenticated;
grant execute on function public.cal_month_late(timestamptz), public.cal_watch(timestamptz) to service_role;
grant execute on function public.cal_feed(text, timestamptz) to anon, authenticated, service_role;
