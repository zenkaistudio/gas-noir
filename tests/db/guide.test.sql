\set ON_ERROR_STOP on
create function pg_temp.signup(addr text, st text default 'pending') returns uuid language sql as $$
  insert into public.cap_signups (client_id, site, email, consent_text, consent_version, consented_at, source, page, guide_status, guide_token)
  values (gen_random_uuid(), 'gasnoir.digital', addr, 'Test wording for the guide.', 'test', now(), 'free-guide', '/free/', st, gen_random_uuid())
  returning id $$;
create function pg_temp.claims(p uuid) returns int language sql as $$ select count(*)::int from public.guide_claim(p) $$;

do $$
declare a uuid; b uuid; i int; waits interval[] := array['10 minutes','1 hour','6 hours','24 hours']::interval[];
begin
  -- one claim, and a row being sent can't be taken again
  a := pg_temp.signup('one@example.test');
  assert pg_temp.claims(a) = 1, 'first claim';
  assert pg_temp.claims(a) = 0, 'row already being sent';
  assert (select guide_status = 'sending' and guide_attempts = 1 from cap_signups where id = a), 'claim recorded';

  -- a send that died is asked again after 10 minutes, same key, and that isn't a new try
  update cap_signups set guide_claimed_at = now() - interval '11 minutes' where id = a;
  assert pg_temp.claims(a) = 1, 'stale claim retried';
  assert (select guide_attempts = 1 and guide_asked_again from cap_signups where id = a), 'still the first try';
  -- a refused one waits longer each time: 10 minutes, 1 hour, 6 hours, 24 hours, then it stops
  for i in 1..4 loop
    update cap_signups set guide_status = 'pending', guide_asked_again = false, guide_attempts = i,
      guide_claimed_at = now() - waits[i] + interval '1 minute' where id = a;
    assert pg_temp.claims(a) = 0, 'too early after try ' || i;
    update cap_signups set guide_claimed_at = now() - waits[i] where id = a;
    assert pg_temp.claims(a) = 1, 'due after try ' || i;
  end loop;
  assert (select guide_attempts = 5 from cap_signups where id = a), 'the fifth try';
  update cap_signups set guide_status = 'pending', guide_claimed_at = now() - interval '9 days' where id = a;
  assert pg_temp.claims(a) = 0, 'stops at 5';

  -- sent, plain list sign-ups and unsubscribed people are never taken
  assert pg_temp.claims(pg_temp.signup('sent@example.test', 'sent')) = 0, 'sent';
  assert pg_temp.claims(pg_temp.signup('list@example.test', 'none')) = 0, 'list only';
  b := pg_temp.signup('gone@example.test');
  update cap_signups set unsubscribed_at = now() where id = b;
  assert pg_temp.claims(b) = 0, 'unsubscribed';

  -- fourth request in a day from one address sends nothing, whatever the capitals
  for i in 1..3 loop assert pg_temp.claims(pg_temp.signup('same@example.test')) = 1, 'send ' || i; end loop;
  b := pg_temp.signup('Same@Example.test');
  assert pg_temp.claims(b) = 0, 'fourth';
  assert (select guide_status from cap_signups where id = b) = 'none', 'fourth is closed';
  assert pg_temp.claims(pg_temp.signup('same+1@example.test')) = 0, 'plus-tags are the same person';
  assert guide_person('A.da.L+news@GoogleMail.com') = 'adal@gmail.com' and guide_person('a.da@example.test') = 'a.da@example.test', 'dots are the same person too, at Gmail only';
  update cap_signups set guide_claimed_at = now() - interval '25 hours' where lower(email) = 'same@example.test';
  assert pg_temp.claims(pg_temp.signup('same@example.test')) = 1, 'next day is fine';

  -- 250 a day in total: the next one waits, then goes
  update cap_signups set guide_claimed_at = null;
  for i in 1..250 loop assert pg_temp.claims(pg_temp.signup('p' || i || '@example.test')) = 1, 'total ' || i; end loop;
  b := pg_temp.signup('late@example.test');
  assert pg_temp.claims(b) = 0, 'over the total';
  assert (select guide_status = 'pending' and guide_attempts = 0 from cap_signups where id = b), 'still waiting';
  update cap_signups set guide_claimed_at = now() - interval '25 hours' where email = 'p1@example.test';
  assert pg_temp.claims(b) = 1, 'goes when there is room';

  -- the function's role can do its job, browser keys get nothing
  assert has_table_privilege('service_role', 'cap_signups', 'select') and has_table_privilege('service_role', 'cap_signups', 'insert')
     and has_table_privilege('service_role', 'cap_signups', 'update'), 'function can write';
  assert not has_table_privilege('anon', 'cap_signups', 'select,insert,update,delete'), 'anon table';
  assert not has_function_privilege('anon', 'guide_claim(uuid,timestamptz)', 'execute'), 'anon claim';
  assert has_function_privilege('service_role', 'guide_claim(uuid,timestamptz)', 'execute'), 'function can claim';
  assert (select public from storage.buckets where id = 'guides') = false, 'pdf folder is private';
end $$;
select 'guide database rules: all passed' as result;
