// Review links. The code in one is a signature over what it opens, so nothing is stored and any email can be written again.
// It sits after the #, so it never reaches the site's logs. Changing CAL_LINK_SECRET kills every old link.
import { type Env, type Row, SITE } from '../_shared/guide.ts';
import { DAY, monthDates, overAt } from './dates.ts';

export type Kind = 'event' | 'issue';
const bytes = (s: string) => new TextEncoder().encode(s);

export async function code(env: Env, kind: Kind, ref: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', bytes(env.get('CAL_LINK_SECRET')!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signed = new Uint8Array(await crypto.subtle.sign('HMAC', key, bytes(`${kind}:${ref}`)));
  return btoa(String.fromCharCode(...signed)).replaceAll('+', '-').replaceAll('/', '_').slice(0, 32);
}

export const reviewLink = async (env: Env, kind: Kind, ref: string) =>
  `${SITE}/events/review/#${kind === 'event' ? 'e' : 'm'}=${ref}&t=${await code(env, kind, ref)}`;

/* Compares every letter, so the time it takes says nothing about how close a guess was. */
export async function isCode(env: Env, kind: Kind, ref: unknown, given: unknown): Promise<boolean> {
  const want = await code(env, kind, String(ref)), got = String(given);
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}

/* Event links work until 7 days after the event, monthly links until the 8th of the month they cover. */
export const eventLinkEnds = (e: Row) => overAt(e) + 7 * DAY;
export const issueLinkEnds = (month: string) => Date.parse(monthDates(month).skip);
