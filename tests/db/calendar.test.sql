-- Calendar database rules. Runs as service_role, so it also proves the functions have the rights they need.
-- Each block is undone at the end, so none depends on another. D and F numbers are the tests in the spec.
\set ON_ERROR_STOP on
set timezone = 'UTC';
set role service_role;

-- ---------- D1: tables and rights ----------
begin;
do $$
declare t text; f record; open_to_all text[] := array['cal_list','cal_count','cal_feed'];
begin
  foreach t in array array['cal_events','cal_issues','cal_outbox','cal_counts','cal_state'] loop
    assert (select relrowsecurity from pg_class where oid = t::regclass), t || ' row security';
    assert not exists (select 1 from pg_policies where tablename = t), t || ' has no policies';
    assert not has_table_privilege('anon', t, 'select,insert,update,delete,truncate,references,trigger'), 'anon ' || t;
    assert not has_table_privilege('authenticated', t, 'select,insert,update,delete,truncate,references,trigger'), 'authenticated ' || t;
  end loop;

  -- every function here is ours alone, except the three the page and the health check call. Covers the ones later tasks add.
  for f in select p.oid, p.proname::text as name, p.prosecdef, p.proconfig from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname ~ '^(cal_|guide_|mail_|net_remove_contact)' loop
    assert has_function_privilege('anon', f.oid, 'execute') = (f.name = any(open_to_all)), 'anon ' || f.name;
    assert has_function_privilege('authenticated', f.oid, 'execute') = (f.name = any(open_to_all)), 'authenticated ' || f.name;
    assert has_function_privilege('service_role', f.oid, 'execute'), 'service_role ' || f.name;
    assert f.prosecdef = (f.name = any(open_to_all)), 'runs as owner: ' || f.name;
    assert f.proconfig = array['search_path=""'], 'search_path ' || f.name;
  end loop;

  assert (select not confirm_on and not submit_on and not is_open and not email_on from cal_state), 'all four switches start off';
  assert (select not public from storage.buckets where id = 'cal-pending'), 'waiting flyers are private';
  assert (select public from storage.buckets where id = 'cal-flyers'), 'approved flyers are public';
end $$;
rollback;

-- ---------- U3, the SQL side: dates ----------
create temp table dates as select (month || '-01')::date as month, closes, preview, send, skip
  from jsonb_to_recordset(:'dates'::jsonb) as x(month text, closes date, preview timestamptz, send timestamptz, skip timestamptz);

begin;
do $$
declare d record;
begin
  assert (select count(*) from dates) = 24, 'two years of dates';
  for d in select * from dates loop
    assert (d.closes, d.preview, d.send, d.skip) = (select x.closes, x.preview, x.send, x.skip from cal_month_dates(d.month) x), 'dates for ' || d.month;
    assert cal_month_now(d.preview) = d.month, 'busy with it from the preview, ' || d.month;
    assert cal_month_now(d.preview - interval '1 second') = d.month - interval '1 month', 'and not a second before, ' || d.month;
    assert cal_month_now(d.skip) = d.month, 'still, on the 8th, ' || d.month;
  end loop;
  assert cal_day('2027-02-01 04:59+00') = '2027-01-31' and cal_day('2027-02-01 05:00+00') = '2027-02-01', 'days turn at midnight in Toronto';
end $$;
rollback;

-- ---------- submitting ----------
-- A good submission, with anything in `extra` laid over it. It comes in on Tue Jan 12, 2027, 10 AM in Toronto.
create function pg_temp.form(extra jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('client_id', gen_random_uuid(), 'title', 'Black Makers Brunch', 'date', '2027-02-07', 'start', '11:00', 'end', '',
    'venue', '', 'area', 'Little Jamaica', 'views', array['creative'], 'price', 'exact', 'amount', '15', 'blurb', '', 'age', 'all', 'ticket_url', '',
    'handle', '', 'name', 'Test Organizer', 'email', 'org@example.test', 'help', '[]'::jsonb, 'permission_text', 'Test wording.',
    'permission_version', 'test', 'src', null) || extra $$;
create function pg_temp.submit(extra jsonb default '{}', at timestamptz default '2027-01-12 15:00+00') returns uuid language sql as $$
  select (public.cal_submit(pg_temp.form(extra), at)->>'id')::uuid $$;

begin;
do $$
declare
  t0 timestamptz := '2027-01-12 15:00+00';
  f jsonb := pg_temp.form(); r jsonb; r2 jsonb; e cal_events; v uuid; bad jsonb;
begin
  assert cal_submit(f, t0) = '{"error":"closed"}', 'closed until submit_on';
  update cal_state set submit_on = true;

  -- D3: the same client_id twice makes one event
  r := cal_submit(f, t0); r2 := cal_submit(f, t0);
  assert r->>'ok' = 'true' and r->>'again' = 'false' and r2 = r || '{"again":true}', 'the same answer twice';
  assert (select count(*) from cal_events) = 1 and (select array_agg(ref) from cal_outbox) = array['alert:' || (r->>'id')], 'one event, one alert';
  update cal_state set submit_on = false;
  assert cal_submit(f, t0) = r2, 'a retry still gets its yes after the form closes';
  update cal_state set submit_on = true;

  -- what gets saved
  select * into e from cal_events where id = (r->>'id')::uuid;
  assert e.status = 'pending' and e.rev = 1 and e.starts_at = '2027-02-07 16:00+00' and e.ends_at is null and e.venue is null and e.created_at = t0, 'saved';
  assert e.price_from = 15 and e.price_exact and not e.is_free and e.in_creative and not e.in_culture, 'price and views';
  assert e.slug ~ '^black-makers-brunch-2027-02-07-[0-9a-f]{4}$', 'slug ' || e.slug;
  v := pg_temp.submit('{"title":"夜市 2","start":"21:00","end":"02:00","price":"free","amount":"9","ours":true,"email":" Org@Example.test "}');
  select * into e from cal_events where id = v;
  assert e.starts_at = '2027-02-08 02:00+00' and e.ends_at = '2027-02-08 07:00+00', 'an end before the start is the next day';
  assert e.is_free and e.price_from is null and not e.is_ours and e.organizer_email = 'org@example.test', 'free has no price, nobody can call their event ours';
  assert e.slug ~ '^2-2027-02-07', 'a title in another script still gets a slug';

  -- U1, the second lock: the table refuses what the function should have caught, and then saves nothing at all
  foreach bad in array array[
    '{"title":"ab"}', '{"area":""}', '{"views":[]}', '{"price":"from","amount":"0"}', '{"price":"exact","amount":""}', '{"ticket_url":"http://x.test"}',
    '{"ticket_url":"javascript:alert(1)"}', '{"handle":"a b"}', '{"age":"21+"}', '{"help":["money"]}', '{"email":"nope"}', '{"date":"soon"}',
    '{"permission_text":null}', '{"src":"<b>"}']::jsonb[] loop
    begin
      perform pg_temp.submit(bad); assert false, 'accepted ' || bad::text;
    exception when check_violation or not_null_violation or invalid_datetime_format then null; end;
  end loop;
  assert (select count(*) from cal_events) = 2 and (select count(*) from cal_outbox) = 2, 'nothing half saved';

  -- help wanted lands where Jerome's phone alert looks
  v := pg_temp.submit('{"help":["flyers","promo"],"email":"help@example.test"}');
  assert (select row(kind, name, email, service, status, created_at) = row('contact'::text, 'Test Organizer'::text, 'help@example.test'::text, 'Event help'::text, 'new'::text, t0)
          and message like 'Wants help with flyers, promo for "Black Makers Brunch" on February 7. https://gasnoir.digital/events/?e=black-makers-brunch-%'
          from gnd_site_requests where id = md5('cal-help:' || v)::uuid), 'help request';
  assert (select count(*) from gnd_site_requests) = 1, 'and only when they asked';

  -- limits: 5 a day per organizer, whatever the capitals, 40 a day in total
  for i in 3..5 loop assert pg_temp.submit('{"email":"ORG@example.test"}') is not null, 'event ' || i; end loop;
  assert cal_submit(pg_temp.form(), t0) = '{"error":"day_limit"}', 'sixth in a day';
  assert cal_submit(pg_temp.form(), t0 + interval '24 hours')->>'ok' = 'true', 'next day is fine';
  delete from cal_events where created_at > t0;
  for i in 1..33 loop perform pg_temp.submit(jsonb_build_object('email', 'p' || i || '@example.test')); end loop;
  assert (select count(*) from cal_events) = 39 and not exists (select 1 from gnd_site_requests where service = 'Events alert'), '39 so far, no alert';
  perform pg_temp.submit('{"email":"last@example.test"}');
  assert (select row(kind, email, name, status) = row('contact'::text, 'jerome.gasnoirdigital@gmail.com'::text, 'Events calendar'::text, 'new'::text)
          from gnd_site_requests where id = md5('cal-alert:full:2027-01-12')::uuid), 'the 40th tells Jerome';
  assert cal_submit(pg_temp.form('{"email":"late@example.test"}'), t0) = '{"error":"full"}', '41st';
  delete from cal_events where organizer_email = 'last@example.test';
  perform pg_temp.submit('{"email":"last@example.test"}');
  assert (select count(*) from gnd_site_requests where service = 'Events alert') = 1, 'one alert a day';
end $$;
rollback;

begin;
do $$
declare v uuid;
begin
  -- the 4 random characters in a slug can repeat. Take 15 of every 16 of them, and new events must still get in
  update cal_state set submit_on = true;
  insert into cal_events (client_id, slug, title, starts_at, area, in_creative, in_culture, is_free, permission_text, permission_version, created_at)
    select gen_random_uuid(), 'black-makers-brunch-2027-02-07-' || lpad(to_hex(n), 4, '0'), 'Taken', '2027-02-07 16:00+00', 'Leslieville', true, false, true,
           'Test wording.', 'test', '2027-01-01' from generate_series(0, 61439) n;
  for i in 1..4 loop
    v := pg_temp.submit();
    assert (select slug from cal_events where id = v) like 'black-makers-brunch-2027-02-07-f%', 'a free slug';
  end loop;
end $$;
rollback;
