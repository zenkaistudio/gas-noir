/* /events/: the month on one side, the list on the other, and a sheet for one event. The look and the words are the approved mock-up's.
   Everything an organizer typed goes onto the page as text, never as HTML. The rules are in events-core.js. Tests: tests/events.test.cjs */
(function (root) {
  'use strict';
  const C = root.GNDEvents || require('./events-core.js'), { el } = C;
  const INBOX = 'jerome.gasnoirdigital@gmail.com';

  /* This month and the next, and the event from a share link wherever it is. It starts a day early: on the 1st, last night's events can still be on. */
  function ask(now, slug) {
    const [from, next] = C.months(now);
    return { p_from: new Date(Date.parse(from + '-01T00:00:00Z') - C.DAY).toISOString().slice(0, 10), p_to: C.nextMonth(next) + '-01', p_slug: slug || null };
  }

  /* The phone's own share sheet. Closed it? Then nothing. The link gets copied only when there's no sheet to open. */
  async function share(e, nav) {
    const link = C.eventLink(e);
    if (nav.share) {
      try { await nav.share({ title: e.title, url: link }); return 'shared'; } catch (err) { if (err.name === 'AbortError') return 'cancelled'; }
    }
    try { await nav.clipboard.writeText(link); return 'copied'; } catch { return 'failed'; }
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { ask, share }; return; }

  // ---- the page
  const $ = (id) => document.getElementById(id);
  const { supabaseUrl, supabaseKey } = root.GND_CONFIG;                   // js/pages.js. A public key: it can run cal_list and cal_count, and read no table
  const FLYERS = supabaseUrl + '/storage/v1/object/public/cal-flyers/';
  const rpc = (name, body, more) => fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', apikey: supabaseKey, Authorization: 'Bearer ' + supabaseKey }, body: JSON.stringify(body), ...more,
  });
  const count = (kind, id) => rpc('cal_count', { p_kind: kind, p_event: id || null }, { keepalive: true }).catch(() => {});
  const keep = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private window */ } } };

  const VIEWS = ['creative', 'culture'], query = new URLSearchParams(location.search), slug = query.get('e'), months = C.months(Date.now());
  const S = {
    mode: 'loading', events: [], month: null,
    view: [query.get('view'), keep.get('gn-events-view')].find((v) => VIEWS.includes(v)) || 'creative',
  };
  const byId = (id) => S.events.find((e) => e.id === id);

  const button = (cls, data, words, ...more) => el('button', { type: 'button', class: cls, ...data }, words, ...more);

  // ---- one event
  const tile = (e) => el('div', { class: 'tile' }, el('b', null, String(Number(C.there(e.starts_at).slice(8, 10)))), el('span', null, e.title));
  function picture(e, alt) {
    if (!e.flyer) return tile(e);
    const img = el('img', { class: 'flyer', src: FLYERS + e.flyer, alt: alt || '', loading: 'lazy' });
    img.onerror = () => img.replaceWith(tile(e));
    return img;
  }
  const label = (e) => e.cancelled ? el('p', { class: 'tag off' }, 'Cancelled') : e.ours && el('p', { class: 'tag' }, 'Gas Noir event');
  const byline = (e) => e.ours ? 'Gas Noir' : e.handle && '@' + e.handle;
  const report = (e) => el('a', { class: 'txt', href: `mailto:${INBOX}?subject=${encodeURIComponent('Report: ' + e.title)}&body=${encodeURIComponent(C.eventLink(e) + '\n\nWhat\u2019s wrong with it: ')}` }, 'Report this event');
  const actions = (e) => !e.cancelled && el('div', { class: 'acts' },
    e.ticket_url && el('a', { class: 'btn', href: e.ticket_url, target: '_blank', rel: 'noopener nofollow ugc', 'data-tickets': e.id }, 'Get tickets'),
    button('btn quiet', { 'data-cal': e.id }, 'Add to calendar'),
    button('txt', { 'data-share': e.id }, 'Going with someone? Send it'));
  const priceAge = (e, between) => C.priceText(e) + (e.age === 'all' ? '' : between + e.age);

  const row = (e) => el('article', { class: 'e' + (e.cancelled ? ' gone' : ''), id: 'e-' + e.id, tabindex: '-1' },
    button('pic', { 'data-open': e.id, 'aria-label': 'Open ' + e.title }, picture(e)),
    el('div', { class: 't' }, label(e), el('h3', null, e.title), el('p', { class: 'date' }, C.shortDay(e.starts_at), el('br'), C.timeText(e)),
      el('p', { class: 'm' }, `${C.whereText(e)}. ${priceAge(e, '. ')}.`, byline(e) && el('br'), byline(e) && el('span', { class: 'ig' }, 'By ' + byline(e)))),
    e.blurb && el('p', { class: 'about' }, e.blurb), actions(e),
    el('div', { class: 'foot' }, S.mode === 'open' && button('txt back', { 'data-back': e.id }, 'Back to the month'), report(e)));

  function sheet(e) {
    const line = (name, ...what) => el('div', null, el('dt', null, name), el('dd', null, ...what));
    return el('div', { class: 'ev' + (e.cancelled ? ' gone' : '') }, el('div', { class: 'pic' }, picture(e, 'Flyer for ' + e.title)),
      el('div', null, label(e), el('h2', { id: 'ev-name', tabindex: '-1' }, e.title),
        el('dl', null, line('When', C.dayName(e.starts_at), el('br'), C.timeText(e)), line('Where', C.whereText(e)), line('Price', priceAge(e, ', ')), byline(e) && line('By', byline(e))),
        e.blurb && el('p', { class: 'about' }, e.blurb), actions(e), report(e)));
  }

  // ---- the month. A week with something on opens up to show the flyers; a quiet one stays a slim line of dates.
  function month(list, turned) {
    const today = C.there(Date.now()).slice(0, 10);
    const small = (e) => button(`c${e.ours ? ' ours' : ''}${e.cancelled ? ' gone' : ''}`, { 'data-go': e.id, 'aria-label': `${C.dayName(e.starts_at)}: ${e.title}${e.cancelled ? ', cancelled' : ''}` }, picture(e));
    const cell = (n) => {
      if (!n) return el('span');
      const day = `${S.month}-${String(n).padStart(2, '0')}`, on = list.filter((e) => C.there(e.starts_at).startsWith(day)).sort((a, b) => a.starts_at < b.starts_at ? -1 : 1);
      return el('div', { class: `dy${on.length ? ' on' : ''}${day === today ? ' now' : ''}`, style: '--i:' + n }, el('i', null, String(n)), ...on.slice(0, 2).map(small),
        on.length > 2 && button('more', { 'data-go': on[2].id, 'aria-label': `${on.length - 2} more on ${C.dayName(on[2].starts_at)}` }, '+' + (on.length - 2)));
    };
    const key = [list.some((e) => e.ours) && el('span', null, 'Gas Noir event'), today.startsWith(S.month) && el('span', { class: 'k-now' }, 'Today')].filter(Boolean);
    return [
      el('div', { class: 'month' + (turned ? ' turned' : '') }, el('div', { class: 'wk names' }, ...['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => el('span', null, d))),
        ...C.weeks(S.month).map((week) => el('div', { class: 'wk' }, ...week.map(cell)))),
      key.length && el('p', { class: 'key' }, ...key),
      list.length && el('p', { class: 'ways' }, el('a', { class: 'txt', href: '/events/submit/' }, 'Submit your event'), el('a', { class: 'txt', href: '#email' }, 'Get the monthly email')),
    ].filter(Boolean);
  }

  // ---- the list, or what stands in for it
  const none = (title, ...inside) => el('div', { class: 'none' }, el('h2', null, title), ...inside);
  const submit = (cls, words) => el('a', { class: cls, href: '/events/submit/' }, words);
  const MESSAGES = {
    loading: () => el('p', { class: 'none', role: 'status' }, 'Getting the events.'),
    failed: () => el('div', { role: 'alert' }, none('Events didn\u2019t load.', button('btn', { 'data-again': '' }, 'Try again'))),
    closed: () => { const w = C.closedWords(Date.now()); return none(w.title, el('p', null, w.text), el('div', { class: 'acts' }, el('a', { class: 'btn', href: '#email' }, 'Get the email'), submit('btn quiet', 'Submit your event'))); },
    open: () => none(`Nothing here yet for ${C.monthName(S.month)}.`, el('p', null, 'Running something?'), submit('btn', 'Submit it')),
  };
  function rows(late, list) {
    const ours = list.filter((e) => e.ours), rest = list.filter((e) => !e.ours), open = S.mode === 'open';
    const heading = open ? `${ours.length ? 'More in ' : ''}${C.monthName(S.month)}, by date` : 'Shared event';
    return [late.length && el('h2', { class: 'grp' }, 'From last night'), ...late.map(row), ours.length && el('h2', { class: late.length ? 'grp' : 'sr' }, 'Gas Noir events'), ...ours.map(row), rest.length && el('h2', { class: open ? 'grp' : 'sr' }, heading), ...rest.map(row)].filter(Boolean);
  }

  const seen = new Set();
  function draw(turned) {
    const open = S.mode === 'open', all = open ? C.shown(S.events, S.view, S.month, months[0]) : S.events;
    const late = open ? all.filter((e) => C.there(e.starts_at) < S.month) : [], list = all.filter((e) => !late.includes(e));
    document.body.dataset.mode = S.mode;
    $('controls').hidden = !open;
    document.querySelector(`[name=view][value=${S.view}]`).checked = true;
    document.querySelectorAll('[data-month]').forEach((b, i) => { b.textContent = C.monthName(months[i]); b.setAttribute('aria-pressed', months[i] === S.month); });
    $('grid').replaceChildren(...open ? month(list, turned) : []);
    $('list').replaceChildren(...rows(late, list), ...open && list.length ? [] : [MESSAGES[S.mode]()]);
    $('google').textContent = JSON.stringify(all.map((e) => C.eventData(e, FLYERS)));
    if (turned) $('count').textContent = `${list.length} event${list.length === 1 ? '' : 's'} in ${C.monthName(S.month)}`;
    if (open && !seen.has(S.view)) { seen.add(S.view); count('view_' + S.view); }
    stick();
  }
  /* Laptop: the calendar stays beside the list, under the menu. Taller than the window? Then its lower edge is what stays. */
  function stick() { const side = document.querySelector('.side'); side.style.top = Math.min(98, innerHeight - side.offsetHeight - 20) + 'px'; }

  async function load() {
    S.mode = 'loading';
    draw();
    try {
      const res = await rpc('cal_list', ask(Date.now(), slug), { signal: C.giveUp(12000) });
      if (!res.ok) throw new Error(String(res.status));
      const { open, events } = await res.json();
      const here = (m) => events.some((e) => VIEWS.some((v) => C.shown([e], v, m, months[0]).length));
      Object.assign(S, { mode: open ? 'open' : 'closed', events });
      // The month to start on: the shared event's, the one in the address, or this one, unless nothing is left in it.
      const wanted = events.find((e) => e.slug === slug);
      if (wanted && !wanted[S.view]) S.view = VIEWS.find((v) => wanted[v]);
      S.month = S.month || months.find((m) => wanted ? C.there(wanted.starts_at).startsWith(m) : m === query.get('m')) || months.find(here) || months[0];
      document.querySelector('form[data-signup-source]').setAttribute('data-signup-next', C.firstEmailWords(Date.now(), open ? events : []));
      draw();
      if (slug && !wanted) toast('That event isn\u2019t here any more.');
      if (open && wanted) arrive(wanted);
    } catch { S.mode = 'failed'; draw(); }
  }

  // ---- moving around. The phone's Back button closes the sheet, and brings you from the list back to the month.
  history.scrollRestoration = 'manual';
  const to = (e) => '?e=' + e.slug;
  let from = null;                                                       // the event you came down from
  function arrive(e) {                                                   // by a share link, or a reload
    if ($('e-' + e.id)) { jump(e.id); if (history.state && history.state.open) showSheet(e); return; }
    history.replaceState(null, '', location.pathname);                   // it's past the two months on the page, so its sheet opens over them
    openSheet(e);
  }
  function jump(id) {
    const n = $('e-' + id);
    if (!n) return;
    n.scrollIntoView({ block: 'start' });
    n.focus({ preventScroll: true });
    n.classList.remove('hit'); void n.offsetWidth; n.classList.add('hit');
  }
  function toMonth() {
    document.querySelector('.side').scrollIntoView({ block: 'start' });
    (document.querySelector(`[data-go="${from}"]`) || document.querySelector('.months button')).focus({ preventScroll: true });
  }
  function showSheet(e) {
    $('sheet-in').replaceChildren(sheet(e));
    $('sheet').showModal();
    $('sheet').scrollTop = 0;
    $('ev-name').focus({ preventScroll: true });
  }
  function openSheet(e) {
    history.pushState({ ...history.state, open: e.id }, '', to(e));
    showSheet(e);
  }
  let closing = false;                                                   // the sheet is already shut when the way back arrives
  $('sheet').addEventListener('close', () => { if (history.state && history.state.open) { closing = true; history.back(); } });
  root.addEventListener('popstate', ({ state }) => {
    const e = state && state.open && byId(state.open), was = $('sheet').open || closing;
    closing = false;
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    if (e) showSheet(e);
    else if (!was && state && state.at) jump(state.at);
    else if (!was && !location.hash) toMonth();
  });

  const DO = {
    go(e) { from = e.id; history[history.state && history.state.at ? 'replaceState' : 'pushState']({ at: e.id }, '', to(e)); jump(e.id); if (e.ours) count('ours', e.id); },
    back(e) { from = e.id; if (history.state && history.state.at) history.back(); else toMonth(); },
    open(e) { openSheet(e); if (e.ours) count('ours', e.id); },
    tickets(e) { count('ticket', e.id); },
    cal(e) {
      $('cal-h').textContent = 'Add ' + e.title;
      $('cal-google').href = C.googleLink(e);
      URL.revokeObjectURL($('cal-file').href);
      $('cal-file').href = URL.createObjectURL(new Blob([C.icsFile(e, Date.now())], { type: 'text/calendar;charset=utf-8' }));
      $('cal-file').download = e.slug + '.ics';
      $('cal').dataset.event = e.id;
      $('cal').showModal();
    },
    async share(e) {
      const how = await share(e, navigator);
      if (how === 'shared' || how === 'copied') count('share', e.id);
      if (how === 'copied') toast('Link copied. Send it to them.');
      if (how === 'failed') toast('Copy this link: ' + C.eventLink(e));
    },
  };
  document.addEventListener('click', (ev) => {
    if (ev.target.nodeName === 'DIALOG') { ev.target.close(); return; }          // beside the sheet
    const b = ev.target.closest('button, a');
    if (!b) return;
    for (const [name, id] of Object.entries(b.dataset)) if (DO[name] && byId(id)) DO[name](byId(id));
    if (b.dataset.close !== undefined) b.closest('dialog').close();
    if (b.dataset.again !== undefined) load().then(() => $('list').focus({ preventScroll: true }));
    if (b.id === 'cal-google' || b.id === 'cal-file') { count('calendar', $('cal').dataset.event); $('cal').close(); }
    if (b.dataset.month) { S.month = months[b.dataset.month]; draw(true); }
  });
  document.querySelectorAll('[name=view]').forEach((r) => r.addEventListener('change', () => { S.view = r.value; keep.set('gn-events-view', r.value); draw(true); }));

  let timer;
  function toast(words) {                                                // it goes inside an open sheet, because behind one nobody sees it
    ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append($('toast'));
    $('toast').textContent = words;
    $('toast').hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => { $('toast').hidden = true; }, 5000);
  }
  $('sheet').addEventListener('close', () => document.body.append($('toast')));

  const next = C.nextEmail(Date.now());
  $('next-email').textContent = `${C.monthName(next.month)}\u2019s list goes out around ${C.dayName(next.send)}.`;
  document.head.append(el('script', { type: 'application/ld+json', id: 'google' }));
  root.addEventListener('resize', stick);
  document.fonts.ready.then(stick);
  load();
})(typeof window !== 'undefined' ? window : globalThis);
