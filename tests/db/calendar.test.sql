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
