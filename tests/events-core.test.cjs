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
