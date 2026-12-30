// deno test supabase/functions
import { assert, assertEquals } from 'jsr:@std/assert@1';
import { env, world } from '../_shared/fake.ts';
import { startFollowUps } from '../_shared/guide.ts';
import { handle } from './handler.ts';

const TOKEN = '22222222-2222-4222-8222-222222222222';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const signup = (over = {}) => ({
  id: crypto.randomUUID(), client_id: crypto.randomUUID(), site: 'gasnoir.digital', source: 'free-guide', email: 'ada@example.com', first_name: 'Ada', page: '/free/',
  guide_status: 'sent', guide_attempts: 1, guide_token: TOKEN, guide_send_key: crypto.randomUUID(), sync_status: 'held', created_at: ago(20), ...over,
});
const post = (route: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request('https://fn.example/guide/' + route, { method: 'POST', headers, body: JSON.stringify(body) });
const site = { Origin: 'https://gasnoir.digital' };
const secret = { 'x-guide-secret': 'test-secret' };

Deno.test('open: confirms the address once, starts the follow-ups once, returns the PDF', async () => {
  const w = world();
  w.rows.push(signup());
  for (let i = 0; i < 2; i++) {
    const r = await handle(post('open', { token: TOKEN }, site), env(), w.fetch, w.later);
    assertEquals(r.status, 200);
    assertEquals(r.headers.get('Access-Control-Allow-Origin'), site.Origin);
    assert((await r.json()).pdfUrl.startsWith('https://db.example/storage/v1/object/sign/guides/'));
  }
  await w.settle();
  assert(w.rows[0].doi_confirmed_at);
  assertEquals(w.rows[0].sync_status, 'synced');
  assertEquals(w.contacts.length, 1);
  assertEquals([w.contacts[0].email, w.contacts[0].listIds, w.contacts[0].updateEnabled], ['ada@example.com', [7, 8], true]);
  assertEquals(w.contacts[0].attributes.GUIDE_CODE, TOKEN);   // the day 3 and day 14 emails link to /free/?t=GUIDE_CODE
});

Deno.test('open: unknown or broken code → 404, wrong site → 403, a plain visit changes nothing', async () => {
  const w = world();
  w.rows.push(signup());
  for (const token of ['', 'x', '33333333-3333-4333-8333-333333333333', 5]) {
    assertEquals((await handle(post('open', { token }, site), env(), w.fetch, w.later)).status, 404);
  }
  assertEquals((await handle(post('open', { token: TOKEN }, { Origin: 'https://evil.example' }), env(), w.fetch, w.later)).status, 403);
  assertEquals((await handle(new Request('https://fn.example/guide/open?t=' + TOKEN, { headers: site }), env(), w.fetch, w.later)).status, 405);
  assertEquals((await handle(new Request('https://fn.example/guide/open', { method: 'OPTIONS', headers: site }), env(), w.fetch, w.later)).status, 204);
  assertEquals([w.rows[0].doi_confirmed_at, w.contacts.length], [undefined, 0]);
});

Deno.test('open: Brevo down → still confirmed, and retry adds them to the follow-ups later', async () => {
  const w = world({ brevo: 503 });
  w.rows.push(signup());
  assertEquals((await handle(post('open', { token: TOKEN }, site), env(), w.fetch, w.later)).status, 200);
  await w.settle();
  assertEquals([w.rows[0].sync_status, w.contacts.length], ['pending', 0]);
  w.brevo = 201;
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].sync_status, w.contacts.length], ['synced', 1]);
});

Deno.test('open: someone who has unsubscribed is not put back on the follow-ups', async () => {
  const w = world();
  w.rows.push(signup({ unsubscribed_at: ago(5) }));
  assertEquals((await handle(post('open', { token: TOKEN }, site), env(), w.fetch, w.later)).status, 200);
  await w.settle();
  assertEquals(w.contacts.length, 0);
});

Deno.test('retry: needs the secret, sends what is waiting, leaves the new, the sent and the unconfirmed alone', async () => {
  const w = world();
  w.rows.push(signup({ guide_status: 'pending', email: 'waiting@example.com' }), signup({ guide_status: 'pending', created_at: ago(1), email: 'new@example.com' }), signup());
  w.rows.push(signup({ guide_status: 'pending', unsubscribed_at: ago(5), email: 'left@example.com' }), signup({ site: 'gasnoir.ca', guide_status: 'none', guide_token: null, doi_confirmed_at: ago(5), sync_status: 'pending' }),   // never GND's list
    signup({ site: 'gasnoir.ca', guide_status: 'none', guide_token: null, doi_confirmed_at: ago(9), sync_status: 'pending', unsubscribed_at: ago(5) }));
  assertEquals((await handle(post('retry', {}), env(), w.fetch, w.later)).status, 403);
  assertEquals((await handle(post('retry', {}, { 'x-guide-secret': 'undefined' }), env({ GUIDE_SECRET: undefined }), w.fetch, w.later)).status, 403);
  assertEquals(w.emails.length, 0);
  assertEquals((await handle(post('retry', {}, secret), env(), w.fetch, w.later)).status, 200);
  assertEquals(w.emails.map((e) => e.to[0].email), ['waiting@example.com']);
  assertEquals([w.contacts.length, w.blocked.length], [0, 0]);
});

Deno.test('retry: Brevo took the email but its reply was lost → the person still gets one, not two', async () => {
  const w = world();
  w.rows.push(signup({ guide_status: 'pending', guide_attempts: 0 }));
  w.loseReply = true;
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].guide_status, w.emails.length], ['sending', 1]);
  w.loseReply = false;
  w.rows[0].guide_claimed_at = ago(12);
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].guide_status, w.emails.length], ['sent', 1]);
});

Deno.test('retry: Brevo refused the first try → the next one really sends', async () => {
  const w = world({ brevo: 503 });
  w.rows.push(signup({ guide_status: 'pending', guide_attempts: 0 }));
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  w.brevo = 201;
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].guide_status, w.emails.length], ['pending', 0]);   // every try waits its turn now
  w.rows[0].guide_claimed_at = ago(11);
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].guide_status, w.emails.length], ['sent', 1]);
});

Deno.test('retry: after 5 tries it stops and tells Jerome once', async () => {
  const w = world({ brevo: 503 });
  w.rows.push(signup({ guide_status: 'pending', guide_attempts: 4 }), signup({ guide_status: 'sending', guide_attempts: 5, guide_claimed_at: ago(11), email: 'stuck@example.com' }));
  for (let i = 0; i < 2; i++) await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals(w.rows.map((r) => r.guide_status), ['failed', 'failed']);
  assertEquals(w.alerts.length, 2);
  assert(w.alerts.every((a) => a.message.includes('5 tries')));
});

Deno.test('unsubscribe: needs the secret, marks every sign-up from that address, ignores other events', async () => {
  const w = world();
  w.rows.push(signup(), signup({ guide_token: null }), signup({ email: 'bo@example.com' }));
  const body = { event: 'unsubscribe', email: 'Ada@Example.com' };
  assertEquals((await handle(post('unsubscribe', body), env(), w.fetch, w.later)).status, 403);
  await handle(post('unsubscribe', { ...body, event: 'opened' }, secret), env(), w.fetch, w.later);
  assertEquals(w.rows.filter((r) => r.unsubscribed_at).length, 0);
  assertEquals((await handle(post('unsubscribe', body, secret), env(), w.fetch, w.later)).status, 200);
  assertEquals(w.rows.map((r) => !!r.unsubscribed_at), [true, true, false]);
});

Deno.test('unsubscribe: from the guide email (Brevo\'s other event name) → also off the follow-ups in Brevo', async () => {
  const w = world();
  w.rows.push(signup());
  const body = { event: 'unsubscribed', email: 'Ada@Example.com' };
  assertEquals((await handle(post('unsubscribe', body, secret), env(), w.fetch, w.later)).status, 200);
  assertEquals(w.blocked, [{ who: 'ada@example.com', emailBlacklisted: true }]);
  assertEquals(w.contacts.length + w.emails.length, 0);
  await handle(post('unsubscribe', { ...body, event: 'opened' }, secret), env(), w.fetch, w.later);
  assertEquals(w.blocked.length, 1);
});

Deno.test('unsubscribe: never opened the guide, so Brevo has no such contact → still recorded, still fine', async () => {
  const w = world({ brevo: 404 });
  w.rows.push(signup());
  assertEquals((await handle(post('unsubscribe', { event: 'unsubscribed', email: 'ada@example.com' }, secret), env(), w.fetch, w.later)).status, 200);
  assert(w.rows[0].unsubscribed_at);
});

Deno.test('unsubscribe: Brevo is down → recorded here at once, 429 so Brevo calls again, and retry blocks them later', async () => {
  const w = world({ brevo: 503 });
  w.rows.push(signup({ sync_status: 'synced', doi_confirmed_at: ago(15) }));
  const body = { event: 'unsubscribed', email: 'ada@example.com' };
  assertEquals((await handle(post('unsubscribe', body, secret), env(), w.fetch, w.later)).status, 429);
  assert(w.rows[0].unsubscribed_at);
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].sync_status, w.blocked.length], ['synced', 0]);
  w.brevo = 201;
  for (let i = 0; i < 2; i++) await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals([w.rows[0].sync_status, w.blocked.length], ['held', 1]);
});

Deno.test('unsubscribe: our database is down → 429, so Brevo calls again', async () => {
  const w = world();
  const down = ((u: string, i: RequestInit) => String(u).includes('/cap_signups') ? Promise.resolve(new Response('{}', { status: 503 })) : w.fetch(u, i)) as typeof fetch;
  assertEquals((await handle(post('unsubscribe', { event: 'unsubscribed', email: 'ada@example.com' }, secret), env(), down, w.later)).status, 429);
});

Deno.test('unsubscribe: done → the row leaves the follow-ups, and retry has nothing left to block', async () => {
  const w = world();
  w.rows.push(signup({ sync_status: 'synced', doi_confirmed_at: ago(15) }), signup({ sync_status: 'synced', doi_confirmed_at: ago(15), email: 'bo@example.com' }));
  await handle(post('unsubscribe', { event: 'unsubscribe', email: 'ada@example.com' }, secret), env(), w.fetch, w.later);
  assertEquals(w.rows.map((r) => r.sync_status), ['held', 'synced']);
  await handle(post('retry', {}, secret), env(), w.fetch, w.later);
  assertEquals(w.blocked.length, 1);
});

Deno.test('follow-ups: only letters, spaces, hyphens and apostrophes from the name box reach the day 3 and day 14 emails', async () => {
  for (const [typed, passed] of [['Ada', 'Ada'], ["O'Neil", "O'Neil"], ['Win at evil.com', undefined], ['http://evil', undefined], ['<b>Win</b>', undefined], ['<Ada>', 'Ada'], ['Ren\u00e9e O\u2019Neil-Roy', 'Ren\u00e9e O\u2019Neil-Roy'], ['evil&#46;com', undefined], ['evil&period;com&sol;win', undefined], ['Call 416 555 0199 to claim $500', undefined], ['x'.repeat(41), undefined]]) {
    const asked: Record<string, unknown>[] = [];
    const doFetch = ((_url: string, init: RequestInit) => { asked.push(JSON.parse(String(init.body))); return Promise.resolve(new Response('{}', { status: 201 })); }) as unknown as typeof fetch;
    const keys: Record<string, string> = { BREVO_API_KEY: 'test', BREVO_LIST_ID: '3' };
    await startFollowUps(() => Promise.resolve([]), { get: (k) => keys[k] }, doFetch, { id: '1', source: 'free-guide', email: 'ada@example.com', first_name: typed });
    assertEquals((asked[0].attributes as { FIRSTNAME?: string } | undefined)?.FIRSTNAME, passed);
  }
});
