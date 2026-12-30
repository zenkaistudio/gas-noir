// Pure rules shared by the events pages. Run: node --test tests/*.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/events-core.js');
const DATES = require('./fixtures/event-dates.json');      // the same 24 rows the database and the calendar function are checked against

test('U3 every monthly date for 2027 and 2028, both clock changes included', () => {
  for (const row of DATES) assert.deepEqual(C.monthDates(row.month), row);
});

test('U3 the next email is the first one still ahead, right up to 10 AM on the day', () => {
  const next = (iso) => C.nextEmail(Date.parse(iso));
  assert.equal(next('2026-12-26T15:00:00Z').month, '2027-02');                             // nothing goes out before the first month
  assert.equal(next('2027-01-12T15:00:00Z').month, '2027-02');
  assert.equal(next('2027-01-28T14:59:59Z').month, '2027-02');
  assert.equal(next('2027-01-28T15:00:00Z').month, '2027-03');
  assert.equal(next('2027-12-31T20:00:00Z').month, '2028-02');
  assert.equal(C.dayName(next('2027-01-31T17:00:00Z').send), 'Thursday, February 25');      // the example in the spec
});

// ---- the calendar page
const EVENT = {
  id: '11111111-1111-4111-8111-111111111111', slug: 'founders-patties-2027-02-07-ab12', title: 'Founders, Patties; & Friends', blurb: 'Two founders talk, then we eat.',
  starts_at: '2027-02-07T16:00:00+00:00', ends_at: '2027-02-07T18:30:00+00:00', venue: 'The Yard', area: 'Little Jamaica', creative: true, culture: false,
  free: false, price: 15, price_exact: false, age: 'all', ticket_url: 'https://tickets.example/a', handle: 'sample.founders', ours: false, cancelled: false, flyer: null,
};
const at = (iso) => Date.parse(iso);

test('U3 the two months on the page come from today in Toronto, over New Year and late at night', () => {
  assert.deepEqual(C.months(at('2027-01-31T17:00:00Z')), ['2027-01', '2027-02']);
  assert.deepEqual(C.months(at('2027-02-01T03:00:00Z')), ['2027-01', '2027-02']);       // still 10 PM on January 31 here
  assert.deepEqual(C.months(at('2027-12-15T17:00:00Z')), ['2027-12', '2028-01']);
  assert.equal(C.monthName('2027-03'), 'March');
});

test('B4 a month becomes rows of seven, starting on Sunday, with gaps where it starts late or ends early', () => {
  const feb = C.weeks('2027-02'), mar = C.weeks('2027-03');
  assert.deepEqual(feb[0], [null, 1, 2, 3, 4, 5, 6]);                                    // February 1, 2027 is a Monday
  assert.deepEqual(feb.at(-1), [28, null, null, null, null, null, null]);
  assert.ok([...feb, ...mar].every((w) => w.length === 7));
  assert.deepEqual(mar.flat().filter(Boolean), Array.from({ length: 31 }, (_, i) => i + 1));
});

test('B4 the words on an event: day, times, price and place, in Toronto time', () => {
  assert.equal(C.shortDay(EVENT.starts_at), 'Sun Feb 7');
  assert.equal(C.timeText(EVENT), '11 AM to 1:30 PM');
  assert.equal(C.timeText({ ...EVENT, ends_at: null }), '11 AM');
  assert.equal(C.timeText({ starts_at: '2027-07-01T04:00:00Z', ends_at: '2027-07-01T16:00:00Z' }), '12 AM to 12 PM');
  assert.deepEqual([{ price: 15, price_exact: true }, { price: 15 }, { price: 12.5, price_exact: true }, { free: true, price: null }].map(C.priceText), ['$15', 'From $15', '$12.50', 'Free']);
  assert.equal(C.whereText(EVENT), 'The Yard, Little Jamaica');
  assert.equal(C.whereText({ venue: null, area: 'Junction' }), 'Junction');
});

test('B4 each side shows its own events, and one that belongs to both is on both', () => {
  const list = [{ ...EVENT, id: 'a', culture: true }, { ...EVENT, id: 'b' }, { ...EVENT, id: 'c', starts_at: '2027-03-01T04:30:00Z' }, { ...EVENT, id: 'd', starts_at: '2027-03-01T05:00:00Z' }];
  const ids = (view, month) => C.shown(list, view, month).map((e) => e.id).join('');
  assert.equal(ids('creative', '2027-02'), 'abc');                                       // c starts 11:30 PM on February 28 here
  assert.equal(ids('culture', '2027-02'), 'a');
  assert.equal(ids('creative', '2027-03'), 'd');
  assert.deepEqual(C.shown(list, 'creative', '2027-03', '2027-03').map((e) => e.id), ['a', 'b', 'c', 'd']);   // March is the page's first month, so what's still on from before goes with it
});

test('B4 before it opens the page names the day, and after that it says soon', () => {
  const said = (iso) => Object.values(C.closedWords(at(iso))).join(' ');
  assert.equal(said('2027-01-12T15:00:00Z'), 'The calendar opens Thursday, January 28. Leave your email below and February\u2019s events come to you that morning.');
  assert.equal(said('2027-01-28T15:00:00Z'), 'Opening soon. Leave your email below and March\u2019s events come to you Thursday, February 25.');
});

test('B2 the sign-up message names the first email, and the month that is on the calendar only when it has events', () => {
  const now = at('2027-01-31T17:00:00Z');
  assert.equal(C.firstEmailWords(now, [EVENT]), 'Your first email comes around Thursday, February 25. February is on the calendar now.');
  assert.equal(C.firstEmailWords(now, []), 'Your first email comes around Thursday, February 25.');
  assert.equal(C.firstEmailWords(now, [{ ...EVENT, starts_at: '2027-03-07T16:00:00Z' }]), 'Your first email comes around Thursday, February 25.');
});

test('B4 add to calendar: the Google link and the file say Toronto time, and four hours when no end was given', () => {
  const g = new URL(C.googleLink(EVENT)).searchParams;
  assert.equal(g.get('dates'), '20270207T110000/20270207T133000');
  assert.equal(g.get('ctz'), 'America/Toronto');
  assert.equal(g.get('text'), EVENT.title);
  assert.equal(new URL(C.googleLink({ ...EVENT, ends_at: null })).searchParams.get('dates'), '20270207T110000/20270207T150000');

  const file = C.icsFile({ ...EVENT, blurb: 'Bring a friend, \u{1F35B} and a chair. '.repeat(9).trim() }, at('2027-02-01T15:00:00Z')), lines = file.split('\r\n');
  assert.ok(lines.every((l) => Buffer.byteLength(l) <= 75), 'no line is longer than calendars allow');
  const whole = file.replaceAll('\r\n ', '');
  for (const want of ['BEGIN:VTIMEZONE', 'TZID:America/Toronto', 'DTSTART;TZID=America/Toronto:20270207T110000', 'DTEND;TZID=America/Toronto:20270207T133000', 'DTSTAMP:20270201T150000Z',
    'UID:' + EVENT.id + '@gasnoir.digital', 'SUMMARY:Founders\\, Patties\\; & Friends', 'LOCATION:The Yard\\, Little Jamaica', 'URL:https://gasnoir.digital/events/?e=' + EVENT.slug]) assert.ok(whole.includes(want + '\r\n'), want);
  assert.ok(whole.includes('DESCRIPTION:Bring a friend\\, \u{1F35B} and a chair.'));
});

test('Google event data: only what the organizer gave, and a cancelled event says so', () => {
  const d = C.eventData(EVENT, 'https://files.example/');
  assert.equal(d['@type'], 'Event');
  assert.equal(d.startDate, EVENT.starts_at);
  assert.deepEqual(d.location, { '@type': 'Place', name: 'The Yard', address: 'Little Jamaica' });
  assert.deepEqual([d.offers.price, d.offers.priceCurrency, d.offers.url], [15, 'CAD', EVENT.ticket_url]);
  assert.equal(d.image, undefined);
  assert.equal(C.eventData({ ...EVENT, flyer: 'x/1.jpg' }, 'https://files.example/').image, 'https://files.example/x/1.jpg');
  assert.match(C.eventData({ ...EVENT, cancelled: true }, '').eventStatus, /EventCancelled$/);
  assert.equal(C.eventData({ ...EVENT, free: true, price: null, handle: null }, '').offers.price, 0);
});

test('U1 every problem the form or the review page can meet has words of its own', () => {
  for (const [name, key] of [['title', 'missing'], ['title', 'length'], ['date', 'past'], ['date', 'far'], ['venue', 'missing'], ['views', 'missing'], ['amount', 'wrong'], ['ticket_url', 'wrong'],
    ['handle', 'wrong'], ['email', 'wrong'], ['permission', 'missing'], ['reason', 'missing'], ['flyer', 'location']]) assert.ok(C.PROBLEMS[name][key], name + ' ' + key);
  assert.equal(C.problem('title', 'missing'), C.PROBLEMS.title.missing);
  assert.equal(C.problem('blurb', 'length'), 'That\u2019s too long.');
  assert.equal(C.problem('start', 'wrong'), 'Check this one.');
});

test('U1 the form goes out in the shape the function wants, and a ticket link without https:// gets it', () => {
  const data = new FormData();
  for (const [k, v] of [['title', '  First Cut '], ['date', '2027-02-25'], ['start', '19:00'], ['views', 'creative'], ['views', 'culture'], ['price', 'from'], ['amount', '10'], ['ticket_url', 'tickets.example/first-cut'], ['help', 'flyers'], ['permission', 'on']]) data.append(k, v);
  assert.deepEqual(C.readForm(data), {
    title: 'First Cut', date: '2027-02-25', start: '19:00', end: '', venue: '', area: '', price: 'from', amount: '10', blurb: '', age: '', ticket_url: 'https://tickets.example/first-cut', handle: '', name: '', email: '', website: '',
    views: ['creative', 'culture'], help: ['flyers'], permission: true, ours: false,
  });
  data.set('ticket_url', 'http://tickets.example/a');
  assert.equal(C.readForm(data).ticket_url, 'http://tickets.example/a');                 // the function says no to this one, in words
});

test('B5 saved answers go back where they came from, ticked boxes included', () => {
  const box = (name, value) => ({ type: 'checkbox', name, value, checked: true }), elements = [{ type: 'text', name: 'title', value: 'old' }, { type: 'text', name: 'venue', value: 'old' }, box('views', 'creative'), box('views', 'culture'), { type: 'file', name: '', value: '' }];
  C.fillForm({ elements }, [['title', 'First Cut'], ['views', 'culture'], ['venue', null]]);
  assert.deepEqual(elements.map((f) => f.checked ?? f.value), ['First Cut', '', false, true, '']);
});
