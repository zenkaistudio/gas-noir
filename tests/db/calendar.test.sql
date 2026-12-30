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
