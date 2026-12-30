import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { database } from '../_shared/guide.ts';
import { stage } from '../_shared/stage.ts';
import { createCampaign, emailsLeft, findCampaign, getCampaign, newestTest, peopleOn, Refused, sendNow, updateCampaign } from './campaign.ts';
import type { Call } from './outbox.ts';

const MAIL = { subject: 'February in Toronto: 8 community events', html: '<p>Hello</p>' }, NAME = 'GND events 2027-02';
type Stage = Awaited<ReturnType<typeof stage>>;
const call = (s: Stage): Call => ({ env: s.env, fetch: s.fetch, now: s.now, later: s.later, db: database(s.env, s.fetch), rpc: s.rpc });

Deno.test('campaign: a draft is made for one list, refreshed, and sent once', async () => {
  await using s = await stage();
  const c = call(s), id = await createCampaign(c, NAME, 8, MAIL);
  await updateCampaign(c, id, { ...MAIL, subject: 'February in Toronto: 9 community events' });
  const [made] = s.brevo.campaigns as unknown as Record<string, unknown>[];
  assertEquals([made.name, made.subject, made.sender, made.replyTo, made.recipients],
    [NAME, 'February in Toronto: 9 community events', { name: 'Gas Noir Digital', email: 'guide@example.test' }, 'jerome.gasnoirdigital@gmail.com', { listIds: [8] }]);
  await sendNow(c, id);
  assertEquals(await getCampaign(c, id), { id, status: 'queued' });
  assertEquals((await assertRejects(() => sendNow(c, id), Refused)).status, 400);
  assertEquals(await getCampaign(c, 99), { id: 99, status: 'gone' });                                      // deleted in there
});

Deno.test('campaign: found by its exact name on our own list, however far back it is', async () => {
  await using s = await stage();
  const c = call(s);
  assertEquals(await findCampaign(c, NAME, 8), undefined);
  const id = await createCampaign(c, NAME, 8, MAIL);
  await createCampaign(c, NAME, 9, MAIL);                                                                  // the test list
  await createCampaign(c, NAME + ' (copy)', 8, MAIL);
  for (let i = 0; i < 110; i++) await createCampaign(c, 'Another ' + i, 8, MAIL);
  assertEquals(await findCampaign(c, NAME, 8), { id, status: 'draft' });
  assertEquals(await findCampaign(c, 'GND events 2027-0', 8), undefined);
});

Deno.test('campaign: the newest test send is found by how its name starts, and only on the test list, with how many people got it', async () => {
  await using s = await stage();
  const c = call(s);
  s.brevo.contacts.set('own@example.test', { email: 'own@example.test', listIds: [9], emailBlacklisted: false, attributes: {} });
  assertEquals(await newestTest(c, 9), undefined);
  for (const [name, list] of [['TEST 2027-01-12 10:00', 9], ['TEST 2027-01-12 10:30', 9], ['TEST 2027-01-12 11:00', 8], [NAME, 9]] as const) await createCampaign(c, name, list, MAIL);
  s.brevo.finish(2);
  assertEquals(await newestTest(c, 9), { name: 'TEST 2027-01-12 10:30', status: 'sent', people: 1 });
});

Deno.test('campaign: people on a list, emails left without the text message credits, and no is different from no answer', async () => {
  await using s = await stage();
  const c = call(s);
  s.brevo.contacts.set('a@example.test', { email: 'a@example.test', listIds: [8], emailBlacklisted: false, attributes: {} });
  assertEquals([await peopleOn(c, 8), await emailsLeft(c)], [1, 300]);
  s.brevo.fail = 503;
  const no = await assertRejects(() => emailsLeft(c), Refused);
  assertEquals([no.status, no.message], [503, 'Brevo said 503 to GET /account']);
  s.brevo.fail = 0;
  s.brevo.mute = true;
  assertEquals((await assertRejects(() => emailsLeft(c), Error)) instanceof Refused, false);
});
