import { assert, assertEquals, assertMatch } from 'jsr:@std/assert@1';
import { HERE, local } from './serve.ts';

const walk = (dir: string): string[] => [...Deno.readDirSync(dir)].flatMap((f) => f.isDirectory ? walk(dir + '/' + f.name) : [dir + '/' + f.name]);
const get = (site: Awaited<ReturnType<typeof local>>, path: string) => site.answer(new Request(HERE + path));

Deno.test('the local site: every page and script comes out with nothing live left in it', async () => {
  await using site = await local();
  const files = walk('.').filter((f) => /\.(html|js)$/.test(f) && !/^\.\/(tests|supabase)\//.test(f)).map((f) => f.slice(2));
  assert(files.includes('events/confirm/index.html') && files.includes('js/signup.js'));
  for (const f of files) {
    const res = await get(site, '/' + f);
    assertEquals(res.status, 200, f);
    const live = (await res.text()).match(/[^\n]{0,40}(supabase\.co|\/\/challenges\.cloudflare\.com|cloudflareinsights|https:\/\/gasnoir\.digital)/);
    assertEquals(live?.[0], undefined, f);
  }
});

Deno.test('the local site: addresses work the way they do on the real one, and nothing outside its folder is served', async () => {
  await using site = await local();
  for (const path of ['/', '/contact', '/events/confirm/', '/css/events.css?v=1']) assertEquals((await get(site, path)).status, 200, path);
  for (const path of ['/nothing-here', '/%2e%2e%2fnetwork-blast/db/net_001_core.sql', '/storage/v1/object/public/cal-pending/x.jpg']) assertEquals((await get(site, path)).status, 404, path);
  assertMatch(await (await get(site, '/nothing-here')).text(), /<title>/);
});

Deno.test('the local site: the calendar is open with sample events, their flyers load, and the public key gets only what the page needs', async () => {
  await using site = await local();
  const rpc = (name: string, body: unknown) => site.answer(new Request(HERE + '/rest/v1/rpc/' + name, { method: 'POST', headers: { apikey: 'the-public-one' }, body: JSON.stringify(body) }));
  const { open, events } = await (await rpc('cal_list', { p_from: '2027-02-01', p_to: '2027-04-01', p_slug: null })).json();
  assert(open && events.length > 10);
  const flyer = await get(site, '/storage/v1/object/public/cal-flyers/' + events[0].flyer);
  assertEquals([flyer.status, flyer.headers.get('Content-Type')], [200, 'image/svg+xml']);
  assertEquals((await rpc('cal_numbers', {})).status, 401);
  const ahead = events.find((e: { starts_at: string }) => Date.parse(e.starts_at) > Date.now());   // the sample dates pass one day, and a click on an old event doesn't count
  for (const kind of ['view_creative', 'ticket', 'ticket']) await rpc('cal_count', { p_kind: kind, p_event: kind === 'ticket' ? (ahead ?? events[0]).id : null });
  const board = await (await get(site, '/stage')).text();
  assertMatch(board, /events\/review\/#e=/);
  assert(board.includes(ahead ? 'ticket: 2, view_creative: 1' : 'view_creative: 1'), 'the counts');
});

Deno.test('the local site: a sign-up on /list/ shows on the stage, first without invites, then with them once the button was pressed', async () => {
  await using site = await local();
  const post = (path: string, body: unknown, headers = {}) => site.answer(new Request(HERE + path, { method: 'POST', headers, body: JSON.stringify(body) }));
  const client_id = crypto.randomUUID(), email = 'ada@example.test';
  assertEquals((await post('/rest/v1/net_signups', { client_id, kind: 'list', full_name: 'Ada <b>', email, consent_email: true, groups: [] }, { apikey: 'the-public-one', Prefer: 'return=minimal' })).status, 201);
  assertEquals(await (await post('/functions/v1/capture', { site: 'gasnoir.digital', client_id, email, consent: true, consent_version: 'gnd-join-2027-01-v1-draft', source: 'list-page', page: '/list/', elapsed_ms: 5000, turnstile_token: 't' })).json(), { ok: true, confirm: 'sent' });
  const board = async () => await (await get(site, '/stage')).text();
  assertMatch(await board(), /Ada &#?\w+;b&#?\w+;, ada@example\.test: does not get emails to the whole list/);
  const [, token] = /events\/confirm\/#t=([0-9a-f-]{36})/.exec(await board())!;
  assertEquals((await (await post('/functions/v1/guide/open', { token })).json()).state, 'confirmed');
  await site.answer(new Request(HERE + '/stage', { method: 'POST', body: new URLSearchParams({ tick: '1' }) }));
  assertMatch(await board(), /ada@example\.test: gets emails to the whole list/);
});
