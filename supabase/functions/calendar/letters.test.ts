import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { Row } from '../_shared/guide.ts';
import { noLetter, priceText, toJerome, yesLetter } from './letters.ts';

const INBOX = 'jerome.gasnoirdigital@gmail.com', LINK = 'https://gasnoir.digital/events/review/#e=1&t=abc';
const EVENT: Row = {
  slug: 'black-makers-brunch-2027-02-07-ab12', title: 'Black Makers Brunch', blurb: 'Eggs and introductions.', starts_at: '2027-02-07T16:00:00+00:00', ends_at: '2027-02-07T18:00:00+00:00',
  venue: 'Test Hall', area: 'Little Jamaica', creative: true, culture: true, free: false, price: 15, price_exact: true, age: '19+', ticket_url: 'https://tickets.example/brunch?ref=1&x=2',
  handle: 'blackmakers', flyer_path: null, organizer_name: 'Test Organizer', organizer_email: 'org@example.test', help_wanted: ['flyers', 'promo'], created_at: '2027-01-12T15:00:00+00:00', decline_reason: 'It already happened.',
};
/* What somebody reads: the tags gone, the escaped letters back. */
const words = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n)).split(/[|\n]+/).map((x) => x.trim()).filter(Boolean);
const inOrder = (html: string, ...parts: string[]) => {
  const text = words(html).join(' ');
  parts.reduce((from, part) => { const at = text.indexOf(part, from); assert(at >= 0, `"${part}" is missing or out of order in: ${text}`); return at + part.length; }, 0);
};

Deno.test('U6: the alert has every detail, the ticket address in full, the flyer and the review link', () => {
  const m = toJerome(EVENT, 'alert', LINK, 'https://db.example/flyer.jpg?token=a&b=c');
  assertEquals([m.to, m.subject], [INBOX, 'New event: Black Makers Brunch']);
  inOrder(m.html, "It isn't on the calendar until you approve it.", 'Black Makers Brunch', 'When: Sunday, February 7, 11 AM to 1 PM', 'Where: Test Hall, Little Jamaica', 'Price: $15', 'Age: 19+',
    'Views: Creatives + business owners and Black + Caribbean Toronto', 'About: Eggs and introductions.', 'Ticket link: https://tickets.example/brunch?ref=1&x=2', 'Instagram: @blackmakers',
    'Organizer: Test Organizer, org@example.test', 'Wants help with: flyers, promo', 'Open the review page', LINK);
  assert(m.html.includes('<img src="https://db.example/flyer.jpg?token=a&#38;b=c" alt="The flyer"'));
});

Deno.test('U6: what nobody filled in is left out, and a missing flyer is said', () => {
  const m = toJerome({ ...EVENT, venue: null, blurb: null, ticket_url: null, handle: null, help_wanted: [], age: 'all' }, 'alert', LINK, null);
  assertEquals(words(m.html).filter((w) => /^(About|Ticket link|Instagram|Wants help with):/.test(w)), []);
  inOrder(m.html, 'Where: Little Jamaica', 'Age: All ages', 'No flyer.');
  inOrder(toJerome({ ...EVENT, flyer_path: 'x.jpg' }, 'alert', LINK, null).html, 'The flyer is on the review page.');
});

Deno.test('U6: the reminder says how long it has waited', () => {
  const m = toJerome(EVENT, 'reminder', LINK, null);
  assertEquals([m.to, m.subject], [INBOX, 'Still waiting for you: Black Makers Brunch']);
  inOrder(m.html, 'This one came in on Tuesday, January 12.', "The organizer hasn't heard back yet.", 'When: Sunday, February 7', LINK);
});

Deno.test('U6: a yes brings the share link, a no brings the reason', () => {
  const yes = yesLetter(EVENT), no = noLetter(EVENT);
  assertEquals([yes.to, yes.subject], ['org@example.test', 'Your event is approved: Black Makers Brunch']);
  inOrder(yes.html, 'Hi Test Organizer', 'This link works right now', 'See your event', 'https://gasnoir.digital/events/?e=black-makers-brunch-2027-02-07-ab12', 'Sunday, February 7, 11 AM to 1 PM', 'Reply to this email.', 'Gas Noir Digital, 3 Summerland Terrace');
  assertEquals([no.to, no.subject], ['org@example.test', 'About your event: Black Makers Brunch']);
  inOrder(no.html, 'Hi Test Organizer', "We're not putting it on the calendar.", 'Why: It already happened.', 'Reply to this email.');
});

Deno.test('U6: free, a set price and a starting price each read right', () => {
  const read = (free: boolean, price_exact: boolean, price: number | null) => priceText({ free, price_exact, price });
  assertEquals([read(true, false, null), read(false, true, 15), read(false, false, 12.5)], ['Free', '$15', 'From $12.50']);
});

Deno.test("U2: script tags and Brevo's own { } codes come out harmless in every letter", () => {
  const nasty = '<script>alert(1)</script>{{ contact.EMAIL }}{% if 1 %}"\'';
  const e = { ...EVENT, title: nasty, blurb: nasty, venue: nasty, area: nasty, organizer_name: nasty, decline_reason: nasty };
  for (const m of [toJerome(e, 'alert', LINK, null), toJerome(e, 'reminder', LINK, null), yesLetter(e), noLetter(e)]) {
    assert(!/[{}]/.test(m.subject + m.html) && !/<script/i.test(m.html), m.html);
    assert(words(m.html).join(' ').includes('<script>alert(1)</script> contact.EMAIL '), 'still readable: ' + m.html);
  }
});
