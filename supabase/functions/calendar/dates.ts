// Toronto time for the calendar function. The rule for the month's dates also lives in the database file and in js/events-core.js.
// All three are checked against tests/fixtures/event-dates.json.
import type { Row } from '../_shared/guide.ts';

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const wall = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Toronto', dateStyle: 'short', timeStyle: 'short' });

/* What a clock in Toronto shows: '2027-02-07 11:00' */
export const there = (ms: number) => wall.format(ms);

/* The moment a clock in Toronto shows this. Winter is 5 hours behind world time, summer 4. The hour that comes twice in November
   is the second one, and the hour that's skipped in March runs on: the same as the database. */
export function toronto(date: string, time: string): number {
  const winter = Date.parse(`${date}T${time}:00Z`) + 5 * HOUR, summer = winter - HOUR, shows = (ms: number) => there(ms) === `${date} ${time}`;
  return shows(summer) && !shows(winter) ? summer : winter;
}

/* '2027-02' → when submissions close, the preview, the send (last Thursday of the month before) and when it's skipped. */
export function monthDates(month: string) {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const at = (date: string, time: string) => new Date(toronto(date, time)).toISOString().replace('.000Z', 'Z');
  const last = Date.parse(month + '-01T00:00:00Z') - DAY, thu = last - (new Date(last).getUTCDay() + 3) % 7 * DAY;
  return { closes: day(thu - 3 * DAY), preview: at(day(thu - 2 * DAY), '10:00'), send: at(day(thu), '10:00'), skip: at(month + '-08', '00:00') };
}

/* An event is over at its end time, or 4 hours after it starts. */
export const overAt = (e: Row) => e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + 4 * HOUR;

/* 'Sunday, February 7' */
export const dayName = (t: string | number) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Toronto', weekday: 'long', month: 'long', day: 'numeric' });

/* '11 AM', '6:30 PM' */
function clock(t: string): string {
  const [h, m] = there(Date.parse(t)).slice(11).split(':');
  return `${Number(h) % 12 || 12}${m === '00' ? '' : ':' + m} ${Number(h) < 12 ? 'AM' : 'PM'}`;
}

/* 'Sunday, February 7, 11 AM to 1 PM' */
export const whenText = (e: Row) => `${dayName(e.starts_at)}, ${clock(e.starts_at)}${e.ends_at ? ' to ' + clock(e.ends_at) : ''}`;

/* '2027-02' → 'February', and → '2027-03' */
export const monthName = (month: string) => new Date(month + '-01T00:00:00Z').toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'long' });
export const nextMonth = (month: string) => new Date(Date.parse(month + '-01T00:00:00Z') + 31 * DAY).toISOString().slice(0, 7);
