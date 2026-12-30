import { assertEquals, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';
import { env } from '../_shared/fake.ts';
import { code, eventLinkEnds, isCode, issueLinkEnds, reviewLink } from './links.ts';

const ID = '11111111-1111-4111-8111-111111111111', secret = env({ CAL_LINK_SECRET: 'one' });

Deno.test('U4: a review code opens the one thing it was made for', async () => {
  const link = await reviewLink(secret, 'event', ID), t = link.split('&t=')[1];
  assertMatch(link, /^https:\/\/gasnoir\.digital\/events\/review\/#e=11111111-1111-4111-8111-111111111111&t=[\w-]{32}$/);
  assertMatch(await reviewLink(secret, 'issue', '2027-02'), /\/events\/review\/#m=2027-02&t=[\w-]{32}$/);
  assertEquals(await isCode(secret, 'event', ID, t), true);
  const wrong: [string, unknown, unknown][] = [
    ['another event', ID.replace('1', '2'), t], ['one letter off', ID, (t[0] === 'a' ? 'b' : 'a') + t.slice(1)], ['cut short', ID, t.slice(0, 31)],
    ['too long', ID, t + 'a'], ['empty', ID, ''], ['missing', ID, undefined], ['nothing at all', undefined, undefined],
  ];
  for (const [what, id, given] of wrong) assertEquals(await isCode(secret, 'event', id, given), false, what);
});

Deno.test('U4: an event code is no use on a monthly email, and a new secret kills old links', async () => {
  assertEquals(await isCode(secret, 'issue', '2027-02', await code(secret, 'event', '2027-02')), false);
  assertNotEquals(await code(env({ CAL_LINK_SECRET: 'two' }), 'event', ID), await code(secret, 'event', ID));
});

Deno.test('U4: links stop 7 days after the event, and on the 8th for a monthly email', () => {
  assertEquals(eventLinkEnds({ starts_at: '2027-02-07T16:00:00Z', ends_at: null }), Date.parse('2027-02-14T20:00:00Z'));
  assertEquals(issueLinkEnds('2027-02'), Date.parse('2027-02-08T05:00:00Z'));
});
