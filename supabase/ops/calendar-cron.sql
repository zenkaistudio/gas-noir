-- Runs the events calendar. Run once, after `calendar` is deployed. Needs Jerome's yes.
--   calendar-tick   every 15 minutes: the function does everything timed. It uses the guide's Vault secret, guide_secret, which is already there.
--   calendar-watch  every hour, inside the database: alerts Jerome's phone when calendar-tick has stopped or the monthly email is late.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('calendar-tick', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/calendar/tick',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-guide-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'guide_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$$);

select cron.schedule('calendar-watch', '5 * * * *', $$select public.cal_watch()$$);

-- Undo:  select cron.unschedule('calendar-tick'); select cron.unschedule('calendar-watch');
--        update cal_state set last_tick_at = null;      so the health check says "not live yet" and not "stopped"
-- Check: select jobname, schedule, active from cron.job where jobname like 'calendar-%';            (want both, active)
--        select last_tick_at from cal_state;                                                        (want the last quarter of an hour)
--        select status_code, content from net._http_response order by created desc limit 5;         (want 200, and "ok" for every step)
--        select status, return_message, start_time from cron.job_run_details
--          where command like '%cal_watch%' order by start_time desc limit 3;                       (want succeeded)
