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
  assertEquals(await next(), [409, 'closed', undefined]);
  await s.sql('update cal_state set submit_on = true');
  assertEquals(await next(), [403, 'origin', undefined]);
  headers = { Origin: 'https://gasnoir.digital' };
  assertEquals(await next(), [413, 'too_large', undefined]);
  delete bad.flyer;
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
