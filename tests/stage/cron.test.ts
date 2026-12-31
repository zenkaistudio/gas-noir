// The scheduler file, run on the test stage: what it schedules, and what each job does when its time comes.
import { assertEquals } from 'jsr:@std/assert@1';
import { handle } from '../../supabase/functions/calendar/handler.ts';
import { stage } from '../../supabase/functions/_shared/stage.ts';

// Stand-ins for pg_cron, pg_net and Vault. They only write down what they're asked.
const STANDINS = `do $do$ begin
  create schema cron; create schema net; create schema vault;
  create table cron.job (jobname text primary key, schedule text, command text);
  create function cron.schedule(text, text, text) returns void language sql as 'insert into cron.job values ($1, $2, $3)';
  create table net.asked (url text, headers jsonb, body jsonb, timeout_milliseconds int);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int) returns void language sql as 'insert into net.asked values ($1, $2, $3, $4)';
  create table vault.decrypted_secrets (name text, decrypted_secret text);
end $do$`;

Deno.test('D10: the two jobs are set, the 15-minute one gets the function to work, and the hourly one alerts once a day', async () => {
  await using s = await stage();
  await s.sql(STANDINS);
  await s.sql(`insert into vault.decrypted_secrets values ('guide_secret', $1)`, [s.env.get('GUIDE_SECRET')]);
  const file = (await Deno.readTextFile('supabase/ops/calendar-cron.sql')).replace(/^create extension .*$/gm, '');
  await s.sql(`do $do$ begin execute $file$${file}$file$; end $do$`);
  const jobs = await s.sql('select jobname, schedule, command from cron.job order by 1');
  assertEquals(jobs.map((j) => [j.jobname, j.schedule]), [['calendar-tick', '*/15 * * * *'], ['calendar-watch', '5 * * * *']]);

  await s.sql(jobs[0].command);
  const [asked] = await s.sql('select * from net.asked');
  assertEquals(asked.url, 'https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/calendar/tick');
  const { status, body } = await s.call(handle, asked.url, asked.body, asked.headers);
  assertEquals([status, new Set(Object.values(body.steps))], [200, new Set(['ok'])]);

  const alerts = async () => (await s.sql(`select count(*)::int as n from gnd_site_requests where service = 'Events alert'`))[0].n;
  // The job goes by the real clock, and on some days this month's email really is late. That alert is right, but not what's tested here.
  await s.sql(`insert into cal_issues (month, status) values (cal_month_now(now()), 'skipped')`);
  await s.sql('update cal_state set last_tick_at = now()');
  await s.sql(jobs[1].command);
  assertEquals(await alerts(), 0);
  await s.sql(`update cal_state set last_tick_at = now() - interval '61 minutes'`);
  await s.sql(jobs[1].command);
  await s.sql(jobs[1].command);
  assertEquals(await alerts(), 1);
});
