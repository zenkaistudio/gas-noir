import { assertEquals } from 'jsr:@std/assert@1';
import { stage } from '../_shared/stage.ts';
import { monthDates, overAt, there, toronto, whenText } from './dates.ts';

Deno.test("U3: the month's dates match the shared file, both clock changes included", async () => {
  const rows = JSON.parse(await Deno.readTextFile(import.meta.dirname + '/../../../tests/fixtures/event-dates.json'));
  assertEquals(rows.length, 24);
  for (const { month, ...dates } of rows) assertEquals(monthDates(month), dates, month);
});

Deno.test('U3: a time on a Toronto clock is the same moment here and in the database', async () => {
  await using s = await stage();
  for (const [date, time] of [
    ['2027-02-07', '11:00'], ['2027-07-01', '00:00'], ['2027-12-31', '23:59'],
    ['2027-03-14', '01:59'], ['2027-03-14', '02:30'], ['2027-03-14', '03:00'],      // clocks go forward at 2 AM
    ['2027-11-07', '00:59'], ['2027-11-07', '01:30'], ['2027-11-07', '02:00'],      // and back at 2 AM
  ]) {
    const [{ at }] = await s.sql(`select ($1 || ' ' || $2)::timestamp at time zone 'America/Toronto' as at`, [date, time]);
    assertEquals(toronto(date, time), new Date(at).getTime(), date + ' ' + time);
  }
  assertEquals(there(Date.parse('2027-02-01T04:59:00Z')), '2027-01-31 23:59');
});

Deno.test('dates: how a time reads, and when an event is over', () => {
  const e = { starts_at: '2027-02-07T16:00:00+00:00', ends_at: null as string | null };
  assertEquals([whenText(e), overAt(e)], ['Sunday, February 7, 11 AM', Date.parse('2027-02-07T20:00:00Z')]);
  e.ends_at = '2027-02-08T05:30:00+00:00';
  assertEquals([whenText(e), overAt(e)], ['Sunday, February 7, 11 AM to 12:30 AM', Date.parse(e.ends_at)]);
});
