// What an organizer may send, and how it's cleaned. The database's own rules are the second lock.
// `bad` names every field with a problem: missing, length, wrong, past (already started), far (more than 120 days away).
import type { Row } from '../_shared/guide.ts';
import { DAY, there, toronto } from './dates.ts';

export interface Checked { p: Row; bad: Record<string, string> }

// DRAFT permission wording, not lawyer-reviewed. Saved word for word with every event. Change the words → add a NEW version; never edit an old one.
export const PERMISSION: Record<string, string> = {
  'cal-permission-2027-01-v1-draft':
    'I run this event or have permission to post it. Gas Noir Digital can show these details and this flyer on its site, email and social pages.',
};

/* One line of plain text. Control characters go, and so do the ones that flip the reading direction: they can hide what a text really says. */
export const clean = (v: unknown) => typeof v !== 'string' ? ''
  : v.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cs}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim();

/* https only, with no name or password tucked in front of the real site. Comes back the way a browser reads it. */
function link(v: string): string | null {
  if (!/^https:\/\//i.test(v) || !URL.canParse(v)) return null;
  const { href, hostname, username, password } = new URL(v), url = href.replace(/[{}]/g, encodeURIComponent);
  return url.length <= 500 && hostname.includes('.') && !username && !password ? url : null;
}

function text(b: Row, { p, bad }: Checked, name: string, min: number, max: number) {
  p[name] = clean(b[name]);
  const n = [...p[name]].length;
  if (n < min || n > max) bad[name] = n ? 'length' : 'missing';
}

const isDate = (d: string) => /^\d{4}-\d\d-\d\d$/.test(d) && !isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
const isTime = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);

/* The event itself, from the form or from the review page. An edit may leave the start alone after the event began, so it says what the start was. */
export function checkEvent(b: Row, now: number, startsAt?: string): Checked {
  const out: Checked = { p: {}, bad: {} }, { p, bad } = out;
  text(b, out, 'title', 3, 90);
  text(b, out, 'blurb', 0, 400);
  text(b, out, 'venue', 0, 120);
  text(b, out, 'area', 0, 60);
  if (!p.venue && !p.area) bad.venue = 'missing';

  for (const name of ['date', 'start', 'end', 'price']) p[name] = clean(b[name]);
  if (!isDate(p.date)) bad.date = p.date ? 'wrong' : 'missing';
  if (!isTime(p.start)) bad.start = p.start ? 'wrong' : 'missing';
  if (p.end && !isTime(p.end)) bad.end = 'wrong';
  if (!bad.date && !bad.start) {
    const at = toronto(p.date, p.start), moved = !startsAt || at !== Date.parse(startsAt);
    if (moved && at <= now) bad.date = 'past';
    if (moved && p.date > there(now + 120 * DAY).slice(0, 10)) bad.date = 'far';
  }

  p.views = ['creative', 'culture'].filter((v) => Array.isArray(b.views) && b.views.includes(v));
  if (!p.views.length) bad.views = 'missing';
  if (!['free', 'exact', 'from'].includes(p.price)) bad.price = 'missing';
  p.amount = p.price === 'free' ? '' : clean(b.amount).replace(/^\$ ?/, '');
  if (p.price !== 'free' && !(/^\d{1,6}(\.\d\d?)?$/.test(p.amount) && Number(p.amount) > 0)) bad.amount = p.amount ? 'wrong' : 'missing';
  p.age = clean(b.age) || 'all';
  if (!['all', '18+', '19+'].includes(p.age)) bad.age = 'wrong';

  p.ticket_url = clean(b.ticket_url) && link(clean(b.ticket_url));
  if (p.ticket_url === null) bad.ticket_url = 'wrong';
  p.handle = clean(b.handle).replace(/^@/, '');
  if (p.handle && !/^[A-Za-z0-9._]{1,30}$/.test(p.handle)) bad.handle = 'wrong';
  return out;
}

/* The whole form: the event, who's sending it, and what they agreed to. */
export function checkForm(b: Row, now: number): Checked {
  const out = checkEvent(b, now), { p, bad } = out;
  text(b, out, 'name', 1, 120);
  p.email = clean(b.email).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email) || !/^[!-~]{5,254}$/.test(p.email)) bad.email = p.email ? 'wrong' : 'missing';
  p.help = ['flyers', 'content', 'tickets', 'promo'].filter((h) => Array.isArray(b.help) && b.help.includes(h));
  if (b.permission !== true) bad.permission = 'missing';
  p.permission_version = clean(b.permission_version);
  if (!Object.hasOwn(PERMISSION, p.permission_version)) bad.permission_version = 'wrong';
  p.permission_text = PERMISSION[p.permission_version];
  p.client_id = clean(b.client_id).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(p.client_id)) bad.client_id = 'wrong';
  p.src = /^[a-z0-9-]{1,40}$/.test(clean(b.src)) ? clean(b.src) : '';
  return out;
}
