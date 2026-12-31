// The calendar's pages, on the test stage: real SQL, stand-ins for Brevo and Storage. Numbers are the spec's (section 11).
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { SAMPLE_JPEG, stage } from '../_shared/stage.ts';
import { handle } from './handler.ts';

type Stage = Awaited<ReturnType<typeof stage>>;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const INBOX = 'jerome.gasnoirdigital@gmail.com', ORG = 'org@example.test';
const form = (over: Row = {}) => ({
  client_id: crypto.randomUUID(), elapsed_ms: 5000, website: '', turnstile_token: 'tok', src: '', title: 'Black Makers Brunch', date: '2027-02-07', start: '11:00', end: '', venue: '', area: 'Little Jamaica',
  views: ['creative', 'culture'], price: 'exact', amount: '15', blurb: '', age: 'all', ticket_url: 'https://tickets.example/brunch', handle: '', name: 'Test Organizer', email: ORG,
  permission: true, permission_version: 'cal-permission-2027-01-v1-draft', help: [], flyer: null, ...over,
});

async function open() {
  const s = await stage();
  await s.sql('update cal_state set submit_on = true');
  return s;
}
const submit = (s: Stage, over: Row = {}) => s.call(handle, 'calendar/submit', form(over));
const pictures = (s: Stage, bucket: string) => [...s.files.keys()].filter((f) => f.startsWith(bucket)).map((f) => f.slice(bucket.length + 1));

Deno.test('submit: checks come in the order the spec gives them', async () => {
  await using s = await stage();
  const bad: Row = { website: 'x', elapsed_ms: 100, title: '', date: '2026-01-01', turnstile_token: '', flyer: 'x'.repeat(1_100_000) };
  let headers: Record<string, string> = { Origin: 'https://elsewhere.example' };
  const next = async () => { const r = await s.call(handle, 'calendar/submit', form(bad), headers); return [r.status, r.body.error, r.body.fields]; };
  assertEquals(await next(), [403, 'origin', undefined]);
  headers = { Origin: 'https://gasnoir.digital' };
  assertEquals(await next(), [413, 'too_large', undefined]);
  delete bad.flyer;
  assertEquals(await next(), [409, 'closed', undefined]);
  await s.sql('update cal_state set submit_on = true');
  assertEquals(await next(), [422, 'rejected', undefined]);
  delete bad.website;
  assertEquals(await next(), [429, 'too_fast', undefined]);
  bad.elapsed_ms = 3000;
  assertEquals(await next(), [400, 'fields', { title: 'missing', date: 'past' }]);
  delete bad.title, delete bad.date;
  assertEquals(await next(), [403, 'turnstile', undefined]);
  bad.turnstile_token = 'tok';
  s.turnstile.hostname = 'elsewhere.example';
  assertEquals(await next(), [403, 'turnstile', undefined]);
  assertEquals([await s.sql('select * from cal_events'), s.brevo.emails], [[], []]);
  s.turnstile.hostname = 'gasnoir.digital';
  assertEquals(await next(), [200, undefined, undefined]);
});

Deno.test('submit: with submissions off, the whole form is read before the answer. Live, an answer in the middle of a big flyer never arrives', async () => {
  await using s = await stage();
  const req = new Request('https://fn.example/calendar/submit', { method: 'POST', headers: { Origin: 'https://gasnoir.digital' }, body: JSON.stringify(form({ flyer: SAMPLE_JPEG })) });
  assertEquals([(await handle(req, s.env, s.fetch, s.later, s.now)).status, req.bodyUsed], [409, true]);
});

Deno.test('submit: the browser may ask first, only from our site, and nonsense is turned away', async () => {
  await using s = await open();
  const ask = (Origin: string, method = 'OPTIONS', body?: string) => handle(new Request('https://fn.example/calendar/submit', { method, headers: { Origin }, body }), s.env, s.fetch, s.later, s.now);
  const yes = await ask('https://gasnoir.digital'), no = await ask('https://elsewhere.example');
  assertEquals([yes.status, yes.headers.get('Access-Control-Allow-Origin'), no.status, no.headers.get('Access-Control-Allow-Origin')], [204, 'https://gasnoir.digital', 403, null]);
  assertEquals([(await ask('https://gasnoir.digital', 'GET')).status, (await ask('https://gasnoir.digital', 'POST', '{"a":')).status, (await ask('https://gasnoir.digital', 'POST', 'null')).status], [405, 400, 400]);
  assertEquals((await s.call(handle, 'calendar/constructor', {})).status, 404);
});

Deno.test('D3 D4: the same form twice is one event, and the sixth in a day is told so', async () => {
  await using s = await open();
  const again = { client_id: crypto.randomUUID() };
  for (let i = 0; i < 2; i++) assertEquals((await submit(s, again)).body, { ok: true, flyer: 'none' });
  assertEquals([(await s.sql('select * from cal_events')).length, s.brevo.emails.length], [1, 1]);
  for (let i = 0; i < 4; i++) await submit(s);
  const sixth = await submit(s);
  assertEquals([sixth.status, sixth.body], [429, { error: 'day_limit' }]);
  await submit(s, { email: 'other@example.test', help: ['flyers'] });
  assertEquals((await s.sql('select service, email from gnd_site_requests')), [{ service: 'Event help', email: 'other@example.test' }]);
});

Deno.test('submit: a flyer that fails never loses the event, and the same form can bring it again until Jerome decides', async () => {
  await using s = await open();
  const located = btoa(atob(SAMPLE_JPEG).replace('\xff\xd8', '\xff\xd8\xff\xe1\x00\x1eExif\0\0MM\0\x2a\0\0\0\x08\0\x01\x88\x25\0\x04\0\0\0\x01\0\0\0\0'));
  assertEquals((await submit(s, { flyer: located })).body, { ok: true, flyer: 'failed' });
  assertEquals([pictures(s, 'cal-'), s.brevo.emails[0].htmlContent.includes('No flyer.')], [[], true]);
  const again = { client_id: crypto.randomUUID(), flyer: SAMPLE_JPEG };
  s.broken = /object\/cal-pending/;
  assertEquals((await submit(s, again)).body.flyer, 'failed');
  s.broken = null;
  assertEquals([(await submit(s, again)).body.flyer, (await submit(s, again)).body.flyer, pictures(s, 'cal-pending').length], ['saved', 'saved', 1]);
  const late = { client_id: crypto.randomUUID() };
  await submit(s, late);
  const [{ id }] = await s.sql('select id from cal_events where client_id = $1', [late.client_id]);
  await s.rpc('cal_decide', { p_id: id, p_rev: 1, p_action: 'approve', p: {} });
  assertEquals([(await submit(s, { ...late, flyer: SAMPLE_JPEG })).body.flyer, pictures(s, 'cal-pending').length], ['failed', 1]);
});

Deno.test('submit: with a secret missing the form says so, and nothing is saved', async () => {
  for (const name of ['TURNSTILE_SECRET', 'CAL_LINK_SECRET', 'BREVO_API_KEY', 'BREVO_SENDER']) {
    await using s = await stage({ [name]: undefined });
    await s.sql('update cal_state set submit_on = true');
    assertEquals([await submit(s), (await s.sql('select * from cal_events')).length], [{ status: 503, body: { error: 'not-configured' } }, 0], name);
  }
});

// ---- reviewing and deciding
const FIELDS = { title: 'Black Makers Brunch', date: '2027-02-07', start: '11:00', end: '', venue: '', area: 'Little Jamaica', views: ['creative', 'culture'], price: 'exact', amount: '15', blurb: '', age: 'all', ticket_url: '', handle: '' };
const tick = (s: Stage) => s.call(handle, 'calendar/tick', {}, { 'x-guide-secret': 'test-secret' });
const to = (s: Stage, who: string) => s.brevo.emails.filter((e) => e.to[0].email === who).map((e) => e.subject);
const onPage = async (s: Stage, slug: string | null = null) => (await s.rpc('cal_list', { p_from: '2027-02-01', p_to: '2027-03-01', p_slug: slug })).events as Row[];
/* What the link in Jerome's last email opens. */
function link(s: Stage) {
  const [, id, code] = /review\/#e=([0-9a-f-]{36})&#38;t=([\w-]{32})"/.exec(s.brevo.emails.findLast((e) => e.to[0].email === INBOX)!.htmlContent)!;
  return { id, code };
}
const look = (s: Stage, l = link(s)) => s.call(handle, 'calendar/review', { kind: 'event', ...l });
const act = async (s: Stage, action: string, more: Row = {}, l = link(s)) => (await s.call(handle, 'calendar/decide', { ...l, rev: (await look(s, l)).body.event.rev, action, ...more })).body;

Deno.test('B1: submit, approve, see it live, and the organizer hears once', async () => {
  await using s = await open();
  assertEquals(await submit(s, { flyer: SAMPLE_JPEG }), { status: 200, body: { ok: true, flyer: 'saved' } });
  assertEquals([to(s, INBOX), to(s, ORG)], [['New event: Black Makers Brunch'], []]);
  const [mail] = s.brevo.emails, [flyer] = pictures(s, 'cal-pending');
  assert(mail.htmlContent.includes('https://tickets.example/brunch') && mail.htmlContent.includes('/object/sign/cal-pending/' + flyer));
  assertEquals([mail.replyTo.email, pictures(s, 'cal-flyers')], ['hello@gasnoir.digital', []]);

  const before = await s.sql('select * from cal_events'), seen = await look(s), e = seen.body.event;       // B3: opening it changes nothing
  assertEquals([await s.sql('select * from cal_events'), e.status, e.organizer_email, e.moves], [before, 'pending', ORG, ['approve', 'decline', 'decline_quiet', 'edit']]);
  assert(seen.body.flyer_url.startsWith(`https://db.example/storage/v1/object/sign/cal-pending/${flyer}?`));
  assertEquals(await onPage(s, e.slug), []);

  const yes = await act(s, 'approve', { fields: { ...FIELDS, title: 'Black Makers Brunch, Vol. 2', ours: true } });
  assertEquals([yes.result, yes.event.status, yes.event.title, yes.event.ours, yes.event.flyer], ['ok', 'approved', 'Black Makers Brunch, Vol. 2', true, flyer]);
  assertEquals([pictures(s, 'cal-flyers'), to(s, ORG)], [[flyer], ['Your event is approved: Black Makers Brunch, Vol. 2']]);
  assert(s.brevo.emails[1].htmlContent.includes(`https://gasnoir.digital/events/?e=${e.slug}"`));
  assertEquals([(await onPage(s)).length, (await onPage(s, e.slug)).length], [0, 1]);                      // still closed: only by its own link
  await s.sql('update cal_state set is_open = true');
  const [live] = await onPage(s);
  assertEquals([live.title, 'organizer_name' in live], ['Black Makers Brunch, Vol. 2', false]);

  const twice = await s.call(handle, 'calendar/decide', { ...link(s), rev: 1, action: 'approve' });        // a second tap, with the version it first saw
  assertEquals([twice.body.result, to(s, ORG).length], ['already', 1]);
});

Deno.test('U4: a review link opens its own event only, and stops 7 days after it', async () => {
  await using s = await open();
  await submit(s);
  const a = link(s);
  await submit(s);
  const b = link(s);
  for (const route of ['review', 'decide']) {
    const go = async (l: Row) => { const r = await s.call(handle, 'calendar/' + route, { kind: 'event', rev: 1, action: 'approve', ...l }); return [r.status, r.body.error]; };
    assertEquals([await go({ id: a.id, code: b.code }), await go({ id: a.id }), await go({})], [[403, 'link'], [403, 'link'], [403, 'link']]);
    s.at('2027-02-14T20:00:00Z');
    assertEquals(await go(a), [410, 'old']);
    s.at('2027-01-12T15:00:00Z');
  }
  assertEquals((await s.call(handle, 'calendar/review', { kind: 'event', ...a }, { Origin: 'https://elsewhere.example' })).body, { error: 'origin' });
  assertEquals(await s.sql('select distinct status from cal_events'), [{ status: 'pending' }]);
  await s.sql('delete from cal_events');
  assertEquals((await look(s, a)).status, 410);
});

Deno.test('decide: what changed since, what is refused and what is wrong with a field are all said, and change nothing', async () => {
  await using s = await open();
  await submit(s);
  const l = link(s), before = await s.sql('select * from cal_events');
  const go = async (more: Row) => (await s.call(handle, 'calendar/decide', { ...l, rev: 1, ...more })).body;
  assertEquals([(await go({ action: 'cancel' })).result, (await go({ action: 'party' })).result, (await go({ action: 'approve', rev: 7 })).result], ['refused', 'refused', 'changed']);
  assertEquals((await go({ action: 'decline' })).fields, { reason: 'missing' });
  assertEquals((await go({ action: 'decline', reason: 'x'.repeat(301) })).fields, { reason: 'length' });
  assertEquals((await go({ action: 'edit', fields: { ...FIELDS, title: 'ab', date: '2027-09-01' } })).fields, { title: 'length', date: 'far' });
  const flyer = await go({ action: 'approve', flyer: btoa('<svg/>') });
  assertEquals([flyer.result, flyer.fields, flyer.event.title], ['fields', { flyer: 'type' }, 'Black Makers Brunch']);
  assertEquals([(await go({ action: 'cancel', flyer: SAMPLE_JPEG })).result, pictures(s, 'cal-pending')], ['refused', []]);     // its flyer comes down again
  s.broken = /object\/cal-pending/;
  assertEquals(await go({ action: 'approve', flyer: SAMPLE_JPEG }), { error: 'server' });                     // a new flyer that can't be saved: no half change
  assertEquals([await s.sql('select * from cal_events'), to(s, ORG)], [before, []]);
});

Deno.test('decide: a new flyer replaces the old one, and a take-down removes it from the page at once', async () => {
  await using s = await open();
  await submit(s, { flyer: SAMPLE_JPEG });
  await act(s, 'approve');
  const [first] = pictures(s, 'cal-flyers');
  const { event, flyer_url } = await act(s, 'edit', { flyer: SAMPLE_JPEG });
  assert(event.flyer !== first && flyer_url.includes(event.flyer));
  assertEquals([pictures(s, 'cal-flyers'), pictures(s, 'cal-pending').length], [[event.flyer], 2]);
  await tick(s);
  assertEquals(pictures(s, 'cal-pending'), [event.flyer]);                                                 // the old private one is gone too
  assertEquals([(await act(s, 'cancel')).event.cancelled, pictures(s, 'cal-flyers')], [true, [event.flyer]]);
  await act(s, 'approve');
  assertEquals([(await act(s, 'remove')).event.flyer, pictures(s, 'cal-flyers')], [null, []]);
});

Deno.test('decide: with Storage down the event is approved without its flyer, and the next run brings it', async () => {
  await using s = await open();
  await submit(s, { flyer: SAMPLE_JPEG });
  for (const broken of [/object\/copy/, /storage/]) {
    s.broken = broken;
    const { result, event } = await act(s, 'approve');
    assertEquals([result, event.status, event.flyer, pictures(s, 'cal-flyers')], ['ok', 'approved', null, []]);
    s.broken = null;
    assertEquals((await tick(s)).body.steps.flyers, 'ok');
    assertEquals([(await look(s)).body.event.flyer, to(s, ORG).length], [pictures(s, 'cal-flyers')[0], 1]);
    await act(s, 'remove');
  }
});

Deno.test('F14: declined then approved: they hear the yes, and only the yes if the no had not gone yet', async () => {
  for (const [wentOut, heard] of [[true, ['About', 'Your']], [false, ['Your']]] as [boolean, string[]][]) {
    await using s = await open();
    await submit(s);
    s.brevo.fail = wentOut ? 0 : 503;
    assertEquals((await act(s, 'decline', { reason: 'Too far away.' })).event.decline_reason, 'Too far away.');
    s.brevo.fail = 0;
    assertEquals((await act(s, 'approve')).result, 'ok');
    for (let run = 0; run < 8; run++) { s.wait(15); await tick(s); }
    assertEquals(to(s, ORG).map((x) => x.split(' ')[0]), heard);
  }
  await using s = await open();
  await submit(s);
  await act(s, 'decline_quiet');
  s.wait(15);
  await tick(s);
  assertEquals(to(s, ORG), []);
});

Deno.test('F32: cancelled before the yes went out, then restored: they get their yes, once', async () => {
  await using s = await open();
  await submit(s);
  s.brevo.fail = 503;
  await act(s, 'approve');
  await act(s, 'cancel');
  s.brevo.fail = 0;
  s.wait(15);
  await tick(s);
  assertEquals(to(s, ORG), []);                                                                            // nobody hears yes about a cancelled event
  await act(s, 'approve');
  assertEquals(to(s, ORG).length, 1);
  await act(s, 'cancel');
  await act(s, 'approve');
  s.wait(15);
  await tick(s);
  assertEquals(to(s, ORG).length, 1);
});

Deno.test('decide: an email that failed five times reaches his phone, and "Send again" sends it', async () => {
  await using s = await open();
  await submit(s);
  s.brevo.fail = 503;
  await act(s, 'approve');
  assertEquals((await act(s, 'resend')).result, 'refused');                                                // it's still being tried
  for (let run = 0; run < 32 * 4; run++) { s.wait(15); await tick(s); }
  s.brevo.fail = 0;
  assertEquals((await look(s)).body.event.email, { kind: 'yes', status: 'failed' });
  assert((await s.sql('select message from gnd_site_requests'))[0].message.startsWith('The yes to the organizer for "Black Makers Brunch" failed after 5 tries'));
  assertEquals([(await act(s, 'resend')).result, to(s, ORG).length, (await look(s)).body.event.email.status], ['ok', 1, 'sent']);
});
