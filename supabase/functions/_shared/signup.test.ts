// The whole sign-up trip, capture and guide together, on the test stage: real SQL, fake Brevo. Numbers are the spec's (section 11).
import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { CONSENT, handle as capture, SITE_CONFIG } from '../capture/handler.ts';
import { handle as guide } from '../guide/handler.ts';
import { stage } from './stage.ts';

type Stage = Awaited<ReturnType<typeof stage>>;
const ADA = 'ada@example.test', GUIDE_LIST = 7, EVENTS_LIST = 8, SECRET = { 'x-guide-secret': 'test-secret' };
const EVENTS = 'gnd-events-2027-01-v1-draft', LIST = 'gnd-list-2027-01-v1-draft', GUIDE = 'gnd-guide-2027-01-v1-draft';
const DECEMBER: Record<string, string> = { 'gnd-list-2026-12-v1-draft': LIST, 'gnd-guide-2026-12-v1-draft': GUIDE };   // the same forms, on a page opened before the change
const JOIN = 'gnd-join-2027-01-v1-draft', RSVP = 'gnd-rsvp-2027-01-v1-draft';
const FORMS: Record<string, string> = { 'events-calendar': EVENTS, 'events-organizer': EVENTS, 'free-guide': GUIDE, 'blog-newsletter': LIST, 'home-lets-build': LIST, 'list-page': JOIN, 'rsvp-page': RSVP };

async function open(confirmOn = true) {
  const s = await stage();
  await s.sql(`update cal_state set confirm_on = ${confirmOn}`);
  return s;
}
const signUp = (s: Stage, source = 'events-calendar', over = {}) => s.call(capture, 'capture', {
  site: 'gasnoir.digital', client_id: crypto.randomUUID(), email: ADA, consent: true, consent_version: FORMS[source], source, location: 'inline',
  page: '/' + source + '/', elapsed_ms: 5000, website: '', turnstile_token: 'tok', ...over,
});
const token = (s: Stage) => /[#?]t=([0-9a-f-]{36})/.exec(s.brevo.emails.at(-1)!.htmlContent)![1];
const press = (s: Stage, t = token(s)) => s.call(guide, 'guide/open', { token: t });
const retry = (s: Stage) => s.call(guide, 'guide/retry', {}, SECRET);
/* What runs every 15 minutes, in either order: the calendar's look at who left, and the retry. They start together, so nothing decides who's first. */
const quarter = async (s: Stage, retryFirst: boolean) => {
  s.wait(15);
  if (retryFirst) await retry(s);
  await s.rpc('cal_mirror_optouts');
  if (!retryFirst) await retry(s);
};
const leave = (s: Stage, at = s.now()) => s.call(guide, 'guide/unsubscribe', { event: 'unsubscribe', email: ADA, ts_event: Math.floor(at / 1000) }, SECRET);
const join = async (s: Stage, source = 'events-calendar') => { await signUp(s, source); await press(s); await s.rpc('cal_contacts_add', { p_limit: 50 }); };
const contact = async (s: Stage) => (await s.sql('select tags, email_status from net_contacts where email = $1', [ADA]))[0];
const leads = async (s: Stage) => (await s.sql('select kind, message from gnd_site_requests order by created_at')).map((r) => r.kind);
const DAY = 24 * 60;

Deno.test('B2 F4: calendar sign-up, press the button, on the events list only', async () => {
  await using s = await open();
  assertEquals((await signUp(s)).body, { ok: true, confirm: 'sent' });
  assertEquals([s.brevo.emails.length, s.brevo.emails[0].subject, s.brevo.contacts.size], [1, 'Confirm your email', 0]);
  assertMatch(s.brevo.emails[0].htmlContent, /href="https:\/\/gasnoir\.digital\/events\/confirm\/#t=[0-9a-f-]{36}"/);
  assertEquals((await press(s)).body, { state: 'confirmed' });
  const c = s.brevo.contacts.get(ADA)!;
  assertEquals([c.listIds, 'GUIDE_CODE' in c.attributes], [[EVENTS_LIST], false]);
});

Deno.test('F4: a guide reader who also joins the calendar keeps their guide code, and only the guide form joins the guide list', async () => {
  await using s = await open();
  await signUp(s, 'free-guide');
  const code = token(s);
  assertEquals(Object.keys((await press(s)).body), ['state', 'pdfUrl']);
  s.wait(5);
  await signUp(s);
  await press(s);
  assertEquals([s.brevo.contacts.get(ADA)!.listIds, s.brevo.contacts.get(ADA)!.attributes.GUIDE_CODE], [[GUIDE_LIST, EVENTS_LIST], code]);
});

Deno.test('B3 F29: without the press nobody joins anything, whichever form somebody typed the address into', async () => {
  await using s = await open();
  for (const source of ['events-calendar', 'blog-newsletter', 'free-guide']) await signUp(s, source);
  const visit = await guide(new Request('https://fn.example/guide/open?t=' + token(s), { headers: { Origin: 'https://gasnoir.digital' } }), s.env, s.fetch, s.later, s.now);
  assertEquals(visit.status, 405);
  s.wait(20);
  await retry(s);
  assertEquals(await s.rpc('cal_contacts_add', { p_limit: 50 }), { added: 0, failed: 0 });
  assertEquals([s.brevo.contacts.size, s.brevo.emails.length, await contact(s)], [0, 3, undefined]);
});

Deno.test('F5: unsubscribing before confirming counts, and the emailed link is old after that', async () => {
  await using s = await open();
  await signUp(s);
  s.wait(60);
  assertEquals((await leave(s)).status, 200);
  assertEquals((await press(s)).body, { state: 'old' });
  assertEquals([s.brevo.contacts.size, (await s.sql('select addr from net_suppressions'))[0].addr], [0, ADA]);
});

Deno.test('F6: a late unsubscribe leaves a newer confirmed sign-up alone, here and in Brevo, and so does the next retry', async () => {
  for (const firstNoticeFailed of [false, true]) {
    await using s = await open();
    await join(s);
    s.wait(8 * DAY);
    const left = s.now();
    s.brevo.contacts.get(ADA)!.emailBlacklisted = true;                                 // Brevo does this itself, then tells us
    if (firstNoticeFailed) { s.brevo.fail = 503; assertEquals((await leave(s, left)).status, 429); s.brevo.fail = 0; }
    s.wait(DAY);
    await join(s);
    s.wait(20);
    if (firstNoticeFailed) await retry(s);                                              // before Brevo calls again
    assertEquals((await leave(s, left)).status, 200);
    await retry(s);
    assertEquals(await s.sql('select unsubscribed_at is not null as left, sync_status from cap_signups order by created_at'),
      [{ left: true, sync_status: 'held' }, { left: false, sync_status: 'synced' }]);
    assertEquals([s.brevo.on(EVENTS_LIST), (await contact(s)).email_status], [[ADA], 'ok']);
  }
});

Deno.test('F15: a 24-hour Brevo outage loses no email, and nobody gets two', async () => {
  await using s = await open();
  s.brevo.fail = 503;
  await signUp(s);
  assertEquals(typeof (await signUp(s, 'free-guide', { email: 'bo@example.test' })).body.pdfUrl, 'string');
  for (let run = 0; run < 32 * 4; run++) {
    s.wait(15);
    if (run === 24 * 4) s.brevo.fail = 0;
    await retry(s);
  }
  assertEquals(s.brevo.emails.map((e) => e.to[0].email).sort(), [ADA, 'bo@example.test']);
});

Deno.test('F16: used, old and unknown links each get their own answer, and a guide reader always gets the PDF', async () => {
  await using s = await open();
  await signUp(s);
  assertEquals([(await press(s)).body, (await press(s)).body], [{ state: 'confirmed' }, { state: 'already' }]);
  s.wait(5);
  await leave(s);
  assertEquals((await press(s)).body, { state: 'old' });
  assertEquals(await press(s, crypto.randomUUID()), { status: 404, body: { error: 'link' } });
  await signUp(s, 'free-guide', { email: 'bo@example.test' });
  for (const state of ['confirmed', 'already']) {
    const { body } = await press(s);
    assertEquals([body.state, body.pdfUrl.includes('/guides/wheres-the-money.pdf')], [state, true]);
  }
});

Deno.test('F17: gasnoir.ca sign-ups get no email, even with the switch on', async () => {
  await using s = await open();
  CONSENT['test-gna'] = 'Yes, email me the drops. Gas Noir, 2 Test Ave, Toronto.';
  SITE_CONFIG['gasnoir.ca'].consentVersions.push('test-gna');
  s.turnstile.hostname = 'gasnoir.ca';
  const body = { site: 'gasnoir.ca', client_id: crypto.randomUUID(), email: ADA, consent: true, consent_version: 'test-gna', source: 'events-calendar', page: '/', elapsed_ms: 5000, turnstile_token: 'tok' };
  assertEquals((await s.call(capture, 'capture', body, { Origin: 'https://gasnoir.ca' })).body, { ok: true });
  s.wait(20);
  await retry(s);
  assertEquals([s.brevo.emails.length, (await s.sql('select guide_status from cap_signups'))[0].guide_status, await leads(s)], [0, 'none', []]);
});

Deno.test('F19: switch off, or unreadable → the sign-up is kept, no email, and Jerome gets the lead row', async () => {
  for (const broken of [null, /cal_state/]) {
    await using s = await open(broken !== null);
    s.broken = broken;
    assertEquals((await signUp(s)).body, { ok: true });
    assertEquals([s.brevo.emails.length, (await s.sql('select * from cap_signups')).length, await leads(s)], [0, 1, ['newsletter']]);
  }
});

Deno.test('F20: an answer lost on any try, the fifth included, still sends one email', async () => {
  for (let lost = 1; lost <= 5; lost++) {
    await using s = await open();
    const row = async () => (await s.sql('select guide_status as status, guide_attempts as tries from cap_signups'))[0];
    const next = (n: number) => { s.brevo.fail = n < lost ? 503 : 0; s.brevo.mute = n === lost; };      // refused until the one whose answer gets lost
    next(1);
    await signUp(s, lost % 2 ? 'events-calendar' : 'free-guide');
    for (let r = await row(); r.tries < lost; r = await row()) { next(r.tries + 1); s.wait(15); await retry(s); }
    assertEquals([s.brevo.emails.length, await row()], [1, { status: 'sending', tries: lost }]);
    s.brevo.mute = false;
    s.wait(15);
    await retry(s);
    assertEquals([s.brevo.emails.length, await row()], [1, { status: 'sent', tries: lost }]);
  }
});

Deno.test('F25: leaving on either side stops both: leave in February, confirm in March, leave again two weeks later', async () => {
  await using s = await open();
  await join(s);
  assert((await contact(s)).tags.includes('gasnoir-list-email'));
  s.at('2027-02-10T15:00:00Z');
  await leave(s);                                                                       // from the monthly email
  assertEquals([s.brevo.on(EVENTS_LIST), (await contact(s)).email_status], [[], 'unsubscribed']);
  s.at('2027-03-05T15:00:00Z');
  await join(s);
  assertEquals([s.brevo.on(EVENTS_LIST), (await contact(s)).email_status], [[ADA], 'ok']);
  s.at('2027-03-19T15:00:00Z');
  await s.rpc('net_opt_out', { p_email: ADA, p_at: new Date(s.now()).toISOString(), p_source: 'STOP' });     // from one of our own messages
  s.wait(15);
  assertEquals(await s.rpc('cal_mirror_optouts'), [ADA]);
  await retry(s);                                                                       // blocks them in Brevo
  assertEquals([s.brevo.on(EVENTS_LIST), (await contact(s)).email_status], [[], 'unsubscribed']);
});

Deno.test('F27: an old guide link pressed after an unsubscribe changes nothing', async () => {
  await using s = await open();
  await join(s, 'free-guide');
  s.wait(DAY);
  await leave(s);
  const before = [await s.sql('select * from cap_signups'), await s.sql('select * from net_suppressions'), structuredClone(s.brevo.contacts)];
  s.wait(DAY);
  const { body } = await press(s);
  assertEquals([body.state, typeof body.pdfUrl], ['old', 'string']);
  assertEquals([await s.sql('select * from cap_signups'), await s.sql('select * from net_suppressions'), s.brevo.contacts], before);
});

Deno.test('F28: someone who unsubscribed and came back for the guide alone gets no invites', async () => {
  await using s = await open();
  await join(s);
  s.wait(DAY);
  await leave(s);
  s.wait(DAY);
  await join(s, 'free-guide');
  const c = await contact(s);
  assertEquals([c.email_status, c.tags.includes('gasnoir-list-email'), s.brevo.on(GUIDE_LIST)], ['ok', false, [ADA]]);
});

Deno.test('sign-up: leaving works for someone who was never on the guide list, and takes them off the one they were on', async () => {
  await using s = await open();
  await join(s);
  s.wait(5);
  assertEquals((await leave(s)).status, 200);
  assertEquals([s.brevo.contacts.get(ADA)!.listIds, s.brevo.contacts.get(ADA)!.emailBlacklisted], [[], true]);
});

Deno.test('sign-up: once Brevo has blocked them, losing the connection on the list part does not ask for another call', async () => {
  await using s = await open();
  await join(s);
  s.wait(5);
  const real = s.fetch;
  s.fetch = ((url: string, init?: RequestInit) => /unlinkListIds/.test(String(init?.body)) ? Promise.reject(new TypeError('no connection')) : real(url, init)) as typeof fetch;
  assertEquals((await leave(s)).status, 200);
  assertEquals([s.brevo.on(EVENTS_LIST), (await s.sql('select sync_status from cap_signups'))[0].sync_status], [[], 'held']);
});

Deno.test('sign-up: pressing send again sends another, up to 3 a day, and the fourth goes out tomorrow', async () => {
  await using s = await open();
  const answers = [];
  for (let i = 0; i < 5; i++) { answers.push((await signUp(s)).body.confirm); s.wait(1); }
  assertEquals([answers, s.brevo.emails.length], [['sent', 'sent', 'sent', 'tomorrow', 'tomorrow'], 3]);
  s.wait(DAY);
  await retry(s);
  await retry(s);
  assertEquals(s.brevo.emails.length, 4);                                               // one waits for tomorrow, not two
  assertEquals((await press(s)).body, { state: 'confirmed' });
});

Deno.test('sign-up: the same sign-up sent twice sends one email and gets the same answer', async () => {
  await using s = await open();
  const again = { client_id: crypto.randomUUID() };
  for (let i = 0; i < 2; i++) assertEquals((await signUp(s, 'blog-newsletter', again)).body, { ok: true, confirm: 'sent' });
  assertEquals([s.brevo.emails.length, (await s.sql('select * from cap_signups')).length], [1, 1]);
});

Deno.test('sign-up: with a confirm email on its way, only the home page form still adds a lead row', async () => {
  await using s = await open();
  for (const source of ['events-calendar', 'events-organizer', 'blog-newsletter', 'list-page', 'rsvp-page']) await signUp(s, source, { email: source + '@example.test' });
  assertEquals(await leads(s), []);
  assertEquals((await signUp(s, 'home-lets-build')).body, { ok: true, confirm: 'sent' });
  assertEquals(await leads(s), ['newsletter']);
});

Deno.test('sign-up: each form takes only its own wording', async () => {
  await using s = await open();
  for (const [source, right] of Object.entries(FORMS)) for (const wording of [EVENTS, LIST, GUIDE, JOIN, RSVP, ...Object.keys(DECEMBER)]) {
    const r = await signUp(s, source, { email: source + '@example.test', consent_version: wording });
    assertEquals([r.status, r.body.error], (DECEMBER[wording] ?? wording) === right ? [200, undefined] : [400, 'consent_version'], source + ' ' + wording);
  }
});

Deno.test('sign-up: after five refused tries Jerome is told once which email it was', async () => {
  await using s = await open();
  s.brevo.fail = 503;
  await signUp(s);
  for (let run = 0; run < 40 * 4; run++) { s.wait(15); await retry(s); }
  const told = await s.sql('select message from gnd_site_requests');
  assertEquals(told.length, 1);
  assertMatch(told[0].message, /^The confirm email to ada@example\.test failed after 5 tries/);
});

Deno.test('sign-up: after a spam complaint or a bounce nothing brings them back, and a guide reader still gets the PDF', async () => {
  const told = (s: Stage, event: string) => s.call(guide, 'guide/unsubscribe', { event, email: 'Ada@Example.test', ts_event: Math.floor(s.now() / 1000) }, SECRET);
  for (const event of ['spam', 'hard_bounce']) {
    await using s = await open();
    await join(s);
    s.wait(DAY);
    s.broken = /net_suppress/;
    assertEquals((await told(s, event)).status, 429);
    s.broken = null;
    assertEquals(s.brevo.on(EVENTS_LIST), [ADA]);
    assertEquals((await told(s, event)).status, 200);
    assertEquals(s.brevo.on(EVENTS_LIST), [], event + ': no monthly email either');
    s.wait(DAY);
    for (const [source, pdf] of [['events-calendar', 'undefined'], ['free-guide', 'string']]) {
      await signUp(s, source);
      const { body } = await press(s);
      assertEquals([body.state, typeof body.pdfUrl], ['blocked', pdf], event + ' ' + source);
    }
    s.wait(20);
    await retry(s);
    const c = s.brevo.contacts.get(ADA)!;
    assertEquals([c.emailBlacklisted, c.listIds, s.brevo.on(EVENTS_LIST)], [true, [], []], event);
  }
  // the same when the complaint comes in after they pressed, while Brevo couldn't take them yet
  await using s = await open();
  await signUp(s);
  s.brevo.fail = 503;
  assertEquals((await press(s)).body, { state: 'confirmed' });
  await told(s, 'spam');
  s.brevo.fail = 0;
  s.wait(20);
  await retry(s);
  assertEquals([s.brevo.contacts.size, (await s.sql('select sync_status from cap_signups'))[0].sync_status], [0, 'held']);
});

Deno.test('sign-up: a complaint or a bounce takes them off the monthly email, also when Brevo is down, the notice is late, or only the contact list heard it', async () => {
  const told = (s: Stage, at: number) => s.call(guide, 'guide/unsubscribe', { event: 'spam', email: ADA, ts_event: Math.floor(at / 1000) }, SECRET);
  const off = async (s: Stage, why: string) => {
    const c = s.brevo.contacts.get(ADA)!;
    assertEquals([c.emailBlacklisted, c.listIds, (await s.sql('select distinct sync_status from cap_signups'))[0].sync_status], [true, [], 'held'], why);
    assertEquals((await s.sql('select reason from net_suppressions')).length, 1, why + ': nobody wrote down an unsubscribe that never happened');
  };
  {
    await using s = await open();
    await join(s);
    s.wait(DAY);
    s.brevo.fail = 503;
    assertEquals((await told(s, s.now())).status, 429);
    s.brevo.fail = 0;
    s.wait(15);
    await retry(s);                                                                     // Brevo never called again
    await off(s, 'Brevo was down');
  }
  {
    await using s = await open();
    await join(s);
    const complained = s.now() + 60_000;
    s.wait(8 * DAY);
    await join(s);
    s.wait(5);
    assertEquals((await told(s, complained)).status, 200);
    await off(s, 'late, after a newer sign-up');
  }
  {
    await using s = await open();
    await join(s);
    s.wait(DAY);
    await s.rpc('net_ingest_brevo', { p: { event: 'invalid_email', email: ADA, 'message-id': '<x>', ts_event: Math.floor(s.now() / 1000) } });
    assertEquals(s.brevo.on(EVENTS_LIST), [ADA]);
    s.wait(15);
    await s.rpc('cal_mirror_optouts');
    await retry(s);
    await off(s, 'an address that does not exist');
  }
});

Deno.test('sign-up: leaving right after confirming works when Brevo took them but its answer got lost', async () => {
  const ways: ((s: Stage) => Promise<unknown>)[] = [
    (s) => s.rpc('net_opt_out', { p_email: ADA, p_at: new Date(s.now()).toISOString(), p_source: 'STOP' }),     // from one of our own messages
    (s) => s.rpc('net_suppress', { p_channel: 'email', p_addr: ADA, p_reason: 'bounced', p_source: 'a blast', p_at: new Date(s.now()).toISOString() }),
    (s) => s.rpc('net_suppress', { p_channel: 'email', p_addr: ADA, p_reason: 'complained', p_source: 'a blast', p_at: new Date(s.now()).toISOString() }),
  ];
  for (const [i, goes] of ways.entries()) for (const retryFirst of [false, true]) {
    await using s = await open();
    await signUp(s);
    s.brevo.mute = true;
    assertEquals((await press(s)).body, { state: 'confirmed' });
    s.brevo.mute = false;
    const status = async () => (await s.sql('select sync_status from cap_signups'))[0].sync_status;
    assertEquals([s.brevo.on(EVENTS_LIST), await status()], [[ADA], 'pending']);
    s.wait(5);
    await goes(s);
    await quarter(s, retryFirst);
    assertEquals([s.brevo.on(EVENTS_LIST), s.brevo.contacts.get(ADA)!.emailBlacklisted, await status()], [[], true, 'held'], `${i}, retry first: ${retryFirst}`);
  }
});

Deno.test('sign-up: whoever came back while Brevo was down gets on the list, also when the old goodbye arrives in between', async () => {
  for (const source of ['events-calendar', 'free-guide']) for (const retryFirst of [false, true]) {
    await using s = await open();
    await join(s);
    s.wait(DAY);
    const left = Math.floor(s.now() / 1000);
    s.brevo.contacts.get(ADA)!.emailBlacklisted = true;                                 // Brevo does that by itself
    s.wait(DAY);
    await signUp(s, source);
    s.brevo.fail = 503;
    await press(s);
    await s.rpc('net_ingest_brevo', { p: { event: 'unsubscribed', email: ADA, 'message-id': '<x>', ts_event: left } });
    s.brevo.fail = 0;
    for (let i = 0; i < 3; i++) await quarter(s, retryFirst);
    const [row] = await s.sql('select sync_status, unsubscribed_at from cap_signups order by created_at desc limit 1'), brevo = s.brevo.contacts.get(ADA)!;
    assertEquals([s.brevo.on(EVENTS_LIST), brevo.emailBlacklisted, row.sync_status, row.unsubscribed_at], [[ADA], false, 'synced', null], `${source}, retry first: ${retryFirst}`);
  }
});

Deno.test('sign-up: hearing late that they left, after they came back, costs nobody their invites, and brings none to who came back for the guide', async () => {
  for (const source of ['events-calendar', 'free-guide']) {
    await using s = await open();
    await join(s);
    s.wait(DAY);
    const left = Math.floor(s.now() / 1000);                                            // both notices got stuck on the way
    s.wait(DAY);
    await join(s, source);
    s.wait(DAY);
    await s.rpc('net_ingest_brevo', { p: { event: 'unsubscribed', email: ADA, 'message-id': '<x>', ts_event: left } });
    assertEquals((await contact(s)).email_status, 'unsubscribed');
    s.wait(15);
    await s.rpc('cal_mirror_optouts');
    await retry(s);
    const c = await contact(s);
    assertEquals([c.email_status, c.tags.includes('gasnoir-list-email'), s.brevo.on(EVENTS_LIST)], ['ok', source === 'events-calendar', [ADA]], source);
    assertEquals((await s.sql('select * from net_suppressions')).length, 0);
  }
});

Deno.test('sign-up: a name typed as template code reaches Brevo without its brackets', async () => {
  await using s = await open();
  for (const source of ['events-calendar', 'free-guide']) {
    await signUp(s, source, { first_name: '{{contact}} {% if' });
    assert(!/[{}]/.test(s.brevo.emails.at(-1)!.htmlContent), source);
    assertMatch(s.brevo.emails.at(-1)!.htmlContent, /<p>Hi contact % if, /);
  }
});

// ---- /list/ and /rsvp/: the page saves the sign-up itself, and asks `capture` for the confirm email with the same id
const typed = (s: Stage, row = {}) => s.fetch('https://db.example/rest/v1/net_signups', { method: 'POST', headers: { apikey: 'the-public-one', Prefer: 'return=minimal' },
  body: JSON.stringify({ client_id: crypto.randomUUID(), kind: 'list', full_name: 'Ada Osei', email: ADA, consent_email: true, groups: ['food'], ...row }) });
const reach = async (s: Stage, ...audience: string[]) => (await s.sql(`select net_eligible(c, 'email', $2) as ok from net_contacts c where email = $1`, [ADA, audience]))[0]?.ok;
const added = (s: Stage) => s.rpc('cal_contacts_add', { p_limit: 50 });
/* What the page does: the sign-up itself, and the button asked for with the same id. */
const joins = async (s: Stage, source = 'list-page', row = {}) => {
  const client_id = crypto.randomUUID();
  await typed(s, { client_id, ...row });
  await signUp(s, source, { client_id, first_name: 'Ada' });
};

Deno.test('F33: from /list/, the button in the email turns a typed address into one we may write to, with everything they picked kept', async () => {
  await using s = await open();
  const client_id = crypto.randomUUID();
  assertEquals((await typed(s, { client_id })).status, 201);
  assertEquals((await signUp(s, 'list-page', { client_id, first_name: 'Ada' })).body, { ok: true, confirm: 'sent' });
  assertEquals([(await contact(s)).tags, await reach(s, 'all')], [['email-unconfirmed', 'food', 'twenty-pending'], false]);
  assertEquals([s.brevo.emails.length, s.brevo.emails[0].subject], [1, 'Confirm your email']);
  assertMatch(s.brevo.emails[0].htmlContent, /Hi Ada, one more step\. Press the button/);
  assertEquals((await press(s)).body, { state: 'confirmed' });
  assertEquals(await added(s), { added: 1, failed: 0 });
  assertEquals(await s.sql('select full_name, tags from net_contacts'), [{ full_name: 'Ada Osei', tags: ['events-calendar', 'food', 'gasnoir-list-email', 'twenty-pending'] }]);
  assertEquals([await reach(s, 'all'), await reach(s, 'food'), s.brevo.on(EVENTS_LIST), await leads(s)], [true, true, [ADA], []]);
});

Deno.test('F33: from /rsvp/, the email says what the button is for, and the event itself never waits for it', async () => {
  await using s = await open();
  await typed(s, { kind: 'rsvp', event_code: 'birthday-2027', join_email: true });
  assertEquals((await signUp(s, 'rsvp-page', { first_name: 'Ada' })).body, { ok: true, confirm: 'sent' });
  assertMatch(s.brevo.emails[0].htmlContent, /Hi Ada, you asked to hear about future events too\. Press the button/);
  assertEquals([await reach(s, 'rsvp-birthday-2027-email'), await reach(s, 'all')], [true, false]);
  await press(s);
  await added(s);
  assertEquals([await reach(s, 'rsvp-birthday-2027-email'), await reach(s, 'all')], [true, true]);
});

Deno.test('F33: a friend who was only a phone number signs up with their email: both the button and Jerome\'s yes work, in either order', async () => {
  for (const buttonFirst of [true, false]) {
    await using s = await open();
    await s.rpc('net_upsert_contact', { c: { full_name: 'Ada from church', phone: '+14165550123', source: 'vcard', tags: ['inner-circle'] } });
    await joins(s, 'list-page', { phone: '416 555 0123', consent_sms: true });
    const [{ id, status }] = await s.sql('select id, status from net_signups');
    assertEquals(status, 'needs_review');
    const button = async () => { assertEquals((await press(s)).body, { state: 'confirmed' }); assertEquals(await added(s), { added: 1, failed: 0 }); };
    const yes = async () => assertEquals((await s.sql('select net_approve_signup($1) as now', [id]))[0].now, 'promoted');
    if (buttonFirst) { await button(); await yes(); } else { await yes(); await button(); }
    assertEquals(await s.sql('select full_name, phone, email from net_contacts'), [{ full_name: 'Ada from church', phone: '+14165550123', email: ADA }], 'one person');
    const { tags } = await contact(s);
    for (const tag of ['inner-circle', 'gasnoir-list-email', 'gasnoir-list-sms', 'food', 'events-calendar']) assert(tags.includes(tag), tag);
    assert(!tags.includes('email-unconfirmed'));
  }
});

Deno.test('F33: Jerome\'s yes never joins two people because somebody typed the wrong address, also when its owner joins on their own', async () => {
  for (const known of [true, false]) for (const own of ['list-page', 'rsvp-page', null]) {
    await using s = await open();
    if (known) await join(s);                                                 // Ada is on the calendar's list already
    s.wait(10 * DAY);
    await s.rpc('net_upsert_contact', { c: { full_name: 'Ama', phone: '+14165550123', source: 'vcard', tags: ['inner-circle'] } });
    await joins(s, 'list-page', { full_name: 'Ama', phone: '416 555 0123', consent_sms: true });   // Ama's number with Ada's address: Ada ignores that button
    const [{ id }] = await s.sql('select id from net_signups');
    if (own) {
      s.wait(2 * DAY);
      await joins(s, own, own === 'rsvp-page' ? { kind: 'rsvp', event_code: 'birthday-2027', join_email: true } : {});
      assertEquals((await press(s)).body, { state: 'confirmed' });
      await added(s);
    }
    const said = (await s.sql('select net_approve_signup($1) as now', [id]))[0].now, why = JSON.stringify([known, own]);
    if (!known && !own) { assertEquals([said, await reach(s, 'all')], ['promoted', false], why); continue; }   // nobody else has that address: he took it for his friend, but it's no yes to the whole list
    assertEquals([said, await reach(s, 'inner-circle')], ['needs_review', false], why);
    assertEquals(await s.sql('select phone, email from net_contacts order by email'), [{ phone: null, email: ADA }, { phone: '+14165550123', email: null }], why);
  }
});

Deno.test('F33: a friend who first joined /list/ with only their email, then RSVPs with the phone Jerome has: his yes makes them one', async () => {
  await using s = await open();
  await s.rpc('net_upsert_contact', { c: { full_name: 'Ada from church', phone: '+14165550123', source: 'vcard', tags: ['inner-circle'] } });
  await joins(s);
  await press(s);
  await added(s);
  s.wait(3 * DAY);
  await joins(s, 'rsvp-page', { kind: 'rsvp', event_code: 'birthday-2027', phone: '416 555 0123', consent_sms: true, join_email: true });
  await press(s);
  await added(s);
  const yes = `select net_approve_signup(id) as now from net_signups where kind = 'rsvp'`;
  assertEquals((await s.sql(yes))[0].now, 'promoted');
  assertEquals(await s.sql('select full_name, phone, email from net_contacts'), [{ full_name: 'Ada from church', phone: '+14165550123', email: ADA }]);
  assertEquals([(await s.sql('select id from net_rsvps')).length, await reach(s, 'rsvp-birthday-2027-email'), await reach(s, 'all')], [1, true, true]);
});

Deno.test('F33: when the day is full, the button from /list/ comes tomorrow, also with a newsletter one already waiting', async () => {
  await using s = await open();
  for (let i = 0; i < 3; i++) { await signUp(s, 'free-guide'); s.wait(20); }
  assertEquals((await signUp(s, 'blog-newsletter')).body, { ok: true, confirm: 'tomorrow' });
  await typed(s);
  assertEquals((await signUp(s, 'list-page', { first_name: 'Ada' })).body, { ok: true, confirm: 'tomorrow' });
  s.wait(DAY + 60);
  await retry(s);
  for (const mail of s.brevo.emails.slice(3)) await press(s, /#t=([0-9a-f-]{36})/.exec(mail.htmlContent)![1]);
  await added(s);
  assertEquals([(await contact(s)).tags.includes('gasnoir-list-email'), await reach(s, 'all')], [true, true]);
});
