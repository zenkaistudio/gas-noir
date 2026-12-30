import { assertEquals } from 'jsr:@std/assert@1';
import { checkEvent, checkForm, clean, PERMISSION } from './fields.ts';

const NOW = Date.parse('2027-01-12T15:00:00Z');                                       // Tuesday, 10 AM in Toronto
const FORM = {
  client_id: '11111111-1111-4111-8111-111111111111', title: 'Black Makers Brunch', date: '2027-02-07', start: '11:00', end: '', venue: '', area: 'Little Jamaica',
  views: ['creative'], price: 'exact', amount: '15', blurb: '', age: 'all', ticket_url: '', handle: '', name: 'Test Organizer', email: 'org@example.test',
  permission: true, permission_version: 'cal-permission-2027-01-v1-draft', help: [], src: '',
};
const bad = (over: object) => checkForm({ ...FORM, ...over }, NOW).bad;
const kept = (over: object) => checkForm({ ...FORM, ...over }, NOW).p;

Deno.test('U1: a good form passes, and only our own field names go through', () => {
  const { p, bad: none } = checkForm({ ...FORM, ours: true, status: 'approved' }, NOW);
  assertEquals(none, {});
  assertEquals(Object.keys(p).sort(), [...Object.keys(FORM).filter((k) => k !== 'permission'), 'permission_text'].sort());
  assertEquals(p.permission_text, 'I run this event or have permission to post it. Gas Noir Digital can show these details and this flyer on its site, email and social pages.');
  assertEquals(Object.keys(PERMISSION), [FORM.permission_version]);
});

Deno.test('U1: every field rule, good and bad', () => {
  const rules: [object, Record<string, string>][] = [
    [{ title: 'abc' }, {}], [{ title: '😀'.repeat(90) }, {}],
    [{ title: ' ' }, { title: 'missing' }], [{ title: 'ab' }, { title: 'length' }], [{ title: 'x'.repeat(91) }, { title: 'length' }], [{ title: ['a', 'b', 'c'] }, { title: 'missing' }],
    [{ blurb: 'x'.repeat(400) }, {}], [{ blurb: 'x'.repeat(401) }, { blurb: 'length' }],
    [{ venue: 'x'.repeat(120), area: '' }, {}], [{ venue: 'x'.repeat(121) }, { venue: 'length' }], [{ area: 'x'.repeat(61) }, { area: 'length' }], [{ area: '' }, { venue: 'missing' }],
    [{ date: '' }, { date: 'missing' }], [{ date: '2027-02-30' }, { date: 'wrong' }], [{ date: 'Feb 7' }, { date: 'wrong' }],
    [{ start: '' }, { start: 'missing' }], [{ start: '24:00' }, { start: 'wrong' }], [{ end: '9 PM' }, { end: 'wrong' }], [{ start: '21:00', end: '02:00' }, {}],
    [{ date: '2027-01-12', start: '10:00' }, { date: 'past' }], [{ date: '2027-01-12', start: '10:01' }, {}],
    [{ date: '2027-05-12', start: '23:00' }, {}], [{ date: '2027-05-13', start: '00:00' }, { date: 'far' }],
    [{ views: ['creative', 'culture'] }, {}], [{ views: [] }, { views: 'missing' }], [{ views: 'creative' }, { views: 'missing' }], [{ views: ['party'] }, { views: 'missing' }],
    [{ price: '' }, { price: 'missing' }], [{ price: 'free', amount: '' }, {}], [{ price: 'from', amount: '12.50' }, {}], [{ price: 'from', amount: '' }, { amount: 'missing' }],
    [{ amount: '0' }, { amount: 'wrong' }], [{ amount: '-5' }, { amount: 'wrong' }], [{ amount: '1e3' }, { amount: 'wrong' }], [{ amount: '15.999' }, { amount: 'wrong' }], [{ amount: '1000000' }, { amount: 'wrong' }],
    [{ age: '19+' }, {}], [{ age: '21+' }, { age: 'wrong' }],
    [{ ticket_url: 'https://tickets.example/a?b=1#c' }, {}], [{ ticket_url: 'http://tickets.example' }, { ticket_url: 'wrong' }], [{ ticket_url: 'javascript:alert(1)' }, { ticket_url: 'wrong' }],
    [{ ticket_url: 'https://eventbrite.ca@evil.example/' }, { ticket_url: 'wrong' }], [{ ticket_url: 'https://localhost/' }, { ticket_url: 'wrong' }], [{ ticket_url: 'https://x.example/' + 'a'.repeat(490) }, { ticket_url: 'wrong' }],
    [{ handle: '@black.makers_1' }, {}], [{ handle: 'black makers' }, { handle: 'wrong' }], [{ handle: 'x'.repeat(31) }, { handle: 'wrong' }],
    [{ name: '' }, { name: 'missing' }], [{ name: 'x'.repeat(121) }, { name: 'length' }],
    [{ email: '' }, { email: 'missing' }], [{ email: 'org@example' }, { email: 'wrong' }], [{ email: 'a b@example.test' }, { email: 'wrong' }],
    [{ email: 'ada,bo@example.test' }, { email: 'wrong' }], [{ email: 'ada@example.test;' }, { email: 'wrong' }], [{ email: '<ada@example.test>' }, { email: 'wrong' }], [{ email: '"ada"@example.test' }, { email: 'wrong' }], [{ email: 'x'.repeat(250) + '@a.test' }, { email: 'wrong' }],
    [{ permission: 'yes' }, { permission: 'missing' }], [{ permission_version: 'constructor' }, { permission_version: 'wrong' }],
    [{ client_id: '1' }, { client_id: 'wrong' }],
    [{ title: '', start: '', views: [] }, { title: 'missing', start: 'missing', views: 'missing' }],
  ];
  for (const [over, want] of rules) assertEquals(bad(over), want, JSON.stringify(over).slice(0, 80));
});

Deno.test('U1: small slips are fixed, not refused', () => {
  const p = kept({ title: '  Black   Makers\nBrunch ', handle: '@BlackMakers', amount: '$15', email: ' Org@Example.test ', help: ['promo', 'money', 'flyers'], src: 'IG Story' });
  assertEquals([p.title, p.handle, p.amount, p.email, p.help, p.src], ['Black Makers Brunch', 'BlackMakers', '15', 'org@example.test', ['flyers', 'promo'], '']);
  assertEquals(kept({ price: 'free', amount: '9' }).amount, '');
});

Deno.test('U1: an edit may leave the start alone once the event began, but not move it into the past or past 120 days', () => {
  const during = Date.parse('2027-02-07T16:30:00Z'), started = '2027-02-07T16:00:00+00:00';
  const edit = (over: object) => checkEvent({ ...FORM, ...over }, during, started).bad;
  assertEquals([edit({}), edit({ start: '11:15' }), edit({ date: '2027-08-01' })], [{}, { date: 'past' }, { date: 'far' }]);
});

Deno.test('U2: hidden and direction-flipping characters are gone before anything is saved, and a link comes back as a browser reads it', () => {
  assertEquals(clean('Jazz\u0000 \u202Etxt.exe\u202C night\u200F\u2066\ud800'), 'Jazz txt.exe night');
  assertEquals(clean('Family 👨‍👩‍👧 day, été à Montréal'), 'Family 👨‍👩‍👧 day, été à Montréal');
  assertEquals(kept({ ticket_url: 'HTTPS://Tickets.example/{{x}}?q={{ y }}"<b>' }).ticket_url, 'https://tickets.example/%7B%7Bx%7D%7D?q=%7B%7B%20y%20%7D%7D%22%3Cb%3E');
  assertEquals(kept({ ticket_url: 'https://еventbrite.ca/' }).ticket_url.slice(0, 12), 'https://xn--');               // that first letter is Cyrillic, and now it shows
});
