// The monthly email on the test stage: the real rules in the database, and a Brevo that can fail, stay silent or stop halfway.
// Numbers are the spec's (section 11). Every test is about February 2027: preview Tuesday, January 26, send Thursday, January 28, both at 10 AM.
import { assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { handle as capture } from '../capture/handler.ts';
import { stage } from '../_shared/stage.ts';
import { handle } from './handler.ts';

type Stage = Awaited<ReturnType<typeof stage>>;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const TUESDAY = '2027-01-26T15:00:00Z', THURSDAY = '2027-01-28T15:00:00Z', EIGHTH = '2027-02-08T05:00:00Z', DAY = 24 * 60, NAME = 'GND events 2027-02';

const approve = (s: Stage, from: number, to: number) => s.sql(`insert into cal_events (client_id, slug, status, title, starts_at, area, in_creative, in_culture, is_free, permission_text, permission_version, organizer_name, organizer_email, decided_at)
  select gen_random_uuid(), 'event-' || i, 'approved', 'Event ' || i, '2027-02-03 23:00+00'::timestamptz + i * interval '1 day', 'Little Jamaica', true, false, true, 'Test wording.', 'test', 'Test Organizer', 'org@example.test', '2027-01-12' from generate_series(${from}, ${to}) i`);
async function join(s: Stage, n: number) {
  for (let i = 1; i <= n; i++) s.brevo.contacts.set(`p${i}@example.test`, { email: `p${i}@example.test`, listIds: [8], emailBlacklisted: false, attributes: {} });
  await s.sql(`insert into cap_signups (client_id, site, email, consent_text, consent_version, consented_at, source, page, created_at, doi_confirmed_at, sync_status)
    select gen_random_uuid(), 'gasnoir.digital', 'p' || i || '@example.test', 'Send me the monthly events email.', 'gnd-events-2027-01-v1-draft', '2027-01-12', 'events-calendar', '/events/', '2027-01-12', '2027-01-12', 'synced' from generate_series(1, ${n}) i`);
}
const tick = async (s: Stage) => (await s.call(handle, 'calendar/tick', {}, { 'x-guide-secret': 'test-secret' })).body.steps.month as string;
const run = async (s: Stage, minutes: number) => { for (let i = 0; i < minutes / 15; i++) { s.wait(15); await tick(s); } };
const at = (s: Stage, time: string) => { s.at(time); return tick(s); };
const month = async (s: Stage) => { const [r] = await s.sql("select status, hold_reason from cal_issues where month = '2027-02-01'"); return r?.hold_reason ? [r.status, r.hold_reason] : [r?.status]; };
const alerts = async (s: Stage) => (await s.sql("select message from gnd_site_requests where service = 'Events alert' order by created_at")).map((r) => r.message as string);
const isOpen = async (s: Stage) => (await s.sql('select is_open from cal_state'))[0].is_open;
const sentOnes = (s: Stage) => s.brevo.campaigns.map((c) => [c.name, c.status]);
const previews = (s: Stage) => s.brevo.emails.filter((e) => e.subject.startsWith('Preview: '));

/* Everything's in place for a normal month, unless the test says otherwise. */
async function ready({ events = 8, people = 3, first = false, emailOn = true, env = {} } = {}) {
  const s = await stage(env);
  await s.sql(`update cal_state set email_on = ${emailOn}`);
  if (!first) await s.sql("insert into cal_issues (month, status) values ('2027-01-01', 'sent')");
  if (events) await approve(s, 1, events);
  await join(s, people);
  return s;
}
/* The function dies at this call, or after this many: what it asked for before happened, and nothing after it does. `lost` = the call itself still arrives. */
function dies(s: Stage, where: RegExp | number, lost = false) {
  const real = s.fetch;
  let dead = false;
  s.fetch = (async (input: string, init: RequestInit = {}) => {
    const here = typeof where === 'number' ? !where-- : where.test(`${init.method} ${input}`);
    if (here && lost && !dead) await real(input, init);
    dead ||= here;
    if (dead) throw new Error('test: the function died here');
    return await real(input, init);
  }) as typeof fetch;
  return () => { s.fetch = real; };
}

Deno.test('F8: a normal month: preview on Tuesday, send on Thursday at 10, sent once Brevo says it finished', async () => {
  await using s = await ready();
  await at(s, '2027-01-26T14:45:00Z');
  assertEquals([await month(s), s.brevo.emails.length], [[undefined], 0]);
  await at(s, TUESDAY);
  assertEquals([await month(s), previews(s).map((e) => [e.to[0].email, e.subject])], [['previewed'], [['jerome.gasnoirdigital@gmail.com', 'Preview: February in Toronto, 8 events']]]);
  assertMatch(previews(s)[0].htmlContent, /it goes out Thursday, January 28 at 10 AM\..*3 people on our side, 3 in Brevo\./s);
  await at(s, '2027-01-28T14:45:00Z');
  assertEquals(sentOnes(s), []);
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s), s.brevo.campaigns[0].recipients.listIds, s.brevo.campaigns[0].subject], [['sending'], [[NAME, 'queued']], [8], 'February in Toronto: 8 community events']);
  await run(s, 60);
  assertEquals(await month(s), ['sending']);                                                               // queued isn't sent, and waiting isn't a try
  s.brevo.finish(1);
  await run(s, 15);
  assertEquals([await month(s), s.brevo.campaigns[0].reached.length, await alerts(s), previews(s).length, await isOpen(s)], [['sent'], 3, [], 1, false]);      // only the first ever opens the calendar
  const [r] = await s.sql("select recipients, cardinality(event_ids) as events, attempts from cal_issues where month = '2027-02-01'");
  assertEquals(r, { recipients: 3, events: 8, attempts: 0 });
  await run(s, 2 * 60);
  assertEquals(sentOnes(s), [[NAME, 'sent']]);
});

Deno.test('F8 F7 F10: no events, 7 events, the first ever, a late preview and no preview all hold, each with one alert that says why', async () => {
  const cases: [string, Parameters<typeof ready>[0], string[], RegExp][] = [
    ['few_events', { events: 7 }, [TUESDAY, THURSDAY], /Fewer than 8 events/],
    ['first', { first: true }, [TUESDAY, THURSDAY], /first one ever needs your Send/],
    ['late_preview', {}, ['2027-01-27T15:15:00Z', THURSDAY], /less than a day before/],                    // F10
    ['no_preview', {}, [THURSDAY], /didn't get to you in time/],                                           // F10 F31: Tuesday never ran
    ['no_events', { events: 0 }, [TUESDAY, THURSDAY], /isn't one approved event/],                         // his Send alone wouldn't help
    ['no_events', { events: 0, first: true }, [THURSDAY], /isn't one approved event/],
  ];
  for (const [reason, given, times, why] of cases) {
    await using s = await ready(given);
    for (const time of times) await at(s, time);
    await run(s, 2 * DAY);                                                                                 // a held month never goes by itself, not even once the preview is a day old
    assertEquals([await month(s), sentOnes(s), await isOpen(s), previews(s).length], [['held', reason], [], false, 1], reason);
    const told = await alerts(s);
    assertEquals(told.length, 1);
    assertMatch(told[0], why);
    assertMatch(told[0], /https:\/\/gasnoir\.digital\/events\/review\/#m=2027-02&t=[\w-]{32}$/);
  }
});

Deno.test('F10: a preview that failed five times is said on his phone, and Thursday brings the link it never did', async () => {
  await using s = await ready();
  const real = s.fetch;
  s.fetch = ((input: string, init: RequestInit = {}) => input.endsWith('/smtp/email') ? Promise.resolve(new Response(null, { status: 503 })) : real(input, init)) as typeof fetch;
  await at(s, TUESDAY);
  await run(s, 2 * DAY);
  assertEquals([await month(s), sentOnes(s), (await alerts(s)).length], [['held', 'no_preview'], [], 2]);
  assertEquals((await alerts(s))[0], 'The preview of the monthly email for February failed after 5 tries. The monthly email waits for your Send. Its link comes to your phone on Thursday.');
  assertMatch((await alerts(s))[1], /#m=2027-02&t=/);
});

Deno.test('F31: a scheduler that missed Tuesday or Thursday at 10 catches up on its next run', async () => {
  await using s = await ready();
  await at(s, '2027-01-26T20:30:00Z');
  assertEquals([await month(s), previews(s).length], [['previewed'], 1]);
  await at(s, '2027-01-28T23:30:00Z');
  assertEquals([await month(s), sentOnes(s)], [['sending'], [[NAME, 'queued']]]);
});

Deno.test('F9: an event cancelled on Wednesday is not in the email on Thursday, and an approved one is', async () => {
  await using s = await ready({ events: 8 });
  await at(s, TUESDAY);
  await s.sql("update cal_events set status = 'cancelled' where slug = 'event-3'");
  await approve(s, 9, 9);
  await at(s, THURSDAY);
  const { htmlContent } = s.brevo.campaigns[0];
  assertEquals(['event-2"', 'event-3"', 'event-9"'].map((x) => htmlContent.includes('?e=' + x)), [true, false, true]);
});

Deno.test('F12: with email_on off the preview still comes and says so, and nothing goes out', async () => {
  await using s = await ready({ emailOn: false });
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s), previews(s).length], [['previewed'], [], 1]);
  assertMatch(previews(s)[0].htmlContent, /The monthly email's switch is off/);
});

Deno.test('F12: switched off while Brevo is down: nothing goes when it comes back, a draft included, and no try is used up. Switched on again it goes once', async () => {
  for (const what of [/api\.brevo\.com/, /sendNow/]) {                                                     // Brevo is down altogether, or only refuses the last step
    await using s = await ready({ first: true });
    await at(s, TUESDAY);
    await s.rpc('cal_issue_move', { p_month: '2027-02-01', p_to: 'approved' });
    s.broken = what;
    await at(s, THURSDAY);
    await run(s, 60);
    const draft = sentOnes(s), tried = await s.sql('select status, attempts from cal_issues');
    assertEquals([draft, tried], [String(what).includes('sendNow') ? [[NAME, 'draft']] : [], [{ status: 'sending', attempts: 2 }]]);
    await s.sql('update cal_state set email_on = false, is_open = false, submit_on = false');              // the undo
    s.broken = null;
    await run(s, 2 * 60);
    assertEquals([sentOnes(s), await isOpen(s), await s.sql('select status, attempts from cal_issues')], [draft, false, tried]);
    await s.sql('update cal_state set email_on = true');
    await run(s, 60);
    assertEquals(sentOnes(s), [[NAME, 'queued']]);
  }
});

Deno.test('F12: switched off in the middle of a run: the draft stays a draft, and the calendar stays closed', async () => {
  await using s = await ready({ first: true });
  await at(s, TUESDAY);
  await s.rpc('cal_issue_move', { p_month: '2027-02-01', p_to: 'approved' });
  const real = s.fetch;
  s.fetch = (async (input: string, init: RequestInit = {}) => {
    const answer = await real(input, init);
    if (/\/emailCampaigns$/.test(input)) await s.sql('update cal_state set email_on = false');
    return answer;
  }) as typeof fetch;
  await at(s, THURSDAY);
  s.fetch = real;
  assertEquals([await month(s), sentOnes(s), await isOpen(s)], [['sending'], [[NAME, 'draft']], false]);
});

Deno.test('F1: a crash between making the campaign and saving its number, or between that and pressing send: one campaign, one send', async () => {
  for (const [where, lost] of [[/POST .*\/emailCampaigns$/, true], [/cal_open|sendNow/, false]] as [RegExp, boolean][]) {
    await using s = await ready();
    await at(s, TUESDAY);
    const back = dies(s, where, lost);
    await at(s, THURSDAY);
    back();
    assertEquals([await month(s), sentOnes(s)], [['sending'], [[NAME, 'draft']]]);
    await s.sql("update cal_events set title = 'New Name' where slug = 'event-1'");
    await run(s, 15);
    assertEquals([sentOnes(s), s.brevo.campaigns[0].htmlContent.includes('New Name')], [[[NAME, 'queued']], true]);       // refreshed before it goes
  }
});

Deno.test('F2: a crash after pressing send, or an answer that never came: the next run asks Brevo first, one send', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  const back = dies(s, /sendNow/, true);
  await at(s, THURSDAY);
  back();
  assertEquals([await month(s), sentOnes(s)], [['sending'], [[NAME, 'queued']]]);
  s.brevo.finish(1);
  await run(s, 60);
  assertEquals([await month(s), sentOnes(s), s.brevo.campaigns[0].reached.length], [['sent'], [[NAME, 'sent']], 3]);
});

Deno.test('D7 F1: a run that lost the month in the middle, or brings another campaign than the saved one, never presses send', async () => {
  for (const [meanwhile, saved, then] of [['claim_key = gen_random_uuid()', null, 'queued'], ['campaign_id = 99', 99, 'draft']]) {       // another run took it while Brevo was slow
    await using s = await ready();
    await at(s, TUESDAY);
    const real = s.fetch;
    s.fetch = (async (input: string, init: RequestInit = {}) => {
      const answer = await real(input, init);
      if (/\/emailCampaigns$/.test(input)) await s.sql(`update cal_issues set ${meanwhile} where month = '2027-02-01'`);
      return answer;
    }) as typeof fetch;
    await at(s, THURSDAY);
    s.fetch = real;
    assertEquals([sentOnes(s), (await s.sql("select campaign_id from cal_issues where month = '2027-02-01'"))[0].campaign_id], [[[NAME, 'draft']], saved]);
    await run(s, 15);
    assertEquals(sentOnes(s), [[NAME, then]]);
  }
});

Deno.test('F15: a 24-hour Brevo outage only makes the monthly email late', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  s.brevo.fail = 503;
  await at(s, THURSDAY);
  await run(s, DAY);
  assertEquals([await month(s), await alerts(s)], [['sending'], []]);
  s.brevo.fail = 0;
  await run(s, 8 * 60);
  assertEquals(sentOnes(s), [[NAME, 'queued']]);
});

Deno.test('F20: silence from Brevo on every call uses up the tries, then he is told, and what did go out is still found', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  s.brevo.mute = true;
  const tries = async () => { await run(s, 15); return Object.values((await s.sql("select attempts, asked_again from cal_issues where month = '2027-02-01'"))[0]); };
  assertEquals([await tries(), await tries()], [[0, true], [1, false]]);                                   // one more ask first, that isn't a try
  await run(s, 2 * DAY);
  assertEquals([await month(s), (await alerts(s)).length], [['failed', 'brevo'], 1]);
  s.brevo.finish(1);
  s.brevo.mute = false;
  await run(s, 15);
  assertEquals([await month(s), sentOnes(s)], [['sent'], [[NAME, 'sent']]]);
});

Deno.test('F3: not enough emails left: held, and guide emails still go', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  s.brevo.credits = 62;                                                                                    // 3 people and 60 spare would be 63
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s)], [['held', 'few_emails'], []]);
  await s.call(capture, 'capture', { site: 'gasnoir.digital', client_id: crypto.randomUUID(), email: 'ada@example.test', consent: true, consent_version: 'gnd-guide-2026-12-v1-draft', source: 'free-guide', location: 'inline',
    page: '/free/', elapsed_ms: 5000, website: '', turnstile_token: 'tok' });
  assertEquals(s.brevo.emails.at(-1)!.to[0].email, 'ada@example.test');
});

Deno.test('F3: Brevo saying "out of emails" at the last moment holds it too', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  const real = s.fetch;
  s.fetch = ((input: string, init: RequestInit = {}) => { if (/sendNow/.test(input)) s.brevo.credits = 0; return real(input, init); }) as typeof fetch;
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s)], [['held', 'few_emails'], [[NAME, 'draft']]]);
});

Deno.test('F8: nobody on the list holds it, and somebody who left on our side is off the list before it goes', async () => {
  await using s = await ready({ people: 1 });
  await at(s, TUESDAY);
  s.at('2027-01-28T14:59:00Z');
  await s.rpc('net_opt_out', { p_email: 'p1@example.test', p_at: '2027-01-28T14:58:00Z', p_source: 'STOP' });
  await at(s, THURSDAY);
  assertEquals([await month(s), s.brevo.on(8), sentOnes(s)], [['held', 'no_people'], [], []]);
});

Deno.test('F25: while somebody who left can not be blocked in Brevo, the monthly email waits', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await s.rpc('net_opt_out', { p_email: 'p1@example.test', p_at: '2027-01-26T15:00:00Z', p_source: 'STOP' });
  const real = s.fetch;
  s.fetch = ((input: string, init: RequestInit = {}) => init.method === 'PUT' && input.includes('/contacts/') ? Promise.resolve(new Response(null, { status: 503 })) : real(input, init)) as typeof fetch;
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s)], [['sending'], []]);
  s.fetch = real;
  await run(s, 15);
  assertEquals([sentOnes(s), s.brevo.on(8).length], [[[NAME, 'queued']], 2]);
});

Deno.test('F30: a campaign Brevo queued and then stopped is caught, not marked sent', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  s.brevo.finish(1, 'suspended', 0);
  await run(s, 60);
  assertEquals([await month(s), (await alerts(s)).length, sentOnes(s)], [['failed', 'stopped_there'], 1, [[NAME, 'suspended']]]);
});

Deno.test('F21: a campaign resumed and finished inside Brevo becomes sent, and nobody gets it twice', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  s.brevo.finish(1, 'suspended', 1);
  await run(s, 15);
  s.brevo.finish(1, 'in_process', 2);
  await run(s, 15);
  assertEquals(await month(s), ['failed', 'stopped_there']);
  s.brevo.finish(1);
  await run(s, 15);
  assertEquals([await month(s), sentOnes(s), s.brevo.campaigns[0].reached.length], [['sent'], [[NAME, 'sent']], 3]);
});

Deno.test('F13: on the 8th an email that never went is skipped, one Brevo still has is not, and a leftover draft never goes', async () => {
  await using s = await ready({ events: 7 });
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  await at(s, '2027-02-08T04:45:00Z');
  assertEquals(await month(s), ['held', 'few_events']);
  await at(s, EIGHTH);
  assertEquals([await month(s), sentOnes(s)], [['skipped'], []]);

  await using q = await ready();
  await at(q, TUESDAY);
  await at(q, THURSDAY);
  await at(q, EIGHTH);
  assertEquals(await month(q), ['sending']);
  q.brevo.finish(1);
  await run(q, 15);
  assertEquals(await month(q), ['sent']);

  await using b = await ready();                                                                           // he pressed Resume inside Brevo late on the 7th
  await at(b, TUESDAY);
  await at(b, THURSDAY);
  b.brevo.finish(1, 'suspended', 1);
  await run(b, 15);
  b.brevo.finish(1, 'in_process', 1);
  await at(b, EIGHTH);
  assertEquals(await month(b), ['failed', 'stopped_there']);
  b.brevo.finish(1);
  await run(b, 15);
  assertEquals(await month(b), ['sent']);

  await using d = await ready();
  await at(d, TUESDAY);
  const back = dies(d, /sendNow/);
  await at(d, THURSDAY);
  back();
  await at(d, EIGHTH);
  assertEquals([await month(d), sentOnes(d), await alerts(d)], [['skipped'], [[NAME, 'draft']], []]);
});

Deno.test('F13: Brevo still has it on the 8th and stops it after that: he hears that the month is closed, with nothing to press and no link, because it no longer opens', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  await at(s, EIGHTH);
  s.brevo.finish(1, 'suspended', 2);
  await run(s, 15);
  assertEquals([await month(s), await alerts(s)], [['failed', 'stopped_there'], ["The monthly events email for February didn't finish in time, so this month is closed. Nothing to press. Some people may have it."]]);
  await run(s, 60);
  assertEquals([await month(s), (await alerts(s)).length, s.brevo.campaigns.length], [['skipped'], 1, 1]);
});

Deno.test('tick: with one of its secrets missing the monthly step waits, and uses nothing up', async () => {
  for (const name of ['BREVO_API_KEY', 'BREVO_SENDER', 'BREVO_EVENTS_LIST_ID', 'CAL_LINK_SECRET']) {
    await using s = await ready({ env: { [name]: undefined } });
    assertEquals([await at(s, TUESDAY), await month(s)], ['ok', [undefined]], name);
  }
});

// ---- Jerome's buttons, on the review page
/* What the link in the preview opens. */
const link = (s: Stage) => ({ month: '2027-02', code: /review\/#m=2027-02&#38;t=([\w-]{32})"/.exec(previews(s)[0].htmlContent)![1] });
const look = (s: Stage, l: Row = link(s)) => s.call(handle, 'calendar/review', { kind: 'issue', ...l });
const press = async (s: Stage, action: string) => { const { result, issue } = (await s.call(handle, 'calendar/issue', { ...link(s), action })).body; return [result, issue.status]; };

Deno.test('F7: the first ever goes with his Send, on Thursday, and opens the calendar just before', async () => {
  await using s = await ready({ first: true });
  await at(s, TUESDAY);
  assertMatch(previews(s)[0].htmlContent, /The first one ever needs your Send/);
  assertEquals(await press(s, 'send'), ['ok', 'approved']);
  await run(s, DAY);
  assertEquals([sentOnes(s), await isOpen(s)], [[], false]);                                               // his yes doesn't make it early
  const real = s.fetch;
  let openWhenSent = false;
  s.fetch = (async (input: string, init: RequestInit = {}) => { if (/sendNow/.test(input)) openWhenSent = await isOpen(s); return await real(input, init); }) as typeof fetch;
  await at(s, THURSDAY);
  assertEquals([sentOnes(s), openWhenSent], [[[NAME, 'queued']], true]);
});

Deno.test('F7: his yes never covers no events, nobody on the list or too few emails, and a held first email leaves the calendar closed', async () => {
  for (const [reason, given, credits] of [['no_events', { events: 0 }, 300], ['no_people', { people: 0 }, 300], ['few_emails', {}, 10]] as [string, Row, number][]) {
    await using s = await ready({ first: true, ...given });
    await at(s, TUESDAY);
    await press(s, 'send');
    s.brevo.credits = credits;
    await at(s, THURSDAY);
    assertEquals([await month(s), sentOnes(s), await isOpen(s), (await alerts(s)).length], [['held', reason], [], false, 1], reason);
    s.wait(5);
    assertEquals(await press(s, 'send'), ['ok', 'approved']);
    await run(s, 15);
    assertEquals([await month(s), (await alerts(s)).length], [['held', reason], 2], reason);               // he tried again, so he hears again
  }
});

Deno.test('F8 F10: 7 events or no preview go with his Send, within one run', async () => {
  for (const [given, times] of [[{ events: 7 }, [TUESDAY, THURSDAY]], [{}, [THURSDAY]]] as [Row, string[]][]) {
    await using s = await ready(given);
    for (const time of times) await at(s, time);
    assertEquals(await press(s, 'send'), ['ok', 'approved']);
    await run(s, 15);
    assertEquals(sentOnes(s), [[NAME, 'queued']]);
  }
});

Deno.test('F12: with email_on off, even his Send waits for the switch', async () => {
  await using s = await ready({ emailOn: false });
  await at(s, TUESDAY);
  await press(s, 'send');
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s)], [['approved'], []]);
  await s.sql('update cal_state set email_on = true');
  await run(s, 15);
  assertEquals(sentOnes(s), [[NAME, 'queued']]);
});

Deno.test('F21: Stop works on a preview, a yes and a held month, ends the alerts, and Send brings it back', async () => {
  await using s = await ready({ events: 7 });
  await at(s, TUESDAY);
  assertEquals([await press(s, 'stop'), await press(s, 'stop'), await press(s, 'send'), await press(s, 'send'), await press(s, 'stop')],
    [['ok', 'stopped'], ['already', 'stopped'], ['ok', 'approved'], ['already', 'approved'], ['ok', 'stopped']]);
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s), await alerts(s)], [['stopped'], [], []]);

  await using q = await ready({ events: 7 });
  await at(q, TUESDAY);
  await at(q, THURSDAY);
  assertEquals([await month(q), await press(q, 'stop')], [['held', 'few_events'], ['ok', 'stopped']]);
  await run(q, 60);
  assertEquals([await month(q), sentOnes(q), (await alerts(q)).length, await q.rpc('cal_month_late')], [['stopped'], [], 1, null]);
});

/* Deleted inside Brevo: no number and no name finds it any more. Whoever got it still has it. */
const erase = (s: Stage) => { Object.assign(s.brevo.campaigns.at(-1)!, { id: 0, name: 'Deleted' }); };
const got = (s: Stage) => s.brevo.campaigns.flatMap((c) => c.reached);

Deno.test('F11: Brevo stopped it, or it is gone from there: he hears what to do, and Stop and then Send asks about that same one. Never a second campaign, never a second email', async () => {
  const STOPPED = /Brevo stopped it, so some people may not have it yet\. .*"GND events 2027-02" under suspended campaigns, and press Resume\..* If Brevo won't resume it, press Stop\. https/;
  const GONE = /It was deleted inside Brevo, so nobody can say who got it, and we don't send another one\. Press Stop to end these alerts\. https/;
  const ways: [string, RegExp, (s: Stage) => void][] = [                                                   // we never ask for Brevo's count, so one that's missing changes nothing
    ['stopped_there', STOPPED, (s) => s.brevo.finish(1, 'suspended', 0)],
    ['stopped_there', STOPPED, (s) => s.brevo.finish(1, 'suspended', 2)],
    ['stopped_there', STOPPED, (s) => s.brevo.finish(1, 'cancelled', 1)],
    ['gone', GONE, erase],
    ['gone', GONE, (s) => { s.brevo.finish(1, 'suspended', 2); erase(s); }],
    ['gone', GONE, (s) => { s.brevo.finish(1); erase(s); }],
  ];
  for (const [reason, words, happens] of ways) {
    await using s = await ready();
    await at(s, TUESDAY);
    await at(s, THURSDAY);
    happens(s);
    const have = got(s);
    await run(s, 15);
    const { can, has_campaign } = (await look(s)).body.issue, told = await alerts(s);
    assertEquals([await month(s), can, has_campaign, told.length, (await s.sql("select attempts from cal_issues where month = '2027-02-01'"))[0].attempts], [['failed', reason], ['stop'], true, 1, 0]);
    assertMatch(told[0], words);
    assertEquals([await press(s, 'retry'), await press(s, 'stop')], [['refused', 'failed'], ['ok', 'stopped']]);
    await run(s, DAY);
    assertEquals([await month(s), (await alerts(s)).length], [['stopped'], 1]);                            // Stop ends the alerts
    assertEquals([await press(s, 'send'), (await look(s)).body.issue.has_campaign], [['ok', 'approved'], true]);         // so the page says that we ask Brevo first
    await run(s, 60);
    assertEquals([await month(s), s.brevo.campaigns.length, got(s)], [['failed', reason], 1, have]);
  }
});

Deno.test('F11: resumed inside Brevo after he pressed Stop: his Send finds it going, and then sent. Nobody gets it twice', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  s.brevo.finish(1, 'suspended', 1);
  await run(s, 15);
  await press(s, 'stop');
  s.brevo.finish(1, 'in_process', 2);
  await press(s, 'send');
  await run(s, 15);
  assertEquals(await month(s), ['sending']);
  s.brevo.finish(1);
  await run(s, 15);
  assertEquals([await month(s), sentOnes(s), got(s).length], [['sent'], [[NAME, 'sent']], 3]);
});

Deno.test('F11: it was stopped, and then deleted inside Brevo: he hears that too', async () => {
  await using s = await ready();
  await at(s, TUESDAY);
  await at(s, THURSDAY);
  s.brevo.finish(1, 'suspended', 1);
  await run(s, 15);
  erase(s);
  await run(s, 30);
  assertEquals([await month(s), (await alerts(s)).length], [['failed', 'gone'], 2]);
});

Deno.test('F11: a draft is left, because Brevo ran out of emails or kept saying no: his button sends that same one, and if he deleted it nothing goes', async () => {
  const cases: [string[], string, (s: Stage) => Promise<unknown>][] = [
    [['held', 'few_emails'], 'send', async (s) => {                                                        // Brevo says so when we press send
      const real = s.fetch;
      s.fetch = ((input: string, init: RequestInit = {}) => { if (/sendNow/.test(input)) s.brevo.credits = 0; return real(input, init); }) as typeof fetch;
      await at(s, THURSDAY);
      s.fetch = real;
      s.brevo.credits = 300;
    }],
    [['failed', 'brevo'], 'retry', async (s) => { s.broken = /sendNow/; await at(s, THURSDAY); await run(s, 2 * DAY); s.broken = null; }],      // five times no
  ];
  for (const [waits, button, left] of cases) for (const deleted of [false, true]) {
    await using s = await ready();
    await at(s, TUESDAY);
    await left(s);
    assertEquals([await month(s), sentOnes(s)], [waits, [[NAME, 'draft']]]);
    if (deleted) erase(s);
    assertEquals(await press(s, button), ['ok', 'approved']);
    await run(s, 30);
    assertEquals([await month(s), sentOnes(s)], deleted ? [['failed', 'gone'], [['Deleted', 'draft']]] : [['sending'], [[NAME, 'queued']]]);
  }
});

Deno.test('F18: a test send goes to the test list only, and a finished one does not touch the real month', async () => {
  await using s = await ready({ first: true });
  s.brevo.contacts.set('own@example.test', { email: 'own@example.test', listIds: [9], emailBlacklisted: false, attributes: {} });
  const test = (headers: Record<string, string> = { 'x-guide-secret': 'test-secret' }, action = 'test') => s.call(handle, 'calendar/issue', { month: '2027-02', action }, headers);
  assertEquals([(await test({})).status, (await test({ 'x-guide-secret': 'guess' })).status, (await test(undefined, 'send')).status], [403, 403, 403]);
  assertEquals((await test()).body, { result: 'ok', issue: null, emails_left: 300 });
  assertEquals([sentOnes(s), s.brevo.campaigns[0].recipients.listIds, await s.sql('select * from cal_issues'), await isOpen(s)], [[['TEST 2027-01-12 10:00', 'queued']], [9], [], false]);
  s.brevo.finish(1);
  assertEquals([(await test({}, 'test-count')).status, (await test({ 'x-guide-secret': 'guess' }, 'test-count')).status], [403, 403]);
  assertEquals((await test(undefined, 'test-count')).body, { result: 'ok', issue: null, name: 'TEST 2027-01-12 10:00', status: 'sent', people: 1 });
  assertEquals([await s.sql('select * from cal_issues'), await isOpen(s)], [[], false]);
  await at(s, TUESDAY);
  assertMatch(previews(s)[0].htmlContent, /The first one ever needs your Send/);
  await press(s, 'send');
  await at(s, THURSDAY);
  assertEquals([await month(s), sentOnes(s)[1]], [['sending'], [NAME, 'queued']]);
  for (const env of [{ BREVO_TEST_LIST_ID: undefined }, { BREVO_TEST_LIST_ID: '8' }, { BREVO_TEST_LIST_ID: '7' }, { BREVO_EVENTS_LIST_ID: undefined }]) {      // missing, or the number of a real list
    await using bare = await ready({ env });
    for (const action of ['test', 'test-count']) {
      assertEquals([(await bare.call(handle, 'calendar/issue', { month: '2027-02', action }, { 'x-guide-secret': 'test-secret' })).body, bare.brevo.campaigns], [{ error: 'not-configured' }, []]);
    }
  }
});

Deno.test('F18: a no from Brevo is said with the question it was about, no test goes out without the emails left, and a count it leaves out is not a zero', async () => {
  await using s = await ready({ first: true });
  const test = async (action: string, month = '2027-02') => {
    const { status, body: { result, issue: _, ...more } } = await s.call(handle, 'calendar/issue', { month, action }, { 'x-guide-secret': 'test-secret' });
    return [status, result, more];
  };
  assertEquals(await test('test', '2027-05'), [200, 'refused', { why: 'no approved event in 2027-05', emails_left: 300 }]);
  s.broken = /v3\/account$/;
  assertEquals([await test('test'), s.brevo.campaigns], [[200, 'refused', { why: 'Brevo said 503 to GET /account' }], []]);
  s.broken = /sendNow$/;
  assertEquals([await test('test'), sentOnes(s)], [[200, 'refused', { why: 'Brevo said 503 to POST /emailCampaigns/1/sendNow' }], [['TEST 2027-01-12 10:00', 'draft']]]);
  s.broken = null;
  s.brevo.campaigns[0].name = NAME;                                                                        // a real name on the test list isn't a test
  assertEquals(await test('test-count'), [200, 'refused', { why: 'no TEST campaign on the test list' }]);
  s.brevo.campaigns[0].name = 'TEST';
  const real = s.fetch;
  s.fetch = (async (input: string, init: RequestInit = {}) => {
    const res = await real(input, init);
    return String(input).includes('statistics=') ? Response.json({ ...await res.json(), statistics: {} }) : res;
  }) as typeof fetch;
  assertEquals(await test('test-count'), [200, 'ok', { name: 'TEST', status: 'draft', people: null }]);
});

Deno.test('U4 B3: a monthly link opens its own month, changes nothing by itself, and stops on the 8th', async () => {
  await using s = await ready({ events: 7 });
  await at(s, TUESDAY);
  const before = await s.sql('select * from cal_issues'), { status, body: { issue, html } } = await look(s);
  assertEquals([status, await s.sql('select * from cal_issues')], [200, before]);
  assertEquals([issue.month, issue.status, issue.has_campaign, issue.first, issue.preview_at, issue.send_at, issue.people, issue.brevo_people, issue.can, issue.events.length],
    ['2027-02', 'previewed', false, false, TUESDAY, THURSDAY, 3, 3, ['send', 'stop'], 7]);
  assertMatch(issue.events[0].link, /^https:\/\/gasnoir\.digital\/events\/review\/#e=[0-9a-f-]{36}&t=[\w-]{32}$/);
  assertMatch(html, /<title>February in Toronto: 7 community events<\/title>/);
  for (const route of ['review', 'issue']) {
    const go = async (over: Row) => { const r = await s.call(handle, 'calendar/' + route, { kind: 'issue', action: 'send', ...link(s), ...over }); return [r.status, r.body.error]; };
    const eventCode = issue.events[0].link.split('&t=')[1];
    assertEquals([await go({ month: '2027-03' }), await go({ code: eventCode }), await go({ code: undefined })], [[403, 'link'], [403, 'link'], [403, 'link']]);
    s.at(EIGHTH);
    assertEquals(await go({}), [410, 'old']);
    s.at(TUESDAY);
  }
  s.brevo.fail = 503;
  assertEquals((await look(s)).body.issue.brevo_people, null);
  assertEquals([await press(s, 'party'), await month(s)], [['refused', 'previewed'], ['previewed']]);
});

/* The same dice for the same seed. */
function dice(seed: number) {
  return (sides: number) => {
    seed = (seed + 0x6D2B79F5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % sides;
  };
}

/* 12 months, up to 60 steps each, some of them past the 8th. More: SEED=500 MONTHS=300 deno test -A supabase/functions/calendar/issue.test.ts --filter "any order"
   Inside Brevo anything can happen to our campaign, with one exception that the spec accepts (section 13): sending a draft that isn't saved on our side yet. */
Deno.test('F11: whatever happens, in any order: one campaign goes out at most, nobody gets a month twice, and nothing goes without a yes or the rules', async () => {
  const from = Number(Deno.env.get('SEED') ?? 105), many = Number(Deno.env.get('MONTHS') ?? 12);
  let proved = 0;
  for (let seed = from; seed < from + many; seed++) {
    const roll = dice(seed), done: string[] = [], events = 7 + roll(2), first = !roll(3);
    await using s = await ready({ events, first });
    await at(s, TUESDAY);
    const { code } = link(s), sends: string[] = [], real = s.fetch;
    s.fetch = (async (input: string, init: RequestInit = {}) => {                                          // every campaign we pressed send on and Brevo took
      const c = s.brevo.campaigns.find((x) => input.endsWith(`/${x.id}/sendNow`)), draft = c?.status === 'draft';
      try { return await real(input, init); } finally { if (draft && c!.status === 'queued') sends.push(c!.name); }
    }) as typeof fetch;
    let yes = events === 8 && !first, gone = false;                                                        // the rules let it go by itself, until it's held, stopped or failed
    const push = (action: string) => async () => {
      const { result } = (await s.call(handle, 'calendar/issue', { month: '2027-02', code, action })).body;
      if (result === 'ok') { yes = action !== 'stop'; proved += Number(gone && yes); }
    };
    s.at('2027-01-28T14:45:00Z');
    for (let step = 0; step < 60; step++) {
      const [r] = await s.sql("select status, campaign_id from cal_issues where month = '2027-02-01'"), [{ email_on }] = await s.sql('select email_on from cal_state');
      if (['held', 'stopped', 'failed'].includes(r.status)) yes = false;
      if (['sent', 'skipped'].includes(r.status)) break;
      const [{ n: approved }] = await s.sql("select count(*)::int as n from cal_events where status = 'approved'"), c = s.brevo.campaigns.at(-1);
      const his = ['held', 'failed', 'stopped'].includes(r.status), trouble = s.brevo.fail || s.brevo.mute || s.brevo.credits < 63 || !approved || !email_on;
      const theirs = c?.id && (c.status !== 'draft' || r.campaign_id) ? c.id : 0, open = theirs && !['draft', 'sent'].includes(c!.status);
      const later = (minutes: number) => () => { s.wait(minutes); return tick(s); };
      const acts: [number, string, () => unknown][] = [                                                    // how often, what
        [his ? 2 : 5, 'a run', later(15)], [his ? 1 : 3, 'hours later, a run', later(60 * (1 + roll(12)))], [1, 'days later, a run', later(DAY * (1 + roll(4)))],
        [2, 'a run that dies', async () => { const back = dies(s, roll(25), !roll(2)); await later(15)(); back(); }],
        [his ? 3 : 1, 'Send', push('send')], [1, 'Stop', push('stop')], [his ? 3 : 1, 'Try again', push('retry')],
        [1, 'switch off', () => s.sql('update cal_state set email_on = false')], [1, 'Brevo down', () => { s.brevo.fail = 503; }], [1, 'answers lost', () => { s.brevo.mute = true; }],
        [1, 'few emails left', () => { s.brevo.credits = 10; }], [1, 'no events', () => s.sql("update cal_events set status = 'cancelled'")],
        [trouble ? 5 : 0, 'all back', async () => {
          Object.assign(s.brevo, { fail: 0, mute: false, credits: 300 });
          await s.sql("update cal_events set status = 'approved'");
          await s.sql('update cal_state set email_on = true');
        }],
        [open ? 3 : 0, 'stopped there', () => s.brevo.finish(theirs, roll(4) ? 'suspended' : 'cancelled', roll(3))], [open ? 1 : 0, 'resumed', () => s.brevo.finish(theirs, 'in_process', 1 + roll(2))],
        [theirs ? 1 : 0, 'finished there', () => s.brevo.finish(theirs)], [c?.id ? 1 : 0, 'deleted there', () => { erase(s); gone ||= !!sends.length; }],
      ];
      let n = roll(acts.reduce((sum, [often]) => sum + often, 0));
      const [, what, act] = acts.find(([often]) => (n -= often) < 0)!, before = sends.length;
      done.push(what);
      await act();
      const have = got(s), so = `seed ${seed}, after: ${done.join(', ')}`;
      assertEquals(have.length, new Set(have).size, 'somebody got it twice, ' + so);
      assertEquals([sends.length <= 1, sends.every((name) => name === NAME)], [true, true], 'more than one went out, ' + so);
      if (sends.length > before) assertEquals([yes, email_on, approved > 0, s.now() >= Date.parse(THURSDAY), s.now() < Date.parse(EIGHTH)], Array(5).fill(true), 'it went out and should not have, ' + so);
    }
  }
  assertEquals(proved > 1, true, `only ${proved} times he said yes after a sent one was deleted, so this proved nothing`);
});
