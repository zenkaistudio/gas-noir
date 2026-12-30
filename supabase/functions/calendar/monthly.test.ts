import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { Row } from '../_shared/guide.ts';
import { monthlyEmail } from './monthly.ts';

const FILES = 'https://db.example/storage/v1/object/public/cal-flyers/';
const event = (n: number, over: Row = {}): Row => ({
  slug: `event-${n}`, title: `Event ${n}`, starts_at: `2027-02-${String(n).padStart(2, '0')}T16:00:00+00:00`, ends_at: null, venue: null, area: 'Little Jamaica', creative: true, culture: false,
  free: true, price: null, price_exact: false, age: 'all', ours: false, flyer: `${n}/0a1b2c3d.jpg`, ...over,
});
const many = (n: number, over: Row = {}) => Array.from({ length: n }, (_, i) => event(i + 1, over));
const count = (text: string, part: string) => text.split(part).length - 1;
/* What somebody reads: the tags gone, the escaped letters back. */
const words = (html: string) => html.replace(/<head>.*<\/head>/s, '').replace(/<[^>]+>/g, '|').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).split(/[|\n]+/).map((x) => x.trim()).filter(Boolean).join(' ');

Deno.test('U6: the monthly email has its parts in order', () => {
  const m = monthlyEmail('2027-02', [
    event(9, { title: 'Our Own Night', ours: true, culture: true, venue: 'Test Hall', ends_at: '2027-02-09T18:00:00+00:00' }),
    event(3, { title: 'Early One', creative: false, culture: true, free: false, price: 15, price_exact: true, age: '19+' }), ...many(10),
  ], FILES);
  assertEquals(m.subject, 'February in Toronto: 12 community events');
  let from = 0;
  const text = words(m.html);
  for (const part of ['February in Toronto', '12 community events', 'Gas Noir event', 'Our Own Night', 'Tuesday, February 9, 11 AM to 1 PM', 'Test Hall, Little Jamaica', 'Free', 'Creatives + business owners', 'Black + Caribbean Toronto',
    'Early One', 'Wednesday, February 3, 11 AM', 'Little Jamaica', '$15, 19+', 'Black + Caribbean Toronto', 'Event 10', 'Open the calendar', 'Next one: Thursday, February 25.', "March's events",
    'Know someone building something? Send them the submit link.', 'gasnoir.digital/events/submit/', 'Gas Noir Digital, 3 Summerland Terrace', 'Unsubscribe']) {
    const at = text.indexOf(part, from);
    assert(at >= 0, `"${part}" is missing or out of order in: ${text}`);
    from = at + part.length;
  }
  assertEquals([count(text, 'Gas Noir event'), count(m.html, 'href="https://gasnoir.digital/events/?e=event-3"') > 0, count(m.html, 'href="{{ unsubscribe }}"')], [1, true, 1]);
});

Deno.test('U6: flyers for the first four, 20 events at most, and then the way to all of them', () => {
  const m = monthlyEmail('2027-02', many(23), FILES);
  assertEquals([count(m.html, FILES), m.html.includes(`src="${FILES}4/0a1b2c3d.jpg"`), m.html.includes('?e=event-20"'), m.html.includes('?e=event-21"')], [4, true, true, false]);
  assertEquals([m.subject, words(m.html).includes('See all 23 events'), m.html.includes('href="https://gasnoir.digital/events/?m=2027-02"')], ['February in Toronto: 23 community events', true, true]);
  assertEquals(m.html.match(/<a [^>]*background:#28282B[^>]*>/g)!.map((a) => a.includes('Montserrat,Arial')), Array(5).fill(true));      // a button outside a row of text brings its own font
  assertEquals([count(monthlyEmail('2027-02', many(5, { flyer: null }), FILES).html, FILES), monthlyEmail('2027-02', many(1), FILES).subject], [0, 'February in Toronto: 1 community event']);
});

Deno.test('U6: December leads into January, and every picture has words for when pictures are off', () => {
  const { html } = monthlyEmail('2027-12', many(4), FILES);
  assert(words(html).includes("Next one: Thursday, December 30. January's events"), words(html));
  const pictures = html.match(/<img [^>]*>/g)!;
  assertEquals([pictures.length, pictures.every((p) => /alt="[^"]+"/.test(p))], [5, true]);
});

Deno.test("U2: script tags and Brevo's own { } codes come out harmless in the monthly email", () => {
  const nasty = '<script>alert(1)</script>{{ contact.EMAIL }}{% if 1 %}"\'';
  const { html } = monthlyEmail('2027-02', many(6, { title: nasty, venue: nasty, area: nasty }), FILES);
  assert(!/[{}]/.test(html.replace('{{ unsubscribe }}', '')) && !/<script/i.test(html), html);
  assert(words(html).includes('<script>alert(1)</script> contact.EMAIL '), 'still readable');
});
