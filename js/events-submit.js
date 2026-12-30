/* /events/submit/: an organizer sends us an event. What they type stays on their device until it's in.
   The rules for each field live in supabase/functions/calendar/fields.ts. Here we only check what's missing. Tests: tests/events.test.cjs */
(function (root) {
  'use strict';
  const C = root.GNDEvents || require('./events-core.js'), { el } = C;
  const INBOX = 'jerome.gasnoirdigital@gmail.com', PERMISSION = 'cal-permission-2027-01-v1-draft';

  function missing(f) {
    const bad = {};
    for (const name of ['title', 'date', 'start', 'price', 'name', 'email']) if (!f[name]) bad[name] = 'missing';
    if (!f.venue && !f.area) bad.venue = 'missing';
    if (!f.views.length) bad.views = 'missing';
    if (f.price && f.price !== 'free' && !f.amount) bad.amount = 'missing';
    if (!f.permission) bad.permission = 'missing';
    return bad;
  }

  /* Three tries. `post` gives [status, answer], or throws when there's no connection. Every try carries the same id, so an event that got in
     on a try we never heard back from isn't added twice. */
  async function send(post, wait) {
    for (const pause of [0, 1500, 4000]) {
      if (pause) await wait(pause);
      const [status, answer] = await post().catch(() => [0, {}]);
      if (status === 200) return { state: 'done', flyer: answer.flyer };
      if (['fields', 'closed', 'day_limit', 'full'].includes(answer.error)) return { state: answer.error, fields: answer.fields };
      if (status && status < 500 && !['turnstile', 'too_fast'].includes(answer.error)) break;   // the same thing again gets the same no
    }
    return { state: 'failed' };
  }

  /* The id this try goes out with. The same answers keep it, so trying again can't add the event twice. Changed answers get a new one:
     the last try may have got in without us hearing back, and then the change would be lost behind "Got it." */
  function idFor(last, f, picture, uuid) {
    const tried = JSON.stringify([f, picture && [picture.length, picture.slice(-200)]]);
    return { id: last.tried && last.tried !== tried ? uuid() : last.id, tried };
  }

  const mail = (subject, body) => `mailto:${INBOX}?subject=${encodeURIComponent(subject)}` + (body ? '&body=' + encodeURIComponent(body) : '');
  function mailLink(f) {
    const views = { creative: 'Creatives + business owners', culture: 'Black + Caribbean Toronto' }, price = { free: 'Free', exact: '$' + f.amount, from: 'From $' + f.amount };
    return mail('Event: ' + f.title, [['Event', f.title], ['Date', f.date], ['Time', [f.start, f.end].filter(Boolean).join(' to ')], ['Venue', f.venue], ['Area', f.area], ['Shows in', f.views.map((v) => views[v]).join(', ')],
      ['Price', price[f.price]], ['About', f.blurb], ['Age', f.age], ['Tickets', f.ticket_url], ['Instagram', f.handle], ['Help with', f.help.join(', ')], ['Name', f.name], ['Email', f.email]]
      .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n') + '\n\nAdd your flyer to this email if you have one.');
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { missing, send, idFor, mailLink }; return; }

  // ---- the page
  const $ = (id) => document.getElementById(id), form = $('event'), opened = Date.now();
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const DRAFT = 'gnd-event-draft', FLYER = 'gnd-event-flyer';
  const keep = (key, v) => { try { if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); } catch { /* full, or a private window */ } };
  const kept = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
  const say = (words, link, text) => $('say').replaceChildren(words, link ? ' ' : '', link ? el('a', { href: link }, text) : '');

  // ---- the draft. The permission box is never filled in for them.
  const draft = JSON.parse(kept(DRAFT) || 'null');
  let last = draft ? { id: draft.id, tried: draft.tried } : { id: root.GNDSignup.uuid() };
  const save = () => keep(DRAFT, JSON.stringify({ ...last, typed: [...new FormData(form)].filter(([k, v]) => v && k !== 'permission') }));
  const flyer = root.GNDPhoto.flyerField($('flyer-field'), (b) => { keep(FLYER, b); save(); });
  if (draft) {
    C.fillForm(form, draft.typed);
    if (kept(FLYER)) flyer.set(kept(FLYER));
    $('kept').hidden = false;
  }
  const clear = () => { keep(DRAFT); keep(FLYER); };
  $('again').addEventListener('click', () => { clear(); location.reload(); });

  /* A typo here sends their answer to a stranger, so the address is shown again beside the button. */
  const showAddress = () => { $('to').textContent = form.email.value.trim(); $('to-line').hidden = !form.email.value.includes('@'); };
  form.addEventListener('input', () => { save(); showAddress(); });
  showAddress();

  const isPerson = root.GNDSignup.tokenGetter($('person'), (asking) => { if (asking) say('One quick check that you\u2019re a person, just above.'); });
  const src = (/[?&]src=([a-z0-9-]{1,40})(?=&|$)/i.exec(location.search) || [])[1];
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = C.readForm(new FormData(form)), button = form.querySelector('[type=submit]');
    if (C.mark(form, missing(f))) { say('Check the marked fields.'); return; }
    button.disabled = true;
    say('Sending.');
    await flyer.ready;
    const picture = flyer.value;
    last = idFor(last, f, picture, root.GNDSignup.uuid);
    save();
    await wait(3200 - (Date.now() - opened));                            // the function takes anything faster for a robot
    const got = await send(async () => {
      const turnstile_token = await isPerson();
      const res = await fetch(root.GND_CONFIG.supabaseUrl + '/functions/v1/calendar/submit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: C.giveUp(30000),
        body: JSON.stringify({ ...f, client_id: last.id, elapsed_ms: Date.now() - opened, turnstile_token, src, permission_version: PERMISSION, flyer: picture }),
      });
      return [res.status, await res.json().catch(() => ({}))];
    }, (ms) => { say('Still trying.'); return wait(ms); });
    button.disabled = false;
    if (got.state === 'done') { clear(); finish(f, got.flyer); return; }
    if (got.state === 'fields' && C.mark(form, got.fields)) { say('Check the marked fields.'); return; }
    say({
      closed: 'We\u2019re not taking events through this form right now.',
      day_limit: 'You\u2019ve sent 5 events in a day, and that\u2019s the most this form takes. Send this one tomorrow, or',
      full: 'A lot of events came in today, so the form is full. Try again tomorrow, or',
    }[got.state] || 'Didn\u2019t send. What you typed is still here.', mailLink(f), got.state in { day_limit: 1, full: 1 } ? 'email it to us' : 'Email it to us');
  });

  function finish(f, flyerState) {
    $('ask').hidden = true;
    $('done').hidden = false;
    $('heading').textContent = 'Got it.';
    $('done-to').textContent = f.email;
    $('done-typo').href = mail('Wrong address for: ' + f.title);
    $('done-flyer').hidden = flyerState !== 'failed';
    $('done-flyer-link').href = mail('Flyer for: ' + f.title);
    const list = document.querySelector('form[data-signup-source]');
    list.email.value = f.email;
    list.setAttribute('data-signup-next', C.firstEmailWords(Date.now(), []));
    scrollTo(0, 0);
    $('heading').focus();
  }
})(typeof window !== 'undefined' ? window : globalThis);
