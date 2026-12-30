-- Sends waiting guide emails every 15 minutes. Run once, after `guide` is deployed. Needs Jerome's yes.
-- First, Jerome adds one Vault secret in the Supabase dashboard: guide_secret = the same value as GUIDE_SECRET.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('guide-retry', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/guide/retry',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-guide-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'guide_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000)
$$);

-- Undo:  select cron.unschedule('guide-retry');
-- Check: select status_code, content from net._http_response order by created desc limit 3;   (want 200)
-- Stuck: select created_at, guide_status, guide_attempts from cap_signups
--          where guide_status in ('pending','sending','failed') and created_at < now() - interval '1 hour';
-- After fixing whatever broke, give the failed ones another go:
--        update cap_signups set guide_status = 'pending', guide_attempts = 0 where guide_status = 'failed';

-- Someone unsubscribed by replying or through the link in the guide email (it writes to Jerome). Do both, within 10 business days:
--   1. select guide_unsubscribe('THEIR EMAIL', 'WHEN THEY LEFT, like 2027-01-12 15:00-05');      the contact list hears about it too
--   2. If it answers {"newer": true}, they signed up again after that: stop here.
--      If not, in Brevo: Contacts, open that person, block them from email campaigns (never from single emails too), and take them
--      off "Free guide" and "Monthly events".
