import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { database } from './guide.ts';
import { SAMPLE_JPEG, stage } from './stage.ts';

type Stage = Awaited<ReturnType<typeof stage>>;
const brevo = (s: Stage, path: string, method = 'GET', body?: unknown) =>
  s.fetch('https://api.brevo.com/v3' + path, { method, headers: { 'api-key': 'test-brevo-key' }, body: body ? JSON.stringify(body) : undefined });
const person = { client_id: crypto.randomUUID(), site: 'gasnoir.digital', email: 'ada@example.test', consent_text: 'Yes, email me the news.', consent_version: 'test', consented_at: '2027-01-12T15:00:00Z', source: 'blog-newsletter', location: 'inline', page: '/blog/' };

Deno.test('stage: every test gets its own database, with the real rules and the stage clock', async () => {
  await using a = await stage();
  await using b = await stage();
  const [row] = await (await a.fetch('https://db.example/rest/v1/cap_signups', { method: 'POST', headers: { apikey: 'test-db-key' }, body: JSON.stringify(person) })).json();
  assertEquals(row.created_at.slice(0, 16), '2027-01-12T15:00');
  assertEquals((await b.sql('select * from cap_signups')).length, 0);
  assertEquals(await a.rpc('guide_claim', { p_id: row.id }), []);                     // no email is due for this row
});

Deno.test('stage: a wrong key has no rights, and an unknown address fails the test', async () => {
  await using s = await stage();
  const as = (apikey: string) => s.fetch('https://db.example/rest/v1/rpc/guide_due', { method: 'POST', headers: { apikey }, body: '{"p_limit":5}' });
  assertEquals((await as('test-db-key')).status, 200);
  assertEquals((await as('someone-else')).status, 401);
  const t = await stage();
  await assertRejects(() => t.fetch('https://somewhere.example/'), Error, 'unexpected call');
  await assertRejects(() => t[Symbol.asyncDispose](), Error, 'somewhere.example');
});

Deno.test('stage: Brevo takes one send key once in 30 minutes, and can fail, stay silent or run out', async () => {
  await using s = await stage();
  const send = (idempotencyKey: string) => brevo(s, '/smtp/email', 'POST', { to: [{ email: 'a@example.test' }], headers: { idempotencyKey } });
  assertEquals((await send('k1')).status, 201);
  assertEquals((await (await send('k1')).json()).code, 'duplicate_parameter');
  s.wait(31);
  assertEquals((await send('k1')).status, 201);
  s.brevo.fail = 500;
  assertEquals((await send('k2')).status, 500);
  s.brevo.fail = 0;
  assertEquals((await send('k2')).status, 400);                                       // the refused key is used up
  s.brevo.mute = true;
  await assertRejects(() => send('k3'));
  s.brevo.mute = false;
  assertEquals(s.brevo.emails.length, 3);
  s.brevo.credits = 0;
  assertEquals((await send('k4')).status, 402);
});

Deno.test('stage: a Brevo campaign goes to the people on its list, all of them or only some, and one that goes on skips who has it', async () => {
  await using s = await stage();
  for (const email of ['a@example.test', 'b@example.test', 'c@example.test']) await brevo(s, '/contacts', 'POST', { email, listIds: [8], updateEnabled: true });
  assertEquals((await brevo(s, '/contacts/c%40example.test?identifierType=email_id', 'PUT', { emailBlacklisted: true })).status, 204);
  assertEquals((await (await brevo(s, '/contacts/lists/8')).json()).uniqueSubscribers, 2);
  const { id } = await (await brevo(s, '/emailCampaigns', 'POST', { name: 'one', subject: 's', htmlContent: 'h', recipients: { listIds: [8] } })).json();
  s.brevo.credits = 1;
  assertEquals((await brevo(s, `/emailCampaigns/${id}/sendNow`, 'POST')).status, 402);
  s.brevo.credits = 300;
  assertEquals((await brevo(s, `/emailCampaigns/${id}/sendNow`, 'POST')).status, 204);
  assertEquals((await (await brevo(s, '/emailCampaigns?status=queued')).json()).campaigns[0].name, 'one');
  s.brevo.finish(id, 'suspended', 1);
  const c = await (await brevo(s, `/emailCampaigns/${id}?statistics=globalStats`)).json();
  assertEquals([c.status, c.statistics.globalStats.sent, s.brevo.campaigns[0].reached], ['suspended', 1, ['a@example.test']]);
  assertEquals((await (await brevo(s, `/emailCampaigns/${id}`)).json()).statistics, { globalStats: {} });      // nobody asked for the count
  s.brevo.finish(id);
  assertEquals([s.brevo.campaigns[0].reached, s.brevo.credits], [['a@example.test', 'b@example.test'], 298]);
});

Deno.test('stage: Storage keeps, signs, copies and deletes files', async () => {
  await using s = await stage();
  const at = 'https://db.example/storage/v1/object/', post = (path: string, body: BodyInit) => s.fetch(at + path, { method: 'POST', body });
  const picture = Uint8Array.from(atob(SAMPLE_JPEG), (c) => c.charCodeAt(0));
  await database(s.env, s.fetch)('/storage/v1/object/cal-pending/a.jpg', 'POST', new Blob([picture], { type: 'image/jpeg' }));
  assertEquals(s.files.get('cal-pending/a.jpg'), picture);                            // byte for byte
  assert((await (await post('sign/cal-pending/a.jpg', '{}')).json()).signedURL.includes('cal-pending/a.jpg'));
  const copy = JSON.stringify({ bucketId: 'cal-pending', sourceKey: 'a.jpg', destinationBucket: 'cal-flyers', destinationKey: 'b.jpg' });
  assertEquals([(await post('copy', copy)).status, (await post('copy', copy)).status, (await post('cal-pending/a.jpg', 'again')).status], [200, 400, 400]);   // never over a file that's there
  await s.fetch(at + 'cal-pending', { method: 'DELETE', body: '{"prefixes":["a.jpg"]}' });
  assertEquals([...s.files.keys()], ['guides/wheres-the-money.pdf', 'cal-flyers/b.jpg']);
  assertEquals((await post('sign/cal-pending/a.jpg', '{}')).status, 400);
});
