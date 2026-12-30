// The 15-minute run, on the test stage. Numbers are the spec's (section 11).
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { stage } from '../_shared/stage.ts';
import { handle } from './handler.ts';

type Stage = Awaited<ReturnType<typeof stage>>;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const INBOX = 'jerome.gasnoirdigital@gmail.com', ORG = 'org@example.test', DAY = 24 * 60;

/* The same as somebody sending the form, without the web in between. */
async function event(s: Stage, over: Row = {}): Promise<string> {
  await s.sql('update cal_state set submit_on = true');
  return (await s.rpc('cal_submit', { p: {
    client_id: crypto.randomUUID(), title: 'Black Makers Brunch', date: '2027-02-07', start: '11:00', end: '', venue: '', area: 'Little Jamaica', views: ['creative'], price: 'free',
    age: 'all', name: 'Test Organizer', email: ORG, help: [], permission_text: 'Test wording.', permission_version: 'test', ...over,
  } })).id;
}
const decide = async (s: Stage, id: string, action: string, p: Row = {}) =>
  (await s.rpc('cal_decide', { p_id: id, p_rev: (await s.rpc('cal_event', { p_id: id })).rev, p_action: action, p })).result;
const signUp = (s: Stage, email: string, over: Row = {}) => {
  const row = { client_id: crypto.randomUUID(), site: 'gasnoir.digital', email, consent_text: 'Send me the monthly events email.', consent_version: 'gnd-events-2027-01-v1-draft', consented_at: s.now(),
    source: 'events-calendar', location: 'inline', page: '/events/', created_at: s.now(), doi_confirmed_at: s.now(), sync_status: 'synced', ...over } as Row;
  const cols = Object.keys(row);
  return s.sql(`insert into cap_signups (${cols}) values (${cols.map((c, i) => /_at$/.test(c) ? `to_timestamp($${i + 1}::float8 / 1000)` : '$' + (i + 1))})`, Object.values(row));
};
const tick = async (s: Stage) => (await s.call(handle, 'calendar/tick', {}, { 'x-guide-secret': 'test-secret' })).body.steps as Record<string, string>;
const run = async (s: Stage, minutes: number) => { for (let i = 0; i < minutes / 15; i++) { s.wait(15); await tick(s); } };
const subjects = (s: Stage) => s.brevo.emails.map((e) => e.subject.split(':')[0]);
const contacts = (s: Stage) => s.sql('select email, tags, net_last_opt_out(email) is not null as blocked from net_contacts order by email');

Deno.test('tick: only the scheduler may call it, and health says up or down', async () => {
  await using s = await stage();
  for (const headers of [{}, { 'x-guide-secret': 'guess' }]) assertEquals((await handle(new Request('https://fn.example/calendar/tick', { method: 'POST', headers: headers as HeadersInit }), s.env, s.fetch, s.later, s.now)).status, 403);
  await using bare = await stage({ GUIDE_SECRET: '' });
  assertEquals((await handle(new Request('https://fn.example/calendar/tick', { method: 'POST', headers: { 'x-guide-secret': '' } }), bare.env, bare.fetch, bare.later, bare.now)).status, 403);
  const health = () => handle(new Request('https://fn.example/calendar/health'), s.env, s.fetch, s.later, s.now);
  const up = await health();
  assertEquals([up.status, await up.json()], [200, { ok: true }]);
  s.broken = /rest\/v1/;
  assertEquals((await health()).status, 503);
});

Deno.test('tick: every step runs, and one that fails never stops the others', async () => {
  const steps = ['begin', 'leavers', 'month', 'letters', 'flyers', 'expire', 'contacts', 'cleanup'];
  const calls = ['cal_tick_begin', 'cal_mirror_optouts', 'cal_issue_plan', 'cal_outbox_due', 'cal_flyers_due', 'cal_expire', 'cal_contacts_add', 'cal_cleanup_due'];
  await using s = await stage();
  for (const [i, call] of calls.entries()) {
    s.wait(DAY);
    s.broken = new RegExp(call);
    assertEquals(await tick(s), Object.fromEntries(steps.map((name, n) => [name, n === i ? 'error' : 'ok'])), call);
  }
  assertEquals((await s.sql('select last_tick_at from cal_state'))[0].last_tick_at.getTime(), s.now());
});

Deno.test('F15: a 24-hour Brevo outage loses no letter, and nobody gets two', async () => {
  await using s = await stage();
  s.brevo.fail = 503;
  await event(s);
  await decide(s, await event(s, { title: 'Second Event', email: 'two@example.test' }), 'approve');
  await decide(s, await event(s, { title: 'Third Event', email: 'three@example.test' }), 'decline', { reason: 'It already happened.' });
  await run(s, DAY);
  s.brevo.fail = 0;
  await run(s, 8 * 60);
  assertEquals(s.brevo.emails.map((e) => [e.to[0].email, e.subject]).sort(),
    [[INBOX, 'New event: Black Makers Brunch'], ['three@example.test', 'About your event: Third Event'], ['two@example.test', 'Your event is approved: Second Event']]);
});

Deno.test('F20: an answer lost on any try, the fifth included, still sends one letter', async () => {
  for (let lost = 1; lost <= 5; lost++) {
    await using s = await stage();
    await event(s);
    const row = async () => (await s.sql('select status, attempts from cal_outbox'))[0];
    while ((await row()).attempts < lost) {
      const next = (await row()).attempts + 1;                                                             // refused until the one whose answer gets lost
      s.brevo.fail = next < lost ? 503 : 0;
      s.brevo.mute = next === lost;
      await run(s, 15);
    }
    assertEquals([s.brevo.emails.length, await row()], [1, { status: 'sending', attempts: lost }]);
    s.brevo.mute = false;
    await run(s, 15);
    assertEquals([s.brevo.emails.length, await row()], [1, { status: 'sent', attempts: lost }]);
  }
});

Deno.test('tick: without the Brevo key or the link secret, a letter waits and no try is used up', async () => {
  for (const name of ['BREVO_API_KEY', 'BREVO_SENDER', 'CAL_LINK_SECRET']) {
    await using s = await stage({ [name]: undefined });
    await event(s);
    assertEquals([(await tick(s)).letters, await s.sql('select status, attempts from cal_outbox')], ['ok', [{ status: 'pending', attempts: 0 }]], name);
  }
});

Deno.test('tick: one reminder after 48 hours, and an event nobody decided on closes when it is over', async () => {
  await using s = await stage();
  const id = await event(s);
  await run(s, 47 * 60);
  assertEquals(subjects(s), ['New event']);
  await run(s, 3 * DAY);
  assertEquals(subjects(s), ['New event', 'Still waiting for you']);
  assertMatch(s.brevo.emails[1].htmlContent, /came in on Tuesday, January 12.*review\/#e=/s);
  s.at('2027-02-07T20:00:00Z');                                                                            // 4 hours after it started
  await tick(s);
  assertEquals((await s.rpc('cal_event', { p_id: id })).status, 'expired');
});

Deno.test('F22: a new subscriber and an approved organizer land on the contact list once, nobody else does', async () => {
  await using s = await stage();
  await s.rpc('net_opt_out', { p_email: 'gone@example.test', p_at: '2027-01-01T00:00:00Z', p_source: 'STOP' });
  await signUp(s, 'subscriber@example.test');
  await signUp(s, 'reader@example.test', { source: 'free-guide', consent_version: 'gnd-guide-2026-12-v1-draft' });
  await signUp(s, 'typed@example.test', { doi_confirmed_at: null });
  await signUp(s, 'left@example.test', { unsubscribed_at: s.now() });
  await decide(s, await event(s), 'approve');
  await decide(s, await event(s, { email: 'gone@example.test' }), 'approve');
  await decide(s, await event(s, { email: 'spam@example.test' }), 'decline_quiet');
  await event(s, { email: 'waiting@example.test' });
  for (let i = 0; i < 2; i++) assertEquals((await tick(s)).contacts, 'ok');
  assertEquals(await contacts(s), [
    { email: 'gone@example.test', tags: ['organizer'], blocked: true },                                  // saved as an organizer, still off every email
    { email: ORG, tags: ['organizer'], blocked: false },
    { email: 'reader@example.test', tags: ['events-calendar'], blocked: false },
    { email: 'subscriber@example.test', tags: ['events-calendar', 'gasnoir-list-email'], blocked: false },
  ]);
});

Deno.test('F26: a removed contact stays gone after the next run, even with another approved event waiting', async () => {
  await using s = await stage();
  await decide(s, await event(s), 'approve');
  await tick(s);
  await decide(s, await event(s, { title: 'Second Event' }), 'approve');
  await s.sql(`select net_remove_contact('${ORG}')`);
  await run(s, 30);
  assertEquals(await contacts(s), []);
});

Deno.test('F25: somebody who left through our own messages is blocked in Brevo too, once it can be reached', async () => {
  await using s = await stage();
  s.brevo.contacts.set('ada@example.test', { email: 'ada@example.test', listIds: [7, 8], emailBlacklisted: false, attributes: {} });
  await signUp(s, 'ada@example.test');
  s.wait(60);
  const left = s.now();
  await s.rpc('net_opt_out', { p_email: 'ada@example.test', p_at: new Date(left).toISOString(), p_source: 'STOP' });
  s.brevo.fail = 503;
  s.wait(15);
  assertEquals([(await tick(s)).leavers, s.brevo.on(8)], ['error', ['ada@example.test']]);
  s.brevo.fail = 0;
  s.wait(15);
  assertEquals([(await tick(s)).leavers, s.brevo.on(7), s.brevo.on(8)], ['ok', [], []]);
  const [row] = await s.sql('select unsubscribed_at, sync_status from cap_signups');
  assertEquals([row.unsubscribed_at.getTime(), row.sync_status], [left, 'held']);                          // the time they really left
});

Deno.test('D8: once a day, events out of use for 90 days go with their flyers, and a file that will not go keeps its event', async () => {
  await using s = await stage();
  const put = async (over: Row) => {
    const id = await event(s, over), path = `${id}/0a1b2c3d.jpg`;
    s.files.set('cal-pending/' + path, new Uint8Array(1));
    await decide(s, id, 'edit', { flyer_path: path });
    return id;
  };
  const [gone, stuck, kept] = [await put({}), await put({ title: 'Stuck File' }), await put({ title: 'Approved Event' })];
  await decide(s, gone, 'decline_quiet');
  await decide(s, stuck, 'decline_quiet');
  await decide(s, kept, 'approve');
  await tick(s);
  s.wait(91 * DAY);
  const real = s.fetch;
  s.fetch = ((url: string, init?: RequestInit) => init?.method === 'DELETE' && String(init.body).includes(stuck) ? Promise.resolve(new Response(null, { status: 503 })) : real(url, init)) as typeof fetch;
  assertEquals((await tick(s)).cleanup, 'error');
  assertEquals((await s.sql('select id from cal_events order by title')).map((e) => e.id), [kept, stuck]);
  assertEquals([...s.files.keys()].filter((f) => f.startsWith('cal-')).sort(), [`cal-flyers/${kept}/0a1b2c3d.jpg`, `cal-pending/${kept}/0a1b2c3d.jpg`, `cal-pending/${stuck}/0a1b2c3d.jpg`].sort());
  s.fetch = real;
  s.wait(15);
  await tick(s);
  assertEquals((await s.sql('select id from cal_events')).length, 2);                                      // not again today
  s.wait(DAY);
  assertEquals([(await tick(s)).cleanup, (await s.sql('select id from cal_events')).length], ['ok', 1]);
});

Deno.test('tick: a flyer whose copy was made but never written down is sorted out by the next run', async () => {
  await using s = await stage();
  const id = await event(s), path = `${id}/0a1b2c3d.jpg`;
  s.files.set('cal-pending/' + path, new Uint8Array(1));
  await decide(s, id, 'approve', { flyer_path: path });
  s.broken = /cal_flyer_done/;
  assertEquals([(await tick(s)).flyers, s.files.has('cal-flyers/' + path)], ['error', true]);
  s.broken = null;
  assertEquals([(await tick(s)).flyers, (await s.rpc('cal_event', { p_id: id })).flyer], ['ok', path]);
  await decide(s, id, 'remove');
  s.broken = /storage/;
  assertEquals([(await tick(s)).flyers, (await s.rpc('cal_event', { p_id: id })).flyer], ['error', path]); // still there, and we know it
  s.broken = null;
  assertEquals([(await tick(s)).flyers, s.files.has('cal-flyers/' + path)], ['ok', false]);
  assert(s.files.has('cal-pending/' + path));
});
