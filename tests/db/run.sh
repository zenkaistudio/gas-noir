#!/bin/sh
# Database rules, checked in a throwaway Postgres. Touches nothing real. Needs Docker.
# The calendar builds on the contact list, so it needs that project's files too: NET_DB_DIR says where.
set -eu
cd "$(dirname "$0")/../.."
net=${NET_DB_DIR:-../../network-blast/db}
[ -f "$net/net_006_calendar_and_inner_circle.sql" ] || { echo "contact list files not found in $net, set NET_DB_DIR"; exit 1; }
name=gnd-guide-test-$$
docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=test postgres:16 >/dev/null
trap 'docker stop "$name" >/dev/null' EXIT
until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres -q; do sleep 1; done
q() { docker exec -i -e PGPASSWORD=test -e PGOPTIONS='-c client_min_messages=warning' "$name" psql -h 127.0.0.1 -U postgres -qAt -v ON_ERROR_STOP=1 "$@"; }
q < tests/db/stub.sql
q < supabase/migrations/20261218120000_cap_signups.sql
for f in "$net"/net_00[1-6]_*.sql; do q < "$f"; done
q < supabase/migrations/20270102090000_calendar.sql
q < supabase/migrations/20270102090000_calendar.sql   # twice: running it again must be harmless
q -v dates="$(cat tests/fixtures/event-dates.json)" < tests/db/calendar.test.sql   # first: it leaves nothing behind
echo "calendar database rules: all passed"
q < tests/db/guide.test.sql

# One address has one send left. The first claim is still open when the second arrives: only one may win.
q -c "truncate cap_signups; insert into cap_signups (client_id, site, email, consent_text, consent_version, consented_at, source, page, guide_status, guide_claimed_at)
  select gen_random_uuid(), 'gasnoir.digital', 'race@example.test', 'Test wording for the guide.', 'test', now(), 'free-guide', '/free/',
         case when n <= 2 then 'sent' else 'pending' end, case when n <= 2 then now() end from generate_series(1, 4) n"
set -- $(q -c "select id from cap_signups where guide_status = 'pending'")
q -c "begin; select count(*) from guide_claim('$1'); select pg_sleep(2); commit" > /dev/null &
sleep 1
q -c "select count(*) from guide_claim('$2')" > /dev/null
wait
won=$(q -c "select count(*) from cap_signups where guide_status = 'sending'")
[ "$won" = 1 ] || { echo "race: $won sends got through, expected 1"; exit 1; }
echo "two claims at once: one got through"

# D4: ten submissions at the same moment, while nothing can be saved yet. The limits must hold: 5 for one organizer, 40 for everyone.
submit() { q -c "select cal_submit(jsonb_build_object('client_id', gen_random_uuid(), 'title', 'Race test', 'date', cal_day(now()) + 30, 'start', '18:00', 'area', 'Leslieville',
  'views', array['culture'], 'price', 'free', 'name', 'Test Organizer', 'email', '$1', 'permission_text', 'Test wording.', 'permission_version', 'test'))" > /dev/null; }
ten_at_once() {
  q -c "begin; lock table cal_events in share mode; select pg_sleep(3); commit" > /dev/null &
  sleep 1
  for i in 0 1 2 3 4 5 6 7 8 9; do submit "$(printf "$1" $i)" & done
  wait
}
q -c "update cal_state set submit_on = true"
ten_at_once same@example.test
got=$(q -c "select count(*) from cal_events")
[ "$got" = 5 ] || { echo "D4: $got events from one organizer, expected 5"; exit 1; }
q -c "do \$\$ begin for i in 1..30 loop perform cal_submit(jsonb_build_object('client_id', gen_random_uuid(), 'title', 'Race test', 'date', cal_day(now()) + 30, 'start', '18:00', 'area', 'Leslieville',
  'views', array['culture'], 'price', 'free', 'name', 'Test Organizer', 'email', 'o' || i || '@example.test', 'permission_text', 'Test wording.', 'permission_version', 'test')); end loop; end \$\$"
ten_at_once new%s@example.test
got=$(q -c "select count(*) from cal_events")
[ "$got" = 40 ] || { echo "D4: $got events in a day, expected 40"; exit 1; }
echo "D4: ten submissions at once, both limits held"

# D5: two approvals at the same moment make one decision and one email
id=$(q -c "select id from cal_events limit 1")
q -c "begin; select cal_decide('$id', 1, 'approve')->>'result'; select pg_sleep(2); commit" > /dev/null &
sleep 1
second=$(q -c "select cal_decide('$id', 1, 'approve')->>'result'")
wait
got=$(q -c "select (select status || ' ' || rev from cal_events where id = '$id') || ' ' || count(*) from cal_outbox where event_id = '$id' and kind = 'yes'")
[ "$second, $got" = "already, approved 2 1" ] || { echo "D5: $second, $got"; exit 1; }
echo "D5: two approvals at once, one decision, one email"

# D7: two runs reach for the same month. One gets it
q -c "insert into cal_issues (month) values ('2027-03-01')"
q -c "begin; select count(*) from cal_issue_claim('2027-03-01'); select pg_sleep(2); commit" > /dev/null &
sleep 1
second=$(q -c "select count(*) from cal_issue_claim('2027-03-01')")
wait
[ "$second" = 0 ] || { echo "D7: both runs got the month"; exit 1; }
echo "D7: two runs at once, one got the month"
