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
