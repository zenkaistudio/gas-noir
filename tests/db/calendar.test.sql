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
          and message like 'Wants help with flyers, promo for "Black Makers Brunch" on February 7. Review it from the "New event" email. Its page, once you approve it: https://gasnoir.digital/events/?e=black-makers-brunch-%'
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

-- ---------- deciding ----------
-- Does it the way the review page does: with the rev that's there now. Gives back the result word.
create function pg_temp.act(p uuid, act text, extra jsonb default '{}', at timestamptz default '2027-01-13 15:00+00') returns text language sql as $$
  select public.cal_decide(p, (select rev from public.cal_events where id = p), act, extra, at)->>'result' $$;
create function pg_temp.letter(p_ref text) returns text language sql as $$ select status from public.cal_outbox where ref = p_ref $$;

begin;
do $$
declare
  t1 timestamptz := '2027-01-13 15:00+00';
  v uuid; r jsonb; e cal_events; st text; act text; want text; f jsonb;
  -- the spec's table of moves, plus edit. Anything not here must be refused.
  moves jsonb := '{"pending":{"approve":"approved","decline":"declined","decline_quiet":"declined","edit":"pending"},
    "declined":{"approve":"approved"}, "approved":{"cancel":"cancelled","remove":"removed","edit":"approved"},
    "cancelled":{"approve":"approved","edit":"cancelled"}, "removed":{"approve":"approved"}, "expired":{}}';
begin
  update cal_state set submit_on = true;

  -- D6: every status against every action
  v := pg_temp.submit();
  foreach st in array array['pending','declined','approved','cancelled','removed','expired'] loop
    foreach act in array array['approve','decline','decline_quiet','edit','cancel','remove','nonsense'] loop
      delete from cal_outbox where event_id = v;
      update cal_events set status = st, rev = 7 where id = v;
      want := moves->st->>act;
      r := cal_decide(v, 7, act, '{"reason":"Not a community event."}', t1);
      select * into e from cal_events where id = v;
      if want is null then
        assert r->>'result' = case when st = case act when 'approve' then 'approved' when 'decline' then 'declined' when 'decline_quiet' then 'declined'
                              when 'cancel' then 'cancelled' when 'remove' then 'removed' end then 'already' else 'refused' end, st || ' ' || act || ' gave ' || (r->>'result');
        assert e.status = st and e.rev = 7 and not exists (select 1 from cal_outbox where event_id = v), st || ' ' || act || ' changed something';
      else
        assert r->>'result' = 'ok' and e.status = want and e.rev = 8, st || ' ' || act || ' gave ' || (r->>'result') || ', ' || e.status;
        assert r->'event' = cal_full(e, t1), 'the answer shows the new version';
        assert (select array_agg(kind) from cal_outbox where event_id = v)
               is not distinct from case act when 'approve' then array['yes'] when 'decline' then array['no'] end, st || ' ' || act || ' emails';
      end if;
      assert (select array_agg(k order by k) from jsonb_object_keys(moves->st) k) is not distinct from
             (select array_agg(k order by k) from unnest(cal_moves(jsonb_populate_record(e, jsonb_build_object('status', st)), t1)) k), 'moves shown for ' || st;
    end loop;
  end loop;

  -- two taps, and somebody else's change in between
  v := pg_temp.submit();
  assert cal_decide(v, 1, 'edit', '{"fields":{"venue":"Test Hall"}}', t1)->>'result' = 'ok', 'edit';
  r := cal_decide(v, 1, 'approve', '{}', t1);
  assert r->>'result' = 'changed' and r->'event'->>'venue' = 'Test Hall' and r->'event'->>'status' = 'pending', 'shows the new version, changes nothing';
  assert cal_decide(v, 2, 'approve', '{}', t1)->>'result' = 'ok' and cal_decide(v, 2, 'approve', '{}', t1)->>'result' = 'already', 'second tap';
  assert (select count(*) from cal_outbox where event_id = v and kind = 'yes') = 1, 'one yes';

  -- edits: only what was sent changes, times stay put unless a time was sent
  assert cal_decide(v, 3, 'edit', '{"fields":{"title":"Makers Brunch","end":"14:30","price":"from","ours":true}}', t1)->>'result' = 'ok', 'edit after approving';
  select * into e from cal_events where id = v;
  assert e.title = 'Makers Brunch' and e.starts_at = '2027-02-07 16:00+00' and e.ends_at = '2027-02-07 19:30+00' and e.price_from = 15 and not e.price_exact
     and e.is_ours and e.venue = 'Test Hall' and e.area = 'Little Jamaica' and e.slug like 'black-makers-brunch%', 'edited, same share link';
  assert pg_temp.act(v, 'edit', '{"fields":{"date":"2027-02-14"}}') = 'ok', 'new date';
  select * into e from cal_events where id = v;
  assert e.starts_at = '2027-02-14 16:00+00' and e.ends_at = '2027-02-14 19:30+00' and e.is_ours, 'both ends move together';
  foreach f in array array['{"title":""}', '{"venue":"","area":""}', '{"views":[]}', '{"price":"from","amount":"-1"}', '{"amount":"lots"}', '{"date":"soon"}',
                           '{"ticket_url":"http://x.test"}', '{"ours":"maybe"}']::jsonb[] loop
    assert pg_temp.act(v, 'edit', jsonb_build_object('fields', f)) = 'fields', 'accepted ' || f;
  end loop;
  assert pg_temp.act(v, 'edit', '{"flyer_path":"../secret.jpg"}') = 'fields', 'odd file name';
  assert (select rev from cal_events where id = v) = 5, 'a refused edit changes nothing';

  -- a decline without a reason isn't a decline with one
  v := pg_temp.submit();
  assert pg_temp.act(v, 'decline', '{"reason":" "}') = 'fields' and pg_temp.act(v, 'decline', jsonb_build_object('reason', repeat('x', 301))) = 'fields', 'reason';
  assert pg_temp.act(v, 'decline', '{"reason":"It''s outside Toronto."}') = 'ok', 'decline';
  assert (select decline_reason from cal_events where id = v) = 'It''s outside Toronto.', 'reason kept';
  assert pg_temp.act(v, 'approve') = 'ok', 'changed his mind';
  assert (select decline_reason from cal_events where id = v) is null, 'the old reason is gone';

  -- a new flyer: the old file goes in the trash list
  assert pg_temp.act(v, 'edit', jsonb_build_object('flyer_path', v || '/aaaaaaaa.jpg')) = 'ok', 'first flyer';
  assert pg_temp.act(v, 'edit', jsonb_build_object('flyer_path', v || '/bbbbbbbb.jpg')) = 'ok', 'second flyer';
  select * into e from cal_events where id = v;
  assert e.flyer_path = v || '/bbbbbbbb.jpg' and e.flyer_trash = array[v || '/aaaaaaaa.jpg'], 'replaced';

  -- an event that's over can't be approved, unless the same press fixes its date
  v := pg_temp.submit();
  assert pg_temp.act(v, 'approve', at => '2027-02-07 20:00+00') = 'refused', 'four hours after it started';
  assert pg_temp.act(v, 'approve', '{"fields":{"date":"2027-02-21"}}', '2027-02-07 20:00+00') = 'ok', 'with a new date';
  assert cal_decide(gen_random_uuid(), 1, 'approve', '{}', t1) = '{"result":"refused","event":null}', 'no such event';
end $$;
rollback;

-- ---------- single emails ----------
begin;
do $$
declare
  t0 timestamptz := '2027-01-12 15:00+00'; t timestamptz;
  v uuid; o cal_outbox; o2 cal_outbox; w interval; key uuid; i int; s text;
  waits interval[] := array['10 minutes','1 hour','6 hours','24 hours']::interval[];
begin
  update cal_state set submit_on = true;

  -- D9: refused every time. Five tries, each after its own wait and not a second before, then failed and Jerome knows
  v := pg_temp.submit();
  select id into v from cal_outbox where event_id = v;
  t := t0; key := null;
  for i in 1..5 loop
    if i > 1 then
      assert not exists (select 1 from cal_outbox_claim(v, t + waits[i - 1] - interval '1 second')), 'too early for try ' || i;
      t := t + waits[i - 1];
    end if;
    select * into o from cal_outbox_claim(v, t);
    assert o.attempts = i and o.status = 'sending' and o.claimed_at = t and o.send_key is distinct from key, 'try ' || i;
    assert not exists (select 1 from cal_outbox_claim(v, t)), 'already being sent';
    key := o.send_key;
    s := cal_outbox_done(v, key, 'refused', t);
    assert s = case when i < 5 then 'pending' else 'failed' end, 'after try ' || i || ': ' || s;
  end loop;
  assert t = t0 + interval '31 hours 10 minutes', 'about 31 hours';
  assert not exists (select 1 from cal_outbox_due(20, t + interval '10 days')), 'failed stays failed';
  assert (select message from gnd_site_requests where service = 'Events alert')
         = 'The email about a new event for "Black Makers Brunch" failed after 5 tries. It is saved and waits for you. A reminder with its review link comes 48 hours after it was sent in.', 'the alert names the email, and says where the link is';
  assert not cal_outbox_again(gen_random_uuid()) and cal_outbox_again(v) and not cal_outbox_again(v), 'send again, only from failed';
  select * into o from cal_outbox_claim(v, t);
  assert o.attempts = 1, 'the tries start over';

  -- F20, the queue's side: no answer. One extra ask with the same key that isn't a try, then that try's own wait
  t := t0 + interval '3 days';
  for i in 1..5 loop
    update cal_outbox set status = 'pending', attempts = i - 1, asked_again = false, claimed_at = t - interval '2 days' where id = v;
    select * into o from cal_outbox_claim(v, t);
    assert not exists (select 1 from cal_outbox_claim(v, t + interval '599 seconds')), 'waits ten minutes for an answer';
    select * into o2 from cal_outbox_claim(v, t + interval '10 minutes');
    assert o2.attempts = i and o2.asked_again and o2.send_key = o.send_key, 'extra ask on try ' || i;
    if i < 5 then
      assert not exists (select 1 from cal_outbox_claim(v, t + interval '10 minutes' + waits[i] - interval '1 second')), 'then the wait of try ' || i;
      select * into o2 from cal_outbox_claim(v, t + interval '10 minutes' + waits[i]);
      assert o2.attempts = i + 1 and not o2.asked_again and o2.send_key = o.send_key, 'a new try, still the same key';
    end if;
  end loop;
  -- D9: a crash on the last try closes as failed, never left hanging
  assert (select id from cal_outbox_due(20, t + interval '20 minutes') where id = v) = v, 'the scheduler sees it';
  assert not exists (select 1 from cal_outbox_claim(v, t + interval '20 minutes')), 'nothing more to send';
  assert pg_temp.letter((select ref from cal_outbox where id = v)) = 'failed', 'closed as failed';
  assert (select count(*) from gnd_site_requests where service = 'Events alert') = 2, 'and Jerome knows';
  select * into o2 from cal_outbox where id = v;
  perform cal_outbox_failed(jsonb_populate_record(o2, jsonb_build_object('ref', k, 'kind', k)), t) from unnest(array['reminder','yes','no']) k;
  assert (select array_agg(split_part(message, 'tries. ', 2) order by message) from gnd_site_requests where message ~ '^The (reminder|yes|no) ') = array['Open its review link and press Send again.',
    'Its review link is in the first email about it.', 'Open its review link and press Send again.'], 'what to do next, for each kind';

  -- an answer to the extra ask counts, a late one with an old key doesn't
  update cal_outbox set status = 'sending', attempts = 2, asked_again = true, claimed_at = t where id = v;
  assert cal_outbox_done(v, gen_random_uuid(), 'sent', t) = 'sending', 'wrong key';
  assert cal_outbox_done(v, o.send_key, 'sent', t) = 'sent' and cal_outbox_done(v, o.send_key, 'refused', t) = 'sent', 'sent is final';
  assert not exists (select 1 from cal_outbox_claim(v, t + interval '5 days')), 'never again';
end $$;
rollback;

begin;
do $$
declare t0 timestamptz := '2027-01-12 15:00+00'; t1 timestamptz := '2027-01-13 15:00+00'; v uuid; o cal_outbox;
begin
  update cal_state set submit_on = true;

  -- D9: 25 emails waiting for a later try don't block a new one, and the preview goes first
  for i in 1..25 loop perform pg_temp.submit(jsonb_build_object('email', 'w' || i || '@example.test')); end loop;
  update cal_outbox set attempts = 3, claimed_at = t0;            -- due 6 hours later
  v := pg_temp.submit('{"email":"new@example.test"}', t0 + interval '1 hour');
  assert (select array_agg(event_id) from cal_outbox_due(20, t0 + interval '1 hour')) = array[v], 'only the new one is due';
  insert into cal_issues (month) values ('2027-02-01');
  insert into cal_outbox (ref, kind, month, created_at) values ('preview:2027-02', 'preview', '2027-02-01', t0 + interval '7 hours');
  assert (select (array_agg(kind))[1] = 'preview' and count(*) = 20 from cal_outbox_due(20, t0 + interval '7 hours')), 'preview first, 20 at most';
  assert (select (array_agg(event_id))[2] = v from cal_outbox_due(20, t0 + interval '7 hours')), 'then the longest overdue';

  -- the preview takes the month with it
  select * into o from cal_outbox_claim((select id from cal_outbox where kind = 'preview'), t1);
  assert cal_outbox_done(o.id, o.send_key, 'sent', t1) = 'sent', 'preview sent';
  assert (select status = 'previewed' and previewed_at = t1 from cal_issues), 'planned becomes previewed';
  update cal_issues set status = 'held', hold_reason = 'no_preview', previewed_at = null;
  update cal_outbox set status = 'pending', attempts = 0 where id = o.id;
  select * into o from cal_outbox_claim(o.id, t1);
  perform cal_outbox_done(o.id, o.send_key, 'sent', t1);
  assert (select status = 'held' and previewed_at = t1 from cal_issues), 'a held month stays held';

  -- F14: declined, then approved. Only the yes, if the no hadn't gone yet
  v := pg_temp.submit('{"email":"f14@example.test"}', t1);
  perform pg_temp.act(v, 'decline', '{"reason":"Too far."}'); perform pg_temp.act(v, 'approve');
  assert not exists (select 1 from cal_outbox o2, cal_outbox_claim(o2.id, t1) where o2.event_id = v and o2.kind in ('no','alert')), 'nothing old goes out';
  assert pg_temp.letter('decision:' || v || ':declined') = 'dropped' and pg_temp.letter('alert:' || v) = 'dropped', 'dropped';
  select * into o from cal_outbox_claim((select id from cal_outbox where ref = 'decision:' || v || ':approved'), t1);
  assert o.kind = 'yes', 'the yes goes';
  assert cal_outbox_done(o.id, o.send_key, 'sent', t1) = 'sent', 'yes sent';

  -- cancelled and restored: they heard the yes already, so nothing new
  perform pg_temp.act(v, 'cancel'); perform pg_temp.act(v, 'approve');
  assert pg_temp.letter('decision:' || v || ':approved') = 'sent', 'one yes, ever';

  -- F32: cancelled before the yes went out, then restored. They get their yes
  v := pg_temp.submit('{"email":"f32@example.test"}', t1);
  perform pg_temp.act(v, 'approve'); perform pg_temp.act(v, 'cancel');
  assert not exists (select 1 from cal_outbox o2, cal_outbox_claim(o2.id, t1) where o2.event_id = v and o2.kind = 'yes'), 'cancelled: no yes';
  perform pg_temp.act(v, 'approve', at => t1 + interval '1 day');
  assert (select cal_full(e, t1)->'email' from cal_events e where id = v) = '{"kind":"yes","status":"pending"}', 'the review page shows it';
  assert exists (select 1 from cal_outbox o2, cal_outbox_claim(o2.id, t1 + interval '1 day') where o2.event_id = v and o2.kind = 'yes'), 'restored: the yes goes';

  -- the yes went out but Brevo's answer got lost, then cancelled and restored: they may have it already, so it never goes again
  v := pg_temp.submit('{"email":"lost@example.test"}', t1);
  perform pg_temp.act(v, 'approve');
  perform cal_outbox_claim(id, t1) from cal_outbox where event_id = v and kind = 'yes';
  perform pg_temp.act(v, 'cancel');
  assert not exists (select 1 from cal_outbox o2, cal_outbox_claim(o2.id, t1 + interval '15 minutes') where o2.event_id = v and o2.kind = 'yes'), 'cancelled: not asked again';
  perform pg_temp.act(v, 'approve', at => t1 + interval '1 day');
  assert pg_temp.letter('decision:' || v || ':approved') = 'sent', 'the same yes never goes twice';
end $$;
rollback;

-- ---------- sign-up emails, confirming, unsubscribing ----------
-- A sign-up the way capture saves it. Gives back its id. The code in its emailed link is md5(id).
create function pg_temp.signup(addr text, at timestamptz, src text default 'events-calendar', version text default 'gnd-events-2027-01-v1-draft', state text default 'pending')
returns uuid language sql as $$
  insert into public.cap_signups (client_id, site, email, consent_text, consent_version, consented_at, source, page, guide_status, created_at)
  values (gen_random_uuid(), 'gasnoir.digital', addr, 'Test wording for the calendar.', version, at, src, '/events/', state, at) returning id $$;
create function pg_temp.press(p uuid, at timestamptz) returns text language plpgsql as $$
begin
  update public.cap_signups set guide_token = md5(id::text)::uuid where id = p;
  return public.guide_confirm(md5(p::text)::uuid, at)->>'state';
end $$;

begin;
do $$
declare
  t0 timestamptz := '2027-01-12 15:00+00'; t timestamptz := t0; v uuid; w uuid; r cap_signups; key uuid; i int; s text;
  waits interval[] := array['10 minutes','1 hour','6 hours','24 hours']::interval[];
begin
  -- D9, the sign-up side: refused every time
  v := pg_temp.signup('d9@example.test', t0);
  for i in 1..5 loop
    if i > 1 then t := t + waits[i - 1]; end if;
    assert not exists (select 1 from guide_claim(v, t - interval '1 second')), 'too early for try ' || i;
    assert (select id from guide_due(25, t)) = v, 'due for try ' || i;
    select * into r from guide_claim(v, t);
    assert r.guide_attempts = i and r.guide_send_key is distinct from key, 'try ' || i;
    key := r.guide_send_key;
    s := guide_done(v, key, 'refused', null, t);
    assert s = case when i < 5 then 'pending' else 'failed' end, 'after try ' || i || ': ' || s;
  end loop;
  assert (select message from gnd_site_requests) = 'The confirm email to d9@example.test failed after 5 tries. They signed up on /events/ and never got it.', 'named right';

  -- F20: no answer on the fifth try. One extra ask, then closed as failed. An answer in time counts
  v := pg_temp.signup('lost@example.test', t0, 'free-guide');
  update cap_signups set guide_status = 'sending', guide_attempts = 5, guide_claimed_at = t0 where id = v returning guide_send_key into key;
  select * into r from guide_claim(v, t0 + interval '10 minutes');
  assert r.guide_attempts = 5 and r.guide_asked_again and r.guide_send_key = key, 'the extra ask';
  assert (select id from guide_due(25, t0 + interval '20 minutes')) = v and not exists (select 1 from guide_claim(v, t0 + interval '20 minutes')), 'no answer again';
  assert (select guide_status from cap_signups where id = v) = 'failed', 'closed as failed';
  assert exists (select 1 from gnd_site_requests where message like 'The guide email to lost@example.test failed%'), 'and Jerome knows';
  update cap_signups set guide_status = 'sending' where id = v;
  assert guide_done(v, gen_random_uuid(), 'sent', '<m0>', t0) = 'sending', 'an answer to an older key changes nothing';
  assert guide_done(v, key, 'sent', '<m1>', t0) = 'sent', 'the answer came after all';
  assert (select guide_message_id = '<m1>' and guide_sent_at = t0 from cap_signups where id = v), 'recorded';
end $$;
rollback;

begin;
do $$
declare t0 timestamptz := '2027-01-12 15:00+00'; ids uuid[]; v uuid; w uuid; i int;
begin
  -- 3 a day per person. The next confirm email waits for tomorrow, but only one waits. A guide email closes, as today
  for i in 1..3 loop assert exists (select 1 from guide_claim(pg_temp.signup('Same@example.test', t0), t0)), 'email ' || i; end loop;
  v := pg_temp.signup('same@example.test', t0); w := pg_temp.signup('same+2@example.test', t0);
  assert not exists (select 1 from guide_claim(w, t0)) and not exists (select 1 from guide_claim(v, t0)), 'over the limit';
  assert (select array_agg(guide_status order by guide_status) from cap_signups where id in (v, w)) = array['none','pending'], 'one of the two waits';
  w := pg_temp.signup('same@example.test', t0, 'free-guide');
  assert not exists (select 1 from guide_claim(w, t0)), 'guide over the limit';
  assert (select guide_status from cap_signups where id = w) = 'none', 'closed';
  assert (select guide_status from cap_signups where id = v) = 'pending', 'the one that waits still waits';
  assert exists (select 1 from guide_claim(v, t0 + interval '24 hours')), 'and goes the next day';

  -- confirmed with another one in the meantime: the one that waits is closed. One with other words still goes
  v := pg_temp.signup('in@example.test', t0); w := pg_temp.signup('in@example.test', t0, 'blog', 'gnd-list-2026-12-v1-draft');
  assert pg_temp.press(pg_temp.signup('In@example.test', t0, state => 'sent'), t0 + interval '5 minutes') = 'confirmed', 'they are in';
  assert not exists (select 1 from guide_claim(v, t0 + interval '24 hours')), 'no second confirm email';
  assert (select guide_status from cap_signups where id = v) = 'none', 'closed, so it is not asked about again';
  assert exists (select 1 from guide_claim(w, t0 + interval '24 hours')), 'they said yes to something else there';

  -- D9: 30 people who had their 3 today don't block a new sign-up
  insert into cap_signups (client_id, site, email, consent_text, consent_version, consented_at, source, page, guide_status, guide_claimed_at, created_at)
    select gen_random_uuid(), 'gasnoir.digital', 'full' || n || '@example.test', 'Test wording for the calendar.', 'test', t0, 'events-calendar', '/events/',
           case when k <= 3 then 'sent' else 'pending' end, case when k <= 3 then t0 end, t0 - interval '1 hour' from generate_series(1, 30) n, generate_series(1, 4) k;
  v := pg_temp.signup('new@example.test', t0);
  assert (select array_agg(id) from guide_due(25, t0)) = array[v], 'only the new one is due';
  assert (select count(*) from guide_due(25, t0 + interval '25 hours')) = 25, 'the rest come back tomorrow';
end $$;
rollback;

begin;
do $$
declare
  jan timestamptz := '2027-01-12 15:00+00'; feb timestamptz := '2027-02-10 15:00+00'; mar timestamptz := '2027-03-01 15:00+00';
  a uuid; b uuid; r cap_signups; before jsonb; why text;
begin
  -- F16: what each kind of link says
  assert guide_confirm(gen_random_uuid(), jan) = '{"state":"unknown","row":null}', 'unknown';
  a := pg_temp.signup('f16@example.test', jan);
  assert pg_temp.press(a, jan + interval '1 hour') = 'confirmed' and pg_temp.press(a, jan + interval '2 hours') = 'already', 'confirmed, then already';
  select * into r from cap_signups where id = a;
  assert r.doi_confirmed_at = jan + interval '1 hour' and r.sync_status = 'pending', 'the first press counts';
  assert guide_confirm(r.guide_token, jan)->'row' = to_jsonb(r), 'the row comes along';

  -- F5: leaving before confirming is recorded, with the time they left. F27: the old link then changes nothing, on either side
  a := pg_temp.signup('f5@example.test', jan, 'free-guide');
  assert guide_unsubscribe(' F5@Example.test ', feb, mar) = '{"newer":false}', 'left';
  assert (select unsubscribed_at from cap_signups where id = a) = feb and net_last_opt_out('f5@example.test') = feb, 'both sides know when';
  assert not exists (select 1 from guide_due(25, mar) where id = a), 'no more emails to them';
  perform pg_temp.press(a, mar);
  select to_jsonb(c) into before from cap_signups c where id = a;
  assert pg_temp.press(a, mar) = 'old', 'old link';
  assert (select to_jsonb(c) from cap_signups c where id = a) = before and before->>'doi_confirmed_at' is null, 'nothing changed here';
  assert net_last_opt_out('f5@example.test') = feb, 'nor on the list';
  -- the same when they left on the contact list's side and we haven't copied it over yet
  a := pg_temp.signup('f27@example.test', jan);
  perform net_opt_out('f27@example.test', feb, 'test');
  assert pg_temp.press(a, mar) = 'old' and net_last_opt_out('f27@example.test') = feb, 'left on the other side';
  -- a sign-up made since then does lift it
  b := pg_temp.signup('f27@example.test', mar);
  assert pg_temp.press(b, mar + interval '1 hour') = 'confirmed', 'came back';
  assert net_last_opt_out('f27@example.test') is null, 'and the block is gone';
  -- after a spam complaint or a bounce it doesn't. Nothing changes, and the page can say so
  foreach why in array array['complained','bounced'] loop
    a := pg_temp.signup(why || '@example.test', jan);
    assert pg_temp.press(a, jan) = 'confirmed', 'in';
    perform net_suppress('email', why || '@example.test', why, 'test', feb);
    b := pg_temp.signup(initcap(why) || '@example.test', mar);
    assert pg_temp.press(b, mar) = 'blocked' and pg_temp.press(a, mar) = 'blocked', why || ': blocked, whichever link';
    assert (select doi_confirmed_at is null and sync_status = 'held' from cap_signups where id = b), 'not in';
    assert exists (select 1 from net_suppressions where addr = why || '@example.test' and reason = why), 'still on the never-again list';
  end loop;

  -- F6: a late notice about February, after a newer sign-up was confirmed in March
  a := pg_temp.signup('f6@example.test', jan); b := pg_temp.signup('f6@example.test', mar, 'free-guide', 'gnd-guide-2026-12-v1-draft');
  perform pg_temp.press(a, jan); perform pg_temp.press(b, mar);
  update cap_signups set sync_status = 'synced' where id in (a, b);
  perform net_upsert_contact('{"full_name":"F6","email":"f6@example.test","tags":["food","gasnoir-list-email"],"source":"website"}');
  assert guide_unsubscribe('f6@example.test', feb, mar + interval '1 day') = '{"newer":true}', 'newer: no Brevo block';
  assert (select unsubscribed_at = feb and sync_status = 'held' from cap_signups where id = a), 'the old one is left, and held so the retry skips it';
  assert (select unsubscribed_at is null and sync_status = 'synced' from cap_signups where id = b), 'the new one is untouched';
  assert net_last_opt_out('f6@example.test') is null, 'nothing on the never-again list';
  assert (select tags from net_contacts where email = 'f6@example.test') = array['food'], 'invites went with the old sign-up';
  -- the same with a newer sign-up that does name invites
  b := pg_temp.signup('f6@example.test', mar); perform pg_temp.press(b, mar);
  update net_contacts set tags = array['gasnoir-list-email'] where email = 'f6@example.test';
  assert guide_unsubscribe('f6@example.test', feb, mar + interval '2 days') = '{"newer":true}', 'told twice';
  assert (select tags from net_contacts where email = 'f6@example.test') = array['gasnoir-list-email'], 'invites stay, they asked for them in March';
  -- a newer one that isn't confirmed doesn't count
  a := pg_temp.signup('f6b@example.test', jan); b := pg_temp.signup('f6b@example.test', mar);
  assert guide_unsubscribe('f6b@example.test', feb, mar) = '{"newer":false}', 'not confirmed yet';
  assert pg_temp.press(b, mar) = 'confirmed', 'but it still can be';
  -- no time from Brevo means now, and a clock ahead of ours can't reach into the future
  a := pg_temp.signup('f6c@example.test', jan);
  perform guide_unsubscribe('f6c@example.test', null, feb); perform guide_unsubscribe('f6c@example.test', mar, feb);
  assert net_last_opt_out('f6c@example.test') = feb, 'now, at the latest';
  -- gasnoir.ca keeps its own list
  update cap_signups set unsubscribed_at = null, site = 'gasnoir.ca' where id = a;
  perform guide_unsubscribe('f6c@example.test', feb, feb);
  assert (select unsubscribed_at from cap_signups where id = a) is null, 'the other site is untouched';
end $$;
rollback;

-- ---------- the monthly email ----------
begin;
do $$
declare
  m date := '2027-03-01'; tue timestamptz := '2027-02-23 15:00+00'; thu timestamptz := '2027-02-25 15:00+00'; eighth timestamptz := '2027-03-08 05:00+00';
  i cal_issues; j cal_issues; r jsonb; bad jsonb; o cal_outbox; st text; go text; ok boolean; v uuid; k uuid;
  all_states text[] := array['planned','previewed','approved','held','stopped','sending','sent','failed','skipped'];
  -- the spec's table of states, at Thursday 10 AM with every condition met
  moves jsonb := '{"planned":["previewed","held"], "previewed":["approved","stopped","sending","held"], "approved":["stopped","sending"],
    "held":["approved","stopped"], "stopped":["approved"], "failed":["approved","stopped","sent"], "sending":["sent","held","failed"], "sent":[], "skipped":[]}';
begin
  update cal_state set submit_on = true, email_on = true;

  -- the row and its preview are made together, at preview time or the first run after it (F31)
  assert not exists (select 1 from cal_issue_plan('2027-01-20 15:00+00')), 'nothing between the 8th and the preview';
  assert not exists (select 1 from cal_issue_plan(tue - interval '1 second')), 'not a second early';
  select * into i from cal_issue_plan(thu + interval '3 hours');
  assert i.month = m and i.status = 'planned', 'a missed Tuesday is caught up';
  select * into j from cal_issue_plan(thu + interval '4 hours');
  assert j = i and (select array_agg(ref) from cal_outbox) = array['preview:2027-03'], 'one row, one preview';
  assert cal_issue_move(m, 'held', gen_random_uuid(), '{"hold_reason":"no_preview"}', thu) is null, 'a made-up claim on a month nobody holds';

  -- D6: every state against every state
  insert into cal_issues (month, status) values ('2027-02-01', 'sent');
  for n in 1..8 loop
    v := pg_temp.submit(jsonb_build_object('date', '2027-03-1' || n, 'email', 'm' || n || '@example.test')); perform pg_temp.act(v, 'approve');
  end loop;
  select * into i from cal_issue_claim(m, thu);
  foreach st in array all_states loop
    foreach go in array all_states || 'nonsense'::text loop
      update cal_issues set status = st, hold_reason = case when st in ('held','failed') then 'brevo' end, previewed_at = tue, campaign_id = null where month = m;
      r := cal_issue_move(m, go, i.claim_key, '{"hold_reason":"brevo"}', thu);
      assert (r is not null) = (moves->st ? go), st || ' to ' || go;
      assert (select status from cal_issues where month = m) = case when moves->st ? go then go else st end, st || ' to ' || go || ' saved';
      -- the 8th closes anything that isn't sent (F13)
      update cal_issues set status = st, hold_reason = case when st = 'held' then 'brevo' end where month = m;
      assert (cal_issue_move(m, 'skipped', i.claim_key, '{}', eighth - interval '1 second')) is null, 'too early to skip';
      assert (cal_issue_move(m, 'skipped', i.claim_key, '{}', eighth) is not null) = (st not in ('sent','skipped')), 'skipping ' || st;
    end loop;
  end loop;
  update cal_issues set status = 'sending', campaign_id = 7 where month = m;
  assert cal_issue_move(m, 'skipped', i.claim_key, '{}', eighth) is null, 'not while Brevo has it';
  assert (select status from cal_issue_plan(eighth)) = 'sending', 'so it keeps being checked';
  perform cal_issue_move(m, 'failed', i.claim_key, '{"hold_reason":"brevo"}', eighth);
  assert cal_issue_move(m, 'skipped', i.claim_key, '{}', eighth) is not null, 'until it fails';
  assert not exists (select 1 from cal_issue_plan(eighth)), 'then the month is closed';

  -- the automatic send: each missing condition stops it. His yes covers the preview's age, the 8 events and the first time ever
  update cal_issues set status = 'previewed', previewed_at = tue, campaign_id = null where month = m;
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu - interval '1 second') is null, 'Thursday 10 AM, not before';
  update cal_state set email_on = false;
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu) is null, 'email_on is off';
  update cal_state set email_on = true;
  update cal_issues set previewed_at = thu - interval '23 hours' where month = m;
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu) is null, 'preview under 24 hours old';
  update cal_issues set previewed_at = tue where month = m;
  delete from cal_issues where month = '2027-02-01';
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu) is null, 'the first ever needs his yes';
  insert into cal_issues (month, status) values ('2027-02-01', 'sent');
  perform pg_temp.act(v, 'cancel');
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu) is null, '7 events';
  update cal_issues set status = 'approved' where month = m;
  delete from cal_issues where month = '2027-02-01';
  assert cal_issue_move(m, 'sending', i.claim_key, '{}', thu)->>'status' = 'sending', '7 with his yes goes';

  -- F21: held can be stopped, failed can turn out sent. Try again starts the tries over, but only when Brevo said no or nothing
  update cal_issues set status = 'held', hold_reason = 'few_events' where month = m;
  assert cal_issue_move(m, 'stopped', null, '{}', thu)->>'hold_reason' is null, 'held, then stopped';
  foreach go in array array['stopped_there','gone'] loop
    update cal_issues set status = 'failed', hold_reason = go, attempts = 5 where month = m;
    assert cal_issue_move(m, 'approved', null, '{}', thu) is null, go || ': no Try again';
  end loop;
  assert cal_issue_move(m, 'sent', i.claim_key, '{}', thu)->>'sent_at' is not null, 'finished inside Brevo';
  update cal_issues set status = 'failed', hold_reason = 'brevo', attempts = 5 where month = m;
  r := cal_issue_move(m, 'approved', null, '{}', thu);
  assert r->>'attempts' = '0' and r->>'hold_reason' is null, 'try again';

  -- F11: one campaign per month. Its number is saved once. Another one, or none, is refused, and nothing that came with it is saved
  update cal_issues set status = 'sending' where month = m;
  assert cal_issue_note(m, i.claim_key, '{"campaign_id":7}', thu) and cal_issue_note(m, i.claim_key, '{"campaign_id":7,"recipients":40}', thu), 'the same one again is fine';
  foreach bad in array array['{"campaign_id":8,"recipients":1}', '{"campaign_id":null,"recipients":1}']::jsonb[] loop
    assert not cal_issue_note(m, i.claim_key, bad, thu), 'refused: ' || bad;
    foreach go in array array['sent','held','failed'] loop assert cal_issue_move(m, go, i.claim_key, bad || '{"hold_reason":"brevo"}', thu) is null, go || ' with ' || bad; end loop;
  end loop;
  foreach go in array array['failed','stopped','approved','sending','held','approved','sending','sent'] loop
    r := cal_issue_move(m, go, case when go not in ('stopped','approved') then i.claim_key end, '{"hold_reason":"brevo"}', thu);
    assert r->>'campaign_id' = '7' and r->>'recipients' = '40', 'still the same one when ' || go;
  end loop;

  -- his buttons work without a claim, a run's moves don't
  update cal_issues set status = 'previewed', campaign_id = null where month = m;
  foreach go in array array['sending','held','sent','failed','skipped'] loop assert cal_issue_move(m, go, null, '{"hold_reason":"brevo"}', thu) is null, go || ' without a claim'; end loop;
  assert cal_issue_move('2031-01-01', 'approved', null, '{}', thu) is null, 'no such month';

  -- D7, one session: ten minutes each, and a run that lost the month can't write or move anything
  select * into i from cal_issue_claim(m, thu + interval '1 hour');
  assert not exists (select 1 from cal_issue_claim(m, thu + interval '69 minutes')), 'held for ten minutes';
  select * into j from cal_issue_claim(m, thu + interval '70 minutes');
  assert j.claim_key <> i.claim_key, 'then free';
  assert not cal_issue_note(m, i.claim_key, '{"campaign_id":9}', thu) and cal_issue_move(m, 'held', i.claim_key, '{"hold_reason":"first"}', thu) is null, 'the old run is out';
  assert cal_issue_note(m, j.claim_key, jsonb_build_object('campaign_id', 9, 'recipients', 40, 'event_ids', array[v], 'status', 'sent'), thu), 'the new one writes';
  select * into i from cal_issues where month = m;
  assert i.campaign_id = 9 and i.recipients = 40 and i.event_ids = array[v] and i.status = 'previewed', 'saved, and the status only moves by moving';

  -- after a refused try nobody gets the month until that try's wait is over
  update cal_issues set status = 'sending' where month = m;
  perform cal_issue_note(m, j.claim_key, '{"attempts":2}', thu + interval '2 hours');
  assert not exists (select 1 from cal_issue_claim(m, thu + interval '179 minutes')), 'one hour after the second try';
  assert exists (select 1 from cal_issue_claim(m, thu + interval '3 hours')), 'then again';

  -- F7, the switch: the calendar opens only for the run that's sending
  select claim_key into k from cal_issues where month = m;
  assert not cal_open(m, gen_random_uuid()), 'not without the claim';
  update cal_issues set status = 'held', hold_reason = 'no_people' where month = m;
  assert not cal_open(m, k) and not (select is_open from cal_state), 'not when a check holds it';
  update cal_issues set status = 'sending' where month = m;
  assert cal_open(m, k), 'opens';
  assert (select is_open from cal_state), 'it is open';
end $$;
rollback;

begin;
do $$
declare a uuid; b uuid; c uuid; x uuid;
begin
  -- what goes in the email: that Toronto month, approved, not over, ours first, then by date
  update cal_state set submit_on = true;
  a := pg_temp.submit('{"title":"Last night of February","date":"2027-02-28","start":"23:30"}');
  b := pg_temp.submit('{"title":"Late in March","date":"2027-03-31","start":"23:30"}');
  c := pg_temp.submit('{"title":"Early March","date":"2027-03-02"}');
  foreach x in array array[a, b, c] loop perform pg_temp.act(x, 'approve'); end loop;
  assert (select array_agg(e->>'title') from cal_issue_events('2027-03-01', '2027-02-25 15:00+00') e) = array['Early March','Late in March'], 'by date';
  perform pg_temp.act(b, 'edit', '{"fields":{"ours":true}}');
  assert (select array_agg(e->>'title') from cal_issue_events('2027-03-01', '2027-02-25 15:00+00') e) = array['Late in March','Early March'], 'ours first';
  assert (select count(*) from cal_issue_events('2027-03-01', '2027-03-03 15:00+00')) = 1, 'not the ones that are over';
  perform pg_temp.act(c, 'cancel');
  assert (select count(*) from cal_issue_events('2027-03-01', '2027-02-25 15:00+00')) = 1, 'F9: a cancelled event is out';
end $$;
rollback;

-- ---------- the contact list ----------
create function pg_temp.labels(addr text) returns text[] language sql as $$ select tags from public.net_contacts where email = addr $$;
reset role;                                                       -- the network list's own question, so it's asked as the owner and not with the calendar's rights
create function pg_temp.reach(addr text, variadic audience text[]) returns boolean language sql security definer set search_path = '' as $$
  select public.net_eligible(c, 'email', audience) from public.net_contacts c where email = addr $$;
set role service_role;

begin;
do $$
declare jan timestamptz := '2027-01-12 15:00+00'; feb timestamptz := '2027-02-10 15:00+00'; v uuid; w uuid; c net_contacts;
begin
  update cal_state set submit_on = true;

  -- F22: who gets on the list, once, and with which label
  v := pg_temp.signup('sub@example.test', jan); perform pg_temp.press(v, jan);
  update cap_signups set first_name = 'Ama' where id = v;
  v := pg_temp.signup('guide@example.test', jan, 'free-guide', 'gnd-guide-2026-12-v1-draft'); perform pg_temp.press(v, jan);
  v := pg_temp.signup('home@example.test', jan, 'home-lets-build', 'gnd-list-2026-12-v1-draft'); perform pg_temp.press(v, jan);
  perform pg_temp.signup('never@example.test', jan);              -- never pressed the button
  v := pg_temp.signup('left@example.test', jan); perform pg_temp.press(v, jan);
  perform guide_unsubscribe('left@example.test', feb, feb);       -- unsubscribed
  v := pg_temp.submit('{"email":"yes@example.test"}'); perform pg_temp.act(v, 'approve');
  v := pg_temp.submit('{"email":"no@example.test"}'); perform pg_temp.act(v, 'decline_quiet');
  v := pg_temp.submit('{"email":"wait@example.test"}');
  v := pg_temp.submit('{"email":"left@example.test"}'); perform pg_temp.act(v, 'approve');
  assert cal_contacts_add(100, feb) = '{"added":5,"failed":0}', 'five people';
  assert cal_contacts_add(100, feb) = '{"added":0,"failed":0}', 'once each';
  assert not exists (select 1 from cap_signups x, cal_contact_add('signup', x.id, feb) added where added), 'asked for one by one, still no: used, never confirmed, or left';
  assert not exists (select 1 from cal_events x, cal_contact_add('event', x.id, feb) added where added), 'the same for events: used, waiting or declined';
  assert (select array_agg(email order by email) from net_contacts)
         = array['guide@example.test','home@example.test','left@example.test','sub@example.test','yes@example.test'], 'nobody else';
  assert (select bool_and(used_form and source = 'website') from net_contacts), 'all marked as coming through a form';
  assert pg_temp.labels('sub@example.test') = array['events-calendar','gasnoir-list-email'], 'the wording names invites';
  assert pg_temp.labels('guide@example.test') = array['events-calendar'] and pg_temp.labels('home@example.test') = array['events-calendar'], 'news is not invites';
  assert pg_temp.labels('yes@example.test') = array['organizer'] and pg_temp.labels('left@example.test') = array['organizer'], 'organizers';
  assert pg_temp.reach('sub@example.test', 'all') and not pg_temp.reach('guide@example.test', 'all') and not pg_temp.reach('yes@example.test', 'all'), 'who "all" reaches';
  assert pg_temp.reach('yes@example.test', 'organizer', 'all') = false and pg_temp.reach('left@example.test', 'organizer') = false, 'an organizer label is no permission';
  select * into c from net_contacts where email = 'sub@example.test';
  assert c.full_name = 'Ama' and c.first_name = 'Ama', 'their name';
  select * into c from net_contacts where email = 'guide@example.test';
  assert c.full_name = 'guide@example.test' and c.first_name is null, 'no name given';
  assert (select first_name is null and full_name = 'Test Organizer' from net_contacts where email = 'yes@example.test'), 'an organizer gets no guessed first name';

  -- F23, this side: the organizer joins the email list later, and an address they typed elsewhere counts now
  perform net_upsert_contact('{"full_name":"x","email":"yes@example.test","tags":["email-unconfirmed"],"source":"rsvp"}');
  v := pg_temp.signup('yes@example.test', feb, 'free-guide', 'gnd-guide-2026-12-v1-draft'); perform pg_temp.press(v, feb); perform cal_contacts_add(100, feb);
  assert pg_temp.labels('yes@example.test') = array['email-unconfirmed','events-calendar','organizer'], 'the guide alone changes nothing about invites';
  v := pg_temp.signup('yes@example.test', feb); perform pg_temp.press(v, feb); perform cal_contacts_add(100, feb);
  assert pg_temp.labels('yes@example.test') = array['events-calendar','gasnoir-list-email','organizer'] and pg_temp.reach('yes@example.test', 'all'), 'now they get invites';

  -- F33: the boxes on /list/ and /rsvp/ name Gas Noir's events too
  assert cal_names_invites('gnd-events-2027-01-v1-draft') and cal_names_invites('gnd-join-2027-01-v1-draft') and cal_names_invites('gnd-rsvp-2027-01-v1-draft'), 'these three name invites';
  assert not cal_names_invites('gnd-list-2026-12-v1-draft') and not cal_names_invites('gnd-guide-2026-12-v1-draft') and not cal_names_invites(null), 'these don''t';
  v := pg_temp.signup('list@example.test', jan, 'list-page', 'gnd-join-2027-01-v1-draft'); perform pg_temp.press(v, jan);
  w := pg_temp.signup('rsvp@example.test', jan, 'rsvp-page', 'gnd-rsvp-2027-01-v1-draft'); perform pg_temp.press(w, jan); perform cal_contacts_add(100, feb);
  assert pg_temp.reach('list@example.test', 'all') and pg_temp.reach('rsvp@example.test', 'all'), 'one press is enough';

  -- somebody Jerome added himself: once they use a form, their own choices win
  perform net_upsert_contact('{"full_name":"A Friend","email":"friend@example.test","tags":["inner-circle"],"source":"vcard"}');
  assert pg_temp.reach('friend@example.test', 'all'), 'his own import';
  v := pg_temp.submit('{"email":"friend@example.test"}'); perform pg_temp.act(v, 'approve'); perform cal_contacts_add(100, feb);
  assert not pg_temp.reach('friend@example.test', 'all') and pg_temp.reach('friend@example.test', 'inner-circle'), 'still reached as a friend';
  assert (select full_name from net_contacts where email = 'friend@example.test') = 'A Friend', 'his name for them stays';

  -- F26: removed on request, with another event still waiting under a differently typed address
  v := pg_temp.submit('{"email":"friend@example.test"}'); perform pg_temp.act(v, 'approve');
  w := pg_temp.signup('friend@example.test', feb);
  assert net_remove_contact(' Friend@Example.test') = '{"contact":1,"signups":1,"events":1}', 'removed';
  assert pg_temp.press(w, feb) = 'confirmed', 'even if they press an old button';
  assert cal_contacts_add(100, feb) = '{"added":0,"failed":0}' and pg_temp.labels('friend@example.test') is null, 'stays gone';

  -- one bad row can't stop the rest
  v := pg_temp.submit('{"email":"bad@example.test"}'); perform pg_temp.act(v, 'approve');
  update cal_events set organizer_name = null, organizer_email = null where id = v;
  v := pg_temp.signup('good@example.test', feb); perform pg_temp.press(v, feb);
  assert cal_contacts_add(100, feb) = '{"added":1,"failed":1}', 'the good one is in';
end $$;
rollback;

begin;
do $$
declare
  jan timestamptz := '2027-01-12 15:00+00'; feb timestamptz := '2027-02-10 15:00+00'; mar timestamptz := '2027-03-01 15:00+00'; mid timestamptz := '2027-03-15 15:00+00';
  a uuid; b uuid; x text := 'f25@example.test';
begin
  -- F25: leave in February on the calendar's side, confirm in March, leave again two weeks later on the list's side
  a := pg_temp.signup(x, jan); perform pg_temp.press(a, jan); perform cal_contacts_add(100, jan);
  assert pg_temp.reach(x, 'all'), 'in';
  assert guide_unsubscribe(x, feb, feb) = '{"newer":false}', 'out';
  assert not pg_temp.reach(x, 'all') and pg_temp.labels(x) = array['events-calendar'], 'out on the list too, label gone';
  assert not exists (select 1 from cal_mirror_optouts(feb)), 'nothing to copy back';
  b := pg_temp.signup(x, mar);
  assert pg_temp.press(b, mar) = 'confirmed', 'back';
  perform cal_contacts_add(100, mar);
  assert pg_temp.reach(x, 'all') and pg_temp.labels(x) = array['events-calendar','gasnoir-list-email'], 'in again, on both sides';
  assert not exists (select 1 from cal_mirror_optouts(mar)), 'February is forgotten';
  perform net_suppress('email', x, 'unsubscribed', 'link in an email from the list', mid);
  assert (select array_agg(m) from cal_mirror_optouts(mid + interval '15 minutes') m) = array[x], 'the next run gives the address to block';
  assert (select unsubscribed_at from cap_signups where id = b) = mid and (select unsubscribed_at from cap_signups where id = a) = feb, 'each with its own time';
  assert not exists (select 1 from cal_mirror_optouts(mid + interval '30 minutes')), 'once';
  assert pg_temp.press(b, mid + interval '1 day') = 'old', 'the March link is old now';

  -- an opt-out we hear about late, after they already came back: the old sign-up is marked, the address isn't given
  x := 'late@example.test';
  a := pg_temp.signup(x, jan); perform pg_temp.press(a, jan);
  b := pg_temp.signup(x, mar); perform pg_temp.press(b, mar);
  perform net_suppress('email', x, 'unsubscribed', 'heard late', feb);
  assert not exists (select 1 from cal_mirror_optouts(mid)), 'they came back, so no block';
  assert (select unsubscribed_at from cap_signups where id = a) = feb and (select unsubscribed_at from cap_signups where id = b) is null, 'only the old one';
  assert net_last_opt_out(x) is null, 'and it no longer counts, so their invites go on';

  -- a bounce or a spam complaint: every sign-up is over, a newer one too, and it stays on the never-again list as what it was
  x := 'spam@example.test';
  a := pg_temp.signup(x, jan); perform pg_temp.press(a, jan);
  b := pg_temp.signup(x, mar); perform pg_temp.press(b, mar);
  perform net_suppress('email', x, 'complained', 'brevo spam', feb);
  assert (select array_agg(m) from cal_mirror_optouts(mid) m) = array[x], 'blocked in Brevo too';
  assert not exists (select 1 from cap_signups where id in (a, b) and unsubscribed_at is distinct from feb), 'both are over';
  assert guide_unsubscribe(x, feb, mid) = '{"newer":false}' and (select array_agg(reason) from net_suppressions where addr = x) = array['complained'], 'no unsubscribe made up';
end $$;
rollback;

-- ---------- every 15 minutes, and once a day ----------
begin;
do $$
declare
  t0 timestamptz := '2027-01-12 15:00+00'; a uuid; b uuid; f text; r record; e cal_events;
begin
  update cal_state set submit_on = true;

  -- the run notes its time, and cleans up once a Toronto day
  assert cal_tick_begin(t0) = '{"clean":true,"state":{"confirm_on":false,"submit_on":true,"is_open":false,"email_on":false}}', 'first run';
  assert cal_tick_begin(t0 + interval '15 minutes')->>'clean' = 'false' and cal_tick_begin('2027-01-13 04:59+00')->>'clean' = 'false', 'same day in Toronto';
  assert cal_tick_begin('2027-01-13 05:00+00')->>'clean' = 'true', 'next day';
  assert (select last_tick_at from cal_state) = '2027-01-13 05:00+00', 'time noted';

  -- waiting over 48 hours: one reminder. Over before anyone decided: expired
  a := pg_temp.submit('{"date":"2027-01-20"}');
  assert cal_expire(t0 + interval '47 hours') = 0 and pg_temp.letter('reminder:' || a) is null, 'not yet';
  assert cal_expire(t0 + interval '48 hours') = 0 and cal_expire(t0 + interval '49 hours') = 0, 'still waiting';
  assert pg_temp.letter('reminder:' || a) = 'pending', 'one reminder';
  assert cal_expire('2027-01-20 19:59+00') = 0 and cal_expire('2027-01-20 20:00+00') = 1, 'four hours after it started';
  select * into e from cal_events where id = a;
  assert e.status = 'expired' and e.rev = 2 and e.decided_at = '2027-01-20 20:00+00', 'expired';
  assert cal_expire('2027-01-21 20:00+00') = 0, 'once';

  -- flyers: private until approved, there while cancelled, gone when taken down
  b := pg_temp.submit(); f := b || '/aaaaaaaa.jpg';
  perform pg_temp.act(b, 'edit', jsonb_build_object('flyer_path', f));
  assert not exists (select 1 from cal_flyers_due(20)), 'waiting events stay private';
  perform pg_temp.act(b, 'approve');
  select * into r from cal_flyers_due(20);
  assert r.id = b and r.wanted = f and r.flyer_public is null, 'copy it';
  assert exists (select 1 from cal_flyers_due(20)), 'a failed copy comes back next run';
  perform cal_flyer_done(b, f);
  perform pg_temp.act(b, 'cancel');
  assert not exists (select 1 from cal_flyers_due(20)), 'cancelled keeps its flyer';
  perform pg_temp.act(b, 'approve');
  perform pg_temp.act(b, 'edit', jsonb_build_object('flyer_path', b || '/bbbbbbbb.jpg'));
  select * into r from cal_flyers_due(20);
  assert r.wanted = b || '/bbbbbbbb.jpg' and r.flyer_public = f and r.flyer_trash = array[f], 'replace it, delete the old one';
  perform pg_temp.act(b, 'edit', jsonb_build_object('flyer_path', b || '/cccccccc.jpg'));     -- replaced again while that run was busy
  perform cal_flyer_done(b, b || '/bbbbbbbb.jpg', array[f]);
  select * into r from cal_flyers_due(20);
  assert r.wanted = b || '/cccccccc.jpg' and r.flyer_trash = array[b || '/bbbbbbbb.jpg'], 'nothing forgotten';
  perform cal_flyer_done(b, b || '/cccccccc.jpg', r.flyer_trash);
  assert not exists (select 1 from cal_flyers_due(20)), 'all in place';
  assert (select rev from cal_events where id = b) = 7, 'moving files is not a change to the event';
  perform pg_temp.act(b, 'remove');
  select * into r from cal_flyers_due(20);
  assert r.wanted is null and r.flyer_public = b || '/cccccccc.jpg', 'taken down: delete the public copy';
  perform cal_flyer_done(b, null);
end $$;
rollback;

begin;
do $$
declare
  day90 timestamptz := '2027-04-13 15:00+00'; year1 timestamptz := '2028-02-07 20:00+00';
  gone uuid; back uuid; kept uuid; over uuid; e cal_events;
begin
  -- D8: clean-up deletes what it should, help rows included, and nothing else
  update cal_state set submit_on = true;
  gone := pg_temp.submit('{"email":"gone@example.test","help":["flyers"]}'); perform pg_temp.act(gone, 'decline', '{"reason":"No."}');
  back := pg_temp.submit('{"email":"back@example.test","date":"2027-05-01"}'); perform pg_temp.act(back, 'approve'); perform pg_temp.act(back, 'remove');
  kept := pg_temp.submit('{"email":"kept@example.test","help":["tickets"]}'); perform pg_temp.act(kept, 'approve');
  over := pg_temp.submit('{"email":"over@example.test","date":"2027-01-13","start":"05:00"}');
  assert cal_expire('2027-01-13 15:00+00') = 1, 'nobody decided in time';
  insert into gnd_site_requests (kind, email, message) values ('contact', 'kept@example.test', 'A normal message');
  perform net_upsert_contact('{"full_name":"Kept","email":"kept@example.test","source":"website"}');

  assert not exists (select 1 from cal_cleanup_due(day90 - interval '1 day')), 'not before 90 days';
  assert (select count(*) from cal_cleanup_due(day90)) = 3, 'declined, taken down and expired';
  perform pg_temp.act(back, 'approve', at => day90);              -- restored while the files were being deleted
  assert cal_cleanup(array[gone, back, kept, over], day90) = '{"events":2,"scrubbed":0,"helps":1}', 'only what is due';
  assert (select array_agg(id order by organizer_email) from cal_events) = array[back, kept], 'the others stay';
  assert not exists (select 1 from cal_outbox where event_id = gone), 'its emails go with it';
  assert (select count(*) from gnd_site_requests) = 2, 'only its own help request';
  assert cal_cleanup('{}', day90) = '{"events":0,"scrubbed":0,"helps":0}', 'nothing without its files gone';

  assert cal_cleanup('{}', year1 - interval '1 second') = '{"events":0,"scrubbed":0,"helps":0}', 'not before 12 months';
  assert cal_cleanup('{}', year1) = '{"events":0,"scrubbed":1,"helps":1}', '12 months after the event';
  -- Brevo tells the contact list's webhook about our emails too, with the address in it. Nothing else clears those out between blasts.
  insert into net_pending_events (provider, key, payload, at) values
    ('brevo', '<old>', '{"event":"delivered","email":"reader@example.test"}', now() - interval '8 days'), ('brevo', '<new>', '{"event":"delivered","email":"reader@example.test"}', now());
  perform cal_cleanup('{}');
  assert (select array_agg(key) from net_pending_events) = array['<new>'], 'email reports go after 7 days';
  select * into e from cal_events where id = kept;
  assert e.organizer_name is null and e.organizer_email is null and e.title = 'Black Makers Brunch' and e.status = 'approved', 'the event stays, the person goes';
  assert (select organizer_email from cal_events where id = back) = 'back@example.test', 'the later one waits its turn';
  assert (select array_agg(message) from gnd_site_requests) = array['A normal message'], 'other requests stay';
  assert exists (select 1 from net_contacts where email = 'kept@example.test'), 'the contact list keeps them until they ask';
end $$;
rollback;

-- ---------- what the page reads ----------
begin;
do $$
declare
  t0 timestamptz := '2027-01-13 15:00+00'; v uuid; ours uuid; r jsonb; e jsonb; st text; titles text[];
begin
  update cal_state set submit_on = true;
  v := pg_temp.submit('{"title":"Asked for","handle":"makers.brunch"}'); perform pg_temp.act(v, 'approve');
  ours := pg_temp.submit('{"title":"Ours, later","date":"2027-02-28","start":"23:30"}'); perform pg_temp.act(ours, 'approve', '{"fields":{"ours":true}}');
  perform pg_temp.submit('{"title":"Still waiting"}');

  -- D2: closed, only the event asked for. Open, the days asked for
  assert cal_list('2027-02-01', '2027-03-01', null, t0) = '{"open":false,"events":[]}', 'closed';
  r := cal_list('2027-02-01', '2027-03-01', (select slug from cal_events where id = v), t0);
  assert r->>'open' = 'false' and jsonb_array_length(r->'events') = 1 and r->'events'->0->>'title' = 'Asked for', 'a share link works before opening';
  update cal_state set is_open = true;
  select array_agg(x->>'title') into titles from jsonb_array_elements(cal_list('2027-02-01', '2027-03-01', null, t0)->'events') x;
  assert titles = array['Ours, later','Asked for'], 'ours first, waiting ones never, 11:30 PM on the 28th is still February';
  assert jsonb_array_length(cal_list('2027-02-01', '2027-02-28', null, t0)->'events') = 1, 'the last day is not included';
  assert jsonb_array_length(cal_list('2027-03-01', '2027-04-01', (select slug from cal_events where id = v), t0)->'events') = 1, 'asked for outside the days';
  assert jsonb_array_length(cal_list('2026-10-01', '2028-01-01', null, t0)->'events') = 0, 'a hundred days at most';

  -- public details only: exactly these, so a new column can't slip in
  e := r->'events'->0;
  assert (select array_agg(k order by k) from jsonb_object_keys(e) k) = array['age','area','blurb','cancelled','creative','culture','ends_at','flyer','free','handle','id',
    'ours','price','price_exact','slug','starts_at','ticket_url','title','venue'], 'nothing about the organizer';
  assert e @> '{"creative":true,"culture":false,"free":false,"price":15,"price_exact":true,"age":"all","handle":"makers.brunch","ours":false,"cancelled":false,"flyer":null}', 'values';
  assert (e->>'starts_at')::timestamptz = '2027-02-07 16:00+00', 'start';

  -- only approved and cancelled show, each until it's over
  foreach st in array array['pending','approved','declined','cancelled','removed','expired'] loop
    update cal_events set status = st where id = v;
    r := cal_list('2027-02-01', '2027-02-20', (select slug from cal_events where id = v), t0);
    assert jsonb_array_length(r->'events') = (st in ('approved','cancelled'))::int, st;
    assert st <> 'cancelled' or r->'events'->0->>'cancelled' = 'true', 'marked';
  end loop;
  update cal_events set status = 'approved' where id = v;
  assert jsonb_array_length(cal_list('2027-02-01', '2027-02-20', null, '2027-02-07 19:59+00')->'events') = 1, 'on until four hours after it starts';
  assert jsonb_array_length(cal_list('2027-02-01', '2027-02-20', (select slug from cal_events where id = v), '2027-02-07 20:00+00')->'events') = 0, 'then gone, link or not';
end $$;
rollback;

begin;
do $$
declare v uuid; w uuid; k text; today date := cal_day(now());
begin
  update cal_state set submit_on = true;
  v := pg_temp.submit(jsonb_build_object('date', today + 3), now()); perform pg_temp.act(v, 'approve', at => now());
  w := pg_temp.submit(jsonb_build_object('date', today + 3, 'help', array['promo']), now());

  -- counts, the way the page calls them
  set local role anon;
  foreach k in array array['view_creative','view_creative','view_culture','ticket','share','calendar','ours','clicks'] loop perform cal_count(k, v); end loop;
  perform cal_count('view_creative'); perform cal_count('ticket'); perform cal_count('ticket', w); perform cal_count('ticket', gen_random_uuid()); perform cal_count(null, v);
  set local role service_role;
  assert (select jsonb_object_agg(kind, n) from cal_counts) = '{"view_creative":3,"view_culture":1,"ticket":1,"share":1,"calendar":1,"ours":1}', 'known kinds, public events';
  assert (select bool_and(day = today) from cal_counts), 'today only';

  -- the numbers in the Tuesday preview
  perform pg_temp.press(pg_temp.signup('one@example.test', now() - interval '40 days'), now() - interval '40 days');
  perform pg_temp.press(pg_temp.signup('one@example.test', now()), now());
  perform pg_temp.press(pg_temp.signup('two@example.test', now()), now());
  perform pg_temp.signup('three@example.test', now());
  insert into cal_counts (day, kind, event_id, n) values (today - 31, 'ticket', v, 5);          -- too old to count
  assert cal_numbers() - 'state' = '{"people":2,"new_people":1,"submitted":2,"approved":1,"waiting":1,"help":1,
    "counts":{"view_creative":3,"view_culture":1,"ticket":1,"share":1,"calendar":1,"ours":1}}', 'numbers ' || cal_numbers()::text;
  assert cal_numbers()->'state' = '{"confirm_on":false,"submit_on":true,"is_open":false,"email_on":false}', 'switches';
  assert cal_numbers(now() + interval '31 days') @> '{"people":2,"new_people":0,"submitted":0,"approved":0,"waiting":1,"help":0,"counts":{}}', 'a month later';

  -- Brevo leaves out whoever bounced or marked us as spam, so we do too. Somebody who left and came back is in
  perform net_suppress('email', 'Two@example.test', 'bounced', 'test', now());
  assert cal_numbers() @> '{"people":1,"new_people":0}', 'one of two bounced';
  perform guide_unsubscribe('one@example.test', now() + interval '1 hour', now() + interval '1 hour');
  assert cal_numbers(now() + interval '1 hour')->>'people' = '0', 'the other one left';
  perform pg_temp.press(pg_temp.signup('One@example.test', now() + interval '2 hours'), now() + interval '2 hours');
  assert cal_numbers(now() + interval '2 hours')->>'people' = '1', 'and came back';
end $$;
rollback;

-- ---------- the watcher and the health check ----------
create function pg_temp.alerts() returns int language sql as $$ select count(*)::int from public.gnd_site_requests where service = 'Events alert' $$;

begin;
do $$
declare
  midnight timestamptz := '2027-02-20 05:00+00'; noon timestamptz := '2027-02-25 17:00+00'; h int; st text; r record;
  stopped text := 'Brevo stopped it, so some people may not have it yet. Open Brevo, find "GND events 2027-03" under suspended campaigns, and press Resume. It then only goes to people who didn''t get it. The review page notices by itself. If Brevo won''t resume it, press Stop on the review page.';
  gone text := 'It was deleted inside Brevo, so nobody can say who got it, and we don''t send another one. Press Stop on the review page to end these alerts.';
begin
  -- D10: the scheduler stops. One alert a day, not one an hour
  perform cal_watch(midnight);
  assert pg_temp.alerts() = 0, 'before the first run there is nothing to watch';
  update cal_state set last_tick_at = midnight;
  perform cal_watch(midnight + interval '1 hour');
  assert pg_temp.alerts() = 0, 'an hour is fine';
  perform cal_watch(midnight + interval '61 minutes');
  assert pg_temp.alerts() = 1, 'more than an hour isn''t';
  for h in 2..8 loop perform cal_watch(midnight + h * interval '1 hour'); end loop;
  assert pg_temp.alerts() = 1, 'the first one comes at once, and then the night stays quiet';
  assert (select message from gnd_site_requests) = 'The events calendar stopped running. The last run was February 20 at 12:00 AM. No emails go out until it runs again.', 'in plain words';
  for h in 9..80 loop
    perform cal_watch(midnight + h * interval '1 hour');
    assert pg_temp.alerts() = 2 + (h - 9) / 24, 'then one a day, at 9 AM, hour ' || h;
  end loop;

  -- Thursday noon and the monthly email isn't sent, stopped or skipped
  delete from gnd_site_requests;
  for h in 0..20 loop
    update cal_state set last_tick_at = noon + h * interval '1 hour';
    perform cal_watch(noon + h * interval '1 hour' - interval '1 second');
    assert h > 0 or pg_temp.alerts() = 0, 'not before noon';
    perform cal_watch(noon + h * interval '1 hour');
    assert pg_temp.alerts() = 1, 'hour ' || h;
  end loop;
  assert (select message from gnd_site_requests) like 'The monthly events email for March isn''t out yet. It''s missing.%', 'which month';
  update cal_state set last_tick_at = noon + interval '21 hours';
  perform cal_watch(noon + interval '21 hours');
  assert pg_temp.alerts() = 2, 'again at 9 AM on Friday, not at midnight';
  insert into cal_issues (month) values ('2027-03-01');
  foreach st in array array['planned','previewed','approved','held','stopped','sending','sent','failed','skipped'] loop
    update cal_issues set status = st, hold_reason = 'first';
    assert (cal_month_late(noon) is not null) = (st not in ('stopped','sent','skipped')), 'late while ' || st;
    assert cal_month_late(noon - interval '1 second') is null, 'nothing is late before noon';
  end loop;

  -- it only asks for what he can really do
  for r in select * from (values ('held', 'few_events', true, 'It''s held. Send it or stop it from the review link in the preview email.'),
      ('sending', null, true, 'It''s sending. Brevo hasn''t finished it. Nothing to press, we keep asking.'),
      ('sending', null, false, 'It''s sending. Its switch is off, so it only goes out if Brevo has it already.'),
      ('approved', null, false, 'It''s approved. Its switch is off, so it only goes out if Brevo has it already.'),       -- he pressed Send already
      ('failed', 'stopped_there', true, 'It''s failed. ' || stopped), ('failed', 'stopped_there', false, 'It''s failed. ' || stopped),
      ('failed', 'gone', true, 'It''s failed. ' || gone), ('failed', 'gone', false, 'It''s failed. ' || gone)) v(status, why, email_on, words) loop
    delete from gnd_site_requests;
    update cal_state set email_on = r.email_on, last_tick_at = noon;
    update cal_issues set status = r.status, hold_reason = r.why;
    perform cal_watch(noon);
    assert (select message from gnd_site_requests) = 'The monthly events email for March isn''t out yet. ' || r.words, r.status || ': ' || (select message from gnd_site_requests);
  end loop;
  -- from the 8th on no link opens, so there's nothing to press any more
  foreach h in array array[null, 7] loop
    delete from gnd_site_requests;
    update cal_state set last_tick_at = '2027-03-08 15:00+00';
    update cal_issues set status = 'failed', hold_reason = 'brevo', campaign_id = h;
    perform cal_watch('2027-03-08 15:00+00');
    assert (select message from gnd_site_requests) = 'The monthly events email for March didn''t finish in time, so this month is closed. Nothing to press.' || case when h is null then '' else ' Some people may have it.' end, 'closed: ' || (select message from gnd_site_requests);
  end loop;
  update cal_issues set status = 'sending';
  assert cal_month_late('2027-03-20 15:00+00') = '2027-03-01', 'still stuck after the 8th';
  delete from cal_issues;
  assert cal_month_late('2027-03-20 15:00+00') is null, 'a month from before we started is not late';
end $$;
rollback;

begin;
reset role;
insert into ops_tokens (name, token_hash) values ('gnd_request_alert', encode(extensions.digest('test-token', 'sha256'), 'hex')), ('other', encode(extensions.digest('other-token', 'sha256'), 'hex'));
set role service_role;
do $$
declare t0 timestamptz := '2027-02-25 17:00+00'; v uuid; bad text; r jsonb;
begin
  update cal_state set submit_on = true;
  set local role anon;                                            -- the way the health check calls it
  assert cal_feed('test-token', t0) = '{"tick_minutes":null,"waiting_48h":0,"failed_emails":0,"month_late":true}', 'not live yet';
  foreach bad in array array['other-token', '', null] loop
    begin perform cal_feed(bad, t0); assert false, 'let in';
    exception when invalid_authorization_specification then null; end;
  end loop;
  set local role service_role;
  update cal_state set last_tick_at = t0 - interval '14 minutes 59 seconds';
  v := pg_temp.submit('{"date":"2027-03-20"}', t0 - interval '48 hours'); perform pg_temp.submit('{"date":"2027-03-20"}', t0 - interval '47 hours');
  update cal_outbox set status = 'failed', claimed_at = t0 - interval '1 day';
  v := pg_temp.signup('x@example.test', t0, state => 'failed');
  update cap_signups set guide_claimed_at = t0 - interval '1 day' where id = v;
  insert into cal_issues (month, status) values ('2027-03-01', 'sent');
  assert cal_feed('test-token', t0) = '{"tick_minutes":14,"waiting_48h":1,"failed_emails":3,"month_late":false}', 'counts ' || cal_feed('test-token', t0)::text;
  assert cal_feed('test-token', t0 + interval '7 days')->>'failed_emails' = '0', 'a week later it stops asking';
end $$;
reset role;
update ops_tokens set revoked_at = now();
do $$ begin perform public.cal_feed('test-token'); assert false, 'revoked token let in'; exception when invalid_authorization_specification then null; end $$;
rollback;
set role service_role;

-- ---------- D1: the whole file ----------
-- Every name and argument the functions call by, so a rename breaks here and not live. And the public keys really are refused.
begin;
do $$
declare want text; f text;
begin
  foreach want in array array['cal_list(p_from,p_to,p_slug,p_now)','cal_count(p_kind,p_event)','cal_submit(p,p_now)','cal_decide(p_id,p_rev,p_action,p,p_now)','cal_event(p_id,p_now)',
    'cal_outbox_due(p_limit,p_now)','cal_outbox_claim(p_id,p_now)','cal_outbox_done(p_id,p_send_key,p_outcome,p_now)','cal_outbox_again(p_id)','cal_issue_plan(p_now)',
    'cal_issue_claim(p_month,p_now)','cal_issue_move(p_month,p_to,p_claim,p_set,p_now)','cal_issue_note(p_month,p_claim,p_set,p_now)','cal_open(p_month,p_claim)',
    'cal_issue_events(p_month,p_now)','cal_numbers(p_now)','cal_tick_begin(p_now)','cal_expire(p_now)','cal_flyers_due(p_limit)','cal_flyer_done(p_id,p_public,p_gone)',
    'cal_cleanup_due(p_now)','cal_cleanup(p_gone,p_now)','cal_contacts_add(p_limit,p_now)','cal_contact_add(p_kind,p_id,p_now)','cal_mirror_optouts(p_now)',
    'cal_alert(p_ref,p_message,p_now)','cal_watch(p_now)','cal_feed(p_token,p_now)','net_remove_contact(p_email)','guide_due(p_limit,p_now)','guide_claim(p_id,p_now)',
    'guide_done(p_id,p_send_key,p_outcome,p_message_id,p_now)','guide_confirm(p_token,p_now)','guide_unsubscribe(p_email,p_at,p_now)','cal_names_invites(p_version)',
    'mail_due_at(p_status,p_attempts,p_asked_again,p_claimed_at,p_created_at)'] loop
    assert (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = split_part(want, '(', 1)
            and proname || '(' || array_to_string(proargnames[1:pronargs], ',') || ')' = want) = 1, want;
    assert (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = split_part(want, '(', 1)) = 1, 'one version of ' || want;
  end loop;
  foreach f in array array['anon','authenticated'] loop
    execute 'set local role ' || f;
    foreach want in array array['select * from public.cal_events','insert into public.cal_state default values','update public.cal_issues set status = ''sent''',
      'delete from public.cal_outbox','select * from public.cal_counts','select public.cal_submit(''{}'')','select public.cal_decide(gen_random_uuid(), 1, ''approve'')',
      'select public.guide_claim(gen_random_uuid())','select public.net_remove_contact(''x@example.test'')','select public.cal_watch()'] loop
      begin execute want; assert false, f || ' could ' || want;
      exception when insufficient_privilege then null; end;
    end loop;
    set local role service_role;
  end loop;
end $$;
rollback;

-- ---------- one event, for the review page and the emails ----------
begin;
do $$
declare v uuid;
begin
  update cal_state set submit_on = true;
  v := pg_temp.submit();
  assert cal_event(v, '2027-01-12 15:00+00') = (select cal_full(e, '2027-01-12 15:00+00') from cal_events e where id = v), 'the same as everywhere else';
  assert cal_event(v)->>'organizer_email' = 'org@example.test' and cal_event(gen_random_uuid()) is null, 'everything about it, or nothing';
end $$;
rollback;
