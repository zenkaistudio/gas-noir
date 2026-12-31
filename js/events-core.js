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

  // ---- the calendar page
  const SITE = 'https://gasnoir.digital', HOUR = 3600e3, DAY = 24 * HOUR;
  const wall = new Intl.DateTimeFormat('sv-SE', { timeZone: ZONE, dateStyle: 'short', timeStyle: 'short' });
  const there = (t) => wall.format(new Date(t));                          // what a clock in Toronto shows: '2027-02-07 11:00'
  const dayOf = (t) => there(t).slice(0, 10);

  const monthBy = (month, days) => new Date(Date.parse(month + '-01T00:00:00Z') + days * DAY).toISOString().slice(0, 7);
  const nextMonth = (month) => monthBy(month, 31);
  const months = (now) => { const m = dayOf(now).slice(0, 7); return [m, nextMonth(m)]; };
  const monthName = (month) => new Date(month + '-01T00:00:00Z').toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'long' });

  /* The month as rows of a paper calendar, Sunday first. null where there's no day. */
  function weeks(month) {
    const first = Date.parse(month + '-01T00:00:00Z'), lead = new Date(first).getUTCDay();
    const days = (Date.parse(nextMonth(month) + '-01T00:00:00Z') - first) / DAY;
    return Array.from({ length: Math.ceil((lead + days) / 7) }, (_, w) =>
      Array.from({ length: 7 }, (_, d) => { const n = w * 7 + d - lead + 1; return n >= 1 && n <= days ? n : null; }));
  }

  const shortDay = (t) => new Date(t).toLocaleDateString('en-US', { timeZone: ZONE, weekday: 'short', month: 'short', day: 'numeric' }).replace(',', '');   // 'Sun Feb 7'
  function clock(t) {                                                     // '11 AM', '6:30 PM'
    const [h, m] = there(t).slice(11).split(':');
    return `${h % 12 || 12}${m === '00' ? '' : ':' + m} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const timeText = (e) => clock(e.starts_at) + (e.ends_at ? ' to ' + clock(e.ends_at) : '');
  const priceText = (e) => e.free ? 'Free' : (e.price_exact ? '$' : 'From $') + (Number.isInteger(e.price) ? e.price : e.price.toFixed(2));
  const whereText = (e) => [e.venue, e.area].filter(Boolean).join(', ');
  const eventLink = (e) => `${SITE}/events/?e=${e.slug}`;

  /* `view` is 'creative' or 'culture'. The database already put ours first, then by date. Nothing that's over gets here, so an event from before
     `first`, the page's first month, is still on from last night. It goes with that month. */
  const shown = (events, view, month, first) => events.filter((e) => e[view] && (dayOf(e.starts_at).startsWith(month) || (month === first && dayOf(e.starts_at) < first)));

  function closedWords(now) {
    const opens = monthDates(FIRST).send, next = nextEmail(now), theirs = `Leave your email below and ${monthName(next.month)}\u2019s events come to you `;
    return now < Date.parse(opens) ? { title: `The calendar opens ${dayName(opens)}.`, text: theirs + 'that morning.' }
      : { title: 'Opening soon.', text: theirs + dayName(next.send) + '.' };
  }

  /* Goes behind "Almost done." The month before the next email's is on the page already, if it has events.
     "Around", because an email waits when something's wrong with it. */
  function firstEmailWords(now, events) {
    const next = nextEmail(now), on = monthBy(next.month, -1);
    return `Your first email comes around ${dayName(next.send)}.` + (events.some((e) => dayOf(e.starts_at).startsWith(on)) ? ` ${monthName(on)} is on the calendar now.` : '');
  }

  // ---- add to calendar. An event without an end time takes four hours, the same as in the database.
  const overAt = (e) => e.ends_at || new Date(Date.parse(e.starts_at) + 4 * HOUR);
  const stamp = (t) => there(t).replace(/[-:]/g, '').replace(' ', 'T') + '00';
  const aboutText = (e) => (e.blurb ? e.blurb + ' ' : '') + eventLink(e);
  const googleLink = (e) => 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
    action: 'TEMPLATE', text: e.title, dates: stamp(e.starts_at) + '/' + stamp(overAt(e)), ctz: ZONE, location: whereText(e), details: aboutText(e),
  });

  /* The file Apple and Outlook open. It carries Toronto's own clock changes, so the time is right wherever it's opened. */
  function icsFile(e, now) {
    const text = (v) => v.replace(/[\\;,]/g, '\\$&'), size = (c) => new TextEncoder().encode(c).length;
    const change = (kind, from, to, rule) => [`BEGIN:${kind}`, `DTSTART:${rule[0]}`, `RRULE:FREQ=YEARLY;${rule[1]}`, `TZOFFSETFROM:-0${from}00`, `TZOFFSETTO:-0${to}00`, `END:${kind}`];
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gas Noir Digital//Events//EN', 'BEGIN:VTIMEZONE', 'TZID:' + ZONE,
      ...change('STANDARD', 4, 5, ['20071104T020000', 'BYMONTH=11;BYDAY=1SU']), ...change('DAYLIGHT', 5, 4, ['20070311T020000', 'BYMONTH=3;BYDAY=2SU']), 'END:VTIMEZONE',
      'BEGIN:VEVENT', `UID:${e.id}@gasnoir.digital`, 'DTSTAMP:' + new Date(now).toISOString().replace(/[-:]|\.\d+/g, ''),
      `DTSTART;TZID=${ZONE}:${stamp(e.starts_at)}`, `DTEND;TZID=${ZONE}:${stamp(overAt(e))}`,
      'SUMMARY:' + text(e.title), 'LOCATION:' + text(whereText(e)), 'DESCRIPTION:' + text(aboutText(e)), 'URL:' + eventLink(e), 'END:VEVENT', 'END:VCALENDAR',
    ];
    return lines.map((line) => {                                          // no line over 75 bytes: the rest goes on the next one, behind a space
      let out = '', n = 0;
      for (const c of line) { if (n + size(c) > 74) { out += '\r\n '; n = 1; } out += c; n += size(c); }
      return out + '\r\n';
    }).join('');
  }

  /* What Google reads. `files` is the address of the public flyers. */
  const eventData = (e, files) => ({
    '@context': 'https://schema.org', '@type': 'Event', name: e.title, url: eventLink(e), startDate: e.starts_at, endDate: e.ends_at || undefined,
    eventStatus: 'https://schema.org/Event' + (e.cancelled ? 'Cancelled' : 'Scheduled'), description: e.blurb || undefined, image: e.flyer ? files + e.flyer : undefined,
    location: { '@type': 'Place', name: e.venue || e.area, address: e.area || e.venue },
    offers: { '@type': 'Offer', price: e.free ? 0 : e.price, priceCurrency: 'CAD', url: e.ticket_url || eventLink(e) },
  });

  // ---- the event form, on the submit page and the review page. The keys are the function's own (fields.ts).
  const PROBLEMS = {
    title: { missing: 'What\u2019s it called?', length: 'Use 3 to 90 characters.' },
    date: { missing: 'Pick a date.', past: 'That time has already passed.', far: 'That\u2019s more than 120 days away. Send it closer to the day.' },
    start: { missing: 'When does it start?' },
    venue: { missing: 'Add a venue or an area.' },
    views: { missing: 'Pick one, or both.' },
    price: { missing: 'Pick one.' },
    amount: { missing: 'How much?', wrong: 'Use a number, like 15 or 12.50.' },
    ticket_url: { wrong: 'Use the full link, starting with https://' },
    handle: { wrong: 'Only the name, like @yourname.' },
    name: { missing: 'Who are we writing to?' },
    email: { missing: 'We need this to answer you.', wrong: 'Check your email address.' },
    permission: { missing: 'Tick this so we can post it.' },
    reason: { missing: 'Write a short reason, or press Decline quietly.', length: 'Use up to 300 characters.' },
    flyer: { type: 'That picture didn\u2019t work.', size: 'That picture is too big.', location: 'That file says where it was taken. Try a screenshot of it.' },
  };
  const problem = (name, key) => (PROBLEMS[name] || {})[key] || { missing: 'This one is needed.', length: 'That\u2019s too long.' }[key] || 'Check this one.';

  /* What was typed, in the shape the function wants. `data` is a FormData. */
  function readForm(data) {
    const f = {};
    for (const name of ['title', 'date', 'start', 'end', 'venue', 'area', 'price', 'amount', 'blurb', 'age', 'ticket_url', 'handle', 'name', 'email', 'website']) f[name] = String(data.get(name) || '').trim();
    if (f.ticket_url && !f.ticket_url.includes('://')) f.ticket_url = 'https://' + f.ticket_url;
    return { ...f, views: data.getAll('views'), help: data.getAll('help'), permission: data.has('permission'), ours: data.has('ours') };
  }

  /* Puts saved answers back. `pairs` is [[name, value], …], with a name twice when two boxes were ticked. */
  function fillForm(form, pairs) {
    for (const field of form.elements) {
      const values = pairs.filter(([k]) => k === field.name).map(([, v]) => String(v ?? ''));
      if (field.type === 'radio' || field.type === 'checkbox') field.checked = values.includes(field.value); else if (field.name) field.value = values[0] || '';
    }
  }

  /* Writes each problem beside its field and goes to the first one. False when none of them has a field here. */
  function mark(form, bad) {
    let first = null;
    for (const box of form.querySelectorAll('[data-f]')) {
      const old = box.querySelector('.err'), key = bad[box.dataset.f], field = box.querySelector('input, textarea');
      if (old) { old.remove(); field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby'); }
      if (!key) continue;
      box.append(el('p', { class: 'err', id: 'err-' + box.dataset.f }, problem(box.dataset.f, key)));
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', 'err-' + box.dataset.f);
      first = first || field;
    }
    if (first) first.focus();
    return !!first;
  }

  /* Makes a tag. Strings go in as text, so nothing an organizer typed can become code. */
  function el(name, attrs, ...inside) {
    const n = document.createElement(name);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v);
    n.append(...inside.filter(Boolean));
    return n;
  }

  /* Stops a request that takes too long. (AbortSignal.timeout does this too, but not on older iPhones.) */
  function giveUp(ms) {
    const c = new AbortController();
    setTimeout(() => c.abort(), ms);
    return c.signal;
  }

  const api = {
    monthDates, nextEmail, dayName, SITE, HOUR, DAY, there, months, nextMonth, monthName, weeks, shortDay, timeText, priceText, whereText, eventLink, shown, closedWords, firstEmailWords,
    googleLink, icsFile, eventData, PROBLEMS, problem, readForm, fillForm, mark, el, giveUp,
  };
  root.GNDEvents = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
