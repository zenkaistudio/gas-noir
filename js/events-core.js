/* Rules shared by the events pages. Nothing here touches the page. Tests: node --test tests/*.cjs */
(function (root) {
  'use strict';
  const ZONE = 'America/Toronto', pad = (n) => String(n).padStart(2, '0');
  const hourThere = (t) => Number(new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, hour: '2-digit', hourCycle: 'h23' }).format(t));

  /* Toronto is 5 hours behind world time in winter and 4 in summer. Months count from 0, like Date. */
  function toronto(y, m, d, hour) {
    const winter = new Date(Date.UTC(y, m, d, hour + 5));
    return hourThere(winter) === hour ? winter : new Date(Date.UTC(y, m, d, hour + 4));
  }
  const iso = (t) => t.toISOString().replace('.000Z', 'Z');

  /* '2027-02' → when submissions close, the preview, the send (last Thursday of the month before) and when it's skipped. */
  function monthDates(month) {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m - 1, 0));                         // last day of the month before
    const by = last.getUTCMonth(), thu = last.getUTCDate() - (last.getUTCDay() + 3) % 7, year = last.getUTCFullYear();
    return {
      month,
      closes: iso(new Date(Date.UTC(year, by, thu - 3))).slice(0, 10),
      preview: iso(toronto(year, by, thu - 2, 10)),
      send: iso(toronto(year, by, thu, 10)),
      skip: iso(toronto(y, m - 1, 8, 0)),
    };
  }

  const FIRST = '2027-02';                                                // the first month there is. Its email opens the calendar

  /* The next monthly email that hasn't gone yet. */
  function nextEmail(now) {
    const from = new Date(now);
    for (let i = 0; ; i++) {
      const t = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
      const d = monthDates(t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1));
      if (d.month >= FIRST && Date.parse(d.send) > now) return d;
    }
  }

  /* 'Thursday, February 25', in Toronto */
  const dayName = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: ZONE, weekday: 'long', month: 'long', day: 'numeric' });

  const api = { monthDates, nextEmail, dayName };
  root.GNDEvents = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
