import { assert, assertEquals } from 'jsr:@std/assert@1';
import type { Row } from '../_shared/guide.ts';
import { monthAlert, noLetter, previewLetter, priceText, toJerome, yesLetter } from './letters.ts';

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

// ---- to Jerome, about the monthly email
const MONTH_LINK = 'https://gasnoir.digital/events/review/#m=2027-03&t=abc', TUESDAY = Date.parse('2027-02-23T15:00:00Z');
const NUMBERS = { people: 118, new_people: 12, submitted: 14, approved: 9, waiting: 2, help: 3, counts: { view_creative: 340, view_culture: 410, ticket: 55, share: 12, calendar: 30, ours: 9 }, state: { email_on: true } };
const issue = (over: Row = {}): Row => ({
  month: '2027-03', status: 'planned', hold_reason: null, first: false, preview_at: '2027-02-23T15:00:00Z', send_at: '2027-02-25T15:00:00Z', sent_at: null, people: 118, brevo_people: 117, numbers: NUMBERS, can: [],
  events: Array.from({ length: 9 }, (_, i) => ({ title: `Event ${i + 1}`, starts_at: `2027-03-0${i + 1}T16:00:00+00:00`, ours: i === 0, link: `https://gasnoir.digital/events/review/#e=${i + 1}&t=abc` })), ...over,
});
const ifNothing = (over: Row = {}, now = TUESDAY) => /If you do nothing, (.*?) See the email/.exec(words(previewLetter(issue(over), MONTH_LINK, now).html).join(' '))![1];

Deno.test('U6: the preview has the plan for Thursday, the review link, every event, the people and the numbers', () => {
  const m = previewLetter(issue(), MONTH_LINK, TUESDAY);
  assertEquals([m.to, m.subject], [INBOX, 'Preview: March in Toronto, 9 events']);
  inOrder(m.html, 'If you do nothing,', 'it goes out Thursday, February 25 at 10 AM.', 'Press Stop.', 'See the email, then Send or Stop', MONTH_LINK, 'Who gets it', '118 people on our side, 117 in Brevo.',
    'What\'s in it', 'Event 1', 'Monday, March 1, 11 AM', 'Gas Noir event', 'Event 9', 'The last 30 days', 'New people on the list: 12', 'Events sent in: 14', 'Approved: 9', 'Waiting for you: 2', 'Asked for help: 3',
    'Views, Creatives + business owners: 340', 'Views, Black + Caribbean Toronto: 410', 'Ticket taps: 55', 'Shares: 12', 'Added to a calendar: 30', 'Taps on our own events: 9');
  assertEquals([...m.html.matchAll(/review\/#e=\d&#38;t=abc"/g)].length, 9);
  assert(!/don't match|paid plan/.test(m.html));
});

Deno.test('U6: the preview says plainly what happens on Thursday if he does nothing', () => {
  assertEquals(ifNothing(), "it goes out Thursday, February 25 at 10 AM. Don't want it to? Press Stop.");
  assertEquals(ifNothing({ first: true }), 'nothing goes out. The first one ever needs your Send. Press it and the calendar opens Thursday, February 25 at 10 AM, and then the email goes.');
  assertEquals(ifNothing({ first: true, numbers: { ...NUMBERS, state: { ...NUMBERS.state, is_open: true } } }), 'nothing goes out. The first one ever needs your Send. Press it and it goes out Thursday, February 25 at 10 AM.');
  assertEquals(ifNothing({ events: issue().events.slice(0, 7) }), 'nothing goes out. 7 events are approved, and with fewer than 8 it waits for your Send. Get to 8 by Thursday and it goes by itself.');
  assertEquals(ifNothing({ events: [], first: true }), "nothing goes out. There isn't one approved event for March yet.");
  assertEquals(ifNothing({}, TUESDAY + 25 * 3_600_000), 'nothing goes out. This preview came less than a day before the email, so it waits for your Send.');
  assertEquals(ifNothing({}, TUESDAY + 50 * 3_600_000), 'nothing goes out. This preview came too late, so the email waits for your Send. Press it and it goes within 15 minutes.');
  assertEquals(ifNothing({ first: true, numbers: { ...NUMBERS, state: { email_on: false } } }), "nothing goes out. The monthly email's switch is off, so Send won't work yet either.");
});

Deno.test('U6: the preview warns when our count and Brevo\'s are more than 2 apart, and when the paid plan is next', () => {
  const says = (people: number, brevo_people: number | null) => words(previewLetter(issue({ people, brevo_people }), MONTH_LINK, TUESDAY).html).join(' ');
  assertEquals([/don't match/.test(says(118, 116)), /don't match/.test(says(118, 115)), /don't match/.test(says(115, 118))], [false, true, true]);
  assertEquals([/paid plan/.test(says(199, 199)), /paid plan/.test(says(198, 200))], [false, true]);
  assert(says(118, null).includes("118 people on our side. Brevo's count couldn't be read."));
  assert(says(1, 1).includes('1 person on our side, 1 in Brevo.'));
  assertEquals([/fit in one day/.test(says(240, 240)), says(239, 241).includes("More than 240 people don't fit in one day on Brevo's free plan. Without the paid plan this email will be held.")], [false, true]);
  assertEquals(ifNothing({ brevo_people: 241 }), "it goes out Thursday, February 25 at 10 AM only if Brevo's paid plan is on. Don't want it to? Press Stop.");
});

Deno.test('U6: the phone alert for a held or failed month gives the reason and the link', () => {
  const says = (status: string, hold_reason: string) => monthAlert({ month: '2027-03-01', status, hold_reason }, MONTH_LINK);
  assertEquals(says('held', 'few_events'), `The monthly events email for March is on hold. Fewer than 8 events are approved, so it waits for your Send. ${MONTH_LINK}`);
  assertEquals(says('failed', 'stopped_there'), `The monthly events email for March didn't finish. Brevo stopped it, so some people may not have it yet. Open Brevo, find "GND events 2027-03" under suspended campaigns, and press Resume. It then only goes to people who didn't get it. This page notices by itself. If Brevo won't resume it, press Stop. ${MONTH_LINK}`);
  assertEquals(says('failed', 'gone'), `The monthly events email for March didn't finish. It was deleted inside Brevo, so nobody can say who got it, and we don't send another one. Press Stop to end these alerts. ${MONTH_LINK}`);
  assertEquals(says('failed', 'brevo'), `The monthly events email for March didn't finish. Brevo said no, or didn't answer. Press Try again. We ask Brevo first, so nobody gets it twice. ${MONTH_LINK}`);
  assertEquals(says('held', 'few_emails'), `The monthly events email for March is on hold. Brevo doesn't have enough emails left today for everybody. Up to 240 people: press Send tomorrow. More than that: it needs the paid plan. ${MONTH_LINK}`);
  for (const reason of ['first', 'no_preview', 'late_preview', 'no_events', 'no_people', 'few_emails', 'brevo']) assert(!says('held', reason).includes('undefined'), reason);
  const closed = (campaign_id: number | null) => monthAlert({ month: '2027-03-01', status: 'failed', hold_reason: 'brevo', campaign_id }, null);      // from the 8th on there's no link that opens
  assertEquals(closed(null), "The monthly events email for March didn't finish in time, so this month is closed. Nothing to press.");
  assertEquals(closed(7), "The monthly events email for March didn't finish in time, so this month is closed. Nothing to press. Some people may have it.");
});

Deno.test("U2: a nasty title comes out harmless in the preview", () => {
  const { html } = previewLetter(issue({ events: [{ ...issue().events[0], title: '<script>alert(1)</script>{{ contact.EMAIL }}' }] }), MONTH_LINK, TUESDAY);
  assert(!/[{}]/.test(html) && !/<script/i.test(html), html);
});
