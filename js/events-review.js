/* /events/review/: where Jerome decides about one event, or about the monthly email. It only opens with a link from an email.
   Opening it only looks. Nothing changes until he presses a button. Tests: tests/events.test.cjs */
(function (root) {
  'use strict';
  const C = root.GNDEvents || require('./events-core.js'), { el } = C;

  /* The code sits after the #, so it never reaches our logs. */
  function linkIn(hash) {
    const [, id, month, code] = /^#(?:e=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|m=(\d{4}-\d\d))&t=([\w-]{32})$/.exec(hash) || [];
    return code ? (id ? { kind: 'event', id, code } : { kind: 'issue', month, code }) : null;
  }

  // ---- words
  const STATE = {
    pending: 'Waiting for you. It isn\u2019t on the calendar yet.', approved: 'Approved.', cancelled: 'Cancelled. It stays on the calendar with that label until its date passes.',
    declined: 'Declined.', removed: 'Taken down.', expired: 'Its date passed before anybody decided.',
  };
  const DONE = {
    approve: 'Approved. Its share link works now.', edit: 'Saved.', cancel: 'Marked cancelled. People who have it from the email will see that.', remove: 'Taken down.',
    decline: 'Declined. They get your reason by email.', decline_quiet: 'Declined. They don\u2019t get an email.', resend: 'Sending it again.',
  };
  const ALREADY = { approve: 'Already approved.', cancel: 'Already cancelled.', remove: 'Already taken down.', decline: 'Already declined.', decline_quiet: 'Already declined.' };
  const said = (action, result) => ({
    ok: DONE[action], already: ALREADY[action] || 'Already done.', fields: 'Check the marked fields.',
    changed: 'This changed after you opened it. Here\u2019s how it is now. Look again, then press the button again.',
  }[result] || 'That can\u2019t be done any more. Here\u2019s how it is now.');

  // Word for word the ones in his phone alert (supabase/functions/calendar/letters.ts)
  const WHY = {
    first: 'The first one ever needs your Send.',
    few_events: 'Fewer than 8 events are approved, so it waits for your Send.',
    no_preview: "The preview didn't get to you in time, so it waits for your Send.",
    late_preview: 'The preview came less than a day before, so it waits for your Send.',
    no_events: "There isn't one approved event. Approve some, then press Send.",
    no_people: 'Nobody is on the Monthly events list in Brevo. Get that fixed, then press Send.',
    few_emails: "Brevo doesn't have enough emails left today for everybody. Up to 240 people: press Send tomorrow. More than that: it needs the paid plan.",
    stopped_there: "Brevo stopped it, so some people may not have it yet. Open Brevo, find \"GND events MONTH\" under suspended campaigns, and press Resume. It then only goes to people who didn't get it. This page notices by itself. If Brevo won't resume it, press Stop.",
    gone: "It was deleted inside Brevo, so nobody can say who got it, and we don't send another one. Press Stop to end these alerts.",
    brevo: "Brevo said no, or didn't answer. Press Try again. We ask Brevo first, so nobody gets it twice.",
  };
  function monthWords(i, now) {
    const n = i.events.length, when = now < Date.parse(i.send_at) ? C.dayName(i.send_at) + ' at 10 AM' : 'within 15 minutes';
    const off = 'The monthly email\u2019s switch is off, so ', brevos = 'it only goes out if Brevo has it already.';
    const paid = Math.max(i.people, i.brevo_people || 0) > 240 ? ' More than 240 people don\u2019t fit in one day on Brevo\u2019s free plan, so without the paid plan it gets held.' : '';
    if (['held', 'failed'].includes(i.status)) return (WHY[i.hold_reason] || WHY.brevo).replace('MONTH', i.month);
    if (['previewed', 'approved'].includes(i.status) && !i.numbers.state.email_on) return off + (i.has_campaign ? brevos : 'nothing goes out, even after you press Send.');
    if (i.status === 'sending') return i.numbers.state.email_on ? 'We\u2019re handing it to Brevo, or Brevo is sending it. Nothing to press.' : off + brevos;
    if (i.status === 'approved') {
      if (i.has_campaign) return 'You said yes. We ask Brevo first what became of it.';
      if (!n) return 'You said yes, but there isn\u2019t one approved event. Approve some before it goes, or it gets held.';
      return `You said yes. It goes out ${when}.` + paid;
    }
    if (i.status === 'previewed') {
      if (!n) return WHY.no_events;
      if (i.first) return 'The first one ever needs your Send. ' + (i.numbers.state.is_open ? `Press it and it goes out ${when}.` : `That press also opens the calendar ${when}.`);
      if (n < 8) return `${n} event${n === 1 ? ' is' : 's are'} approved, and with fewer than 8 it waits for your Send.`;
      return `It goes out ${when}, as long as the preview reached you a day before that. Don\u2019t want it to? Press Stop.` + paid;
    }
    return { sent: `It went out ${C.dayName(i.sent_at || i.send_at)}.`, stopped: i.has_campaign ? 'You stopped it on our side. If Brevo already has it, only Brevo can stop it. Press Send and we ask Brevo first what became of it.' : 'You stopped it. It only goes out if you press Send.', skipped: 'This month was skipped.' }[i.status] || 'It isn\u2019t ready yet.';
  }
  const peopleWords = (i) => (i.people === 1 ? '1 person' : i.people + ' people') + ' on our side' + (i.brevo_people === null ? '. Brevo\u2019s count couldn\u2019t be read.' : `, ${i.brevo_people} in Brevo.`);

  /* An event as answers for its form. */
  const pairs = (e) => [
    ['title', e.title], ['date', C.there(e.starts_at).slice(0, 10)], ['start', C.there(e.starts_at).slice(11)], ['end', e.ends_at ? C.there(e.ends_at).slice(11) : ''], ['venue', e.venue], ['area', e.area],
    ...['creative', 'culture'].filter((v) => e[v]).map((v) => ['views', v]), ['price', e.free ? 'free' : e.price_exact ? 'exact' : 'from'], ['amount', e.price], ['blurb', e.blurb], ['age', e.age],
    ['ticket_url', e.ticket_url], ['handle', e.handle], ...(e.ours ? [['ours', 'on']] : []),
  ];

  if (typeof module !== 'undefined' && module.exports) { module.exports = { linkIn, said, pairs, monthWords, peopleWords, WHY }; return; }

  // ---- the page
  const $ = (id) => document.getElementById(id), form = $('event'), link = linkIn(location.hash);
  const say = (words) => { $('say').textContent = words; };
  async function call(route, body) {
    const res = await fetch(`${root.GND_CONFIG.supabaseUrl}/functions/v1/calendar/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: C.giveUp(30000),
    });
    const answer = await res.json();
    if (!res.ok) throw new Error(answer.error);
    return answer;
  }

  let event = null;
  const flyer = root.GNDPhoto.flyerField($('flyer-field'), () => {});
  function showEvent({ event: e, flyer_url }) {
    event = e;
    $('heading').textContent = e.title;
    $('state').textContent = STATE[e.status] + (e.status === 'pending' && !e.moves.includes('approve') ? ' Its date has passed. To approve it, change the date and save first.' : '');
    const name = e.email && { yes: 'Our yes', no: 'Our no' }[e.email.kind], how = e.email && { pending: 'is on its way to them.', sending: 'is on its way to them.', sent: 'went out.', failed: 'didn\u2019t go out.' }[e.email.status];
    $('letter').hidden = !how;
    $('letter').firstElementChild.textContent = how ? `${name} ${how}` : '';
    $('letter').lastElementChild.hidden = !how || e.email.status !== 'failed';
    const shared = ['approved', 'cancelled'].includes(e.status), a = (href, more) => el('a', { href, ...more }, href.replace(/^mailto:/, ''));
    $('facts').replaceChildren(...[
      ['From', e.organizer_name], ['Email', e.organizer_email && a('mailto:' + e.organizer_email)], ['Sent in', C.dayName(e.created_at)], ['Help with', (e.help_wanted || []).join(', ')],
      ['Tickets', e.ticket_url && a(e.ticket_url, { target: '_blank', rel: 'noopener nofollow ugc' })], ['Reason', e.decline_reason], ['Share', shared && a(C.eventLink(e))],
    ].filter(([, v]) => v).map(([k, v]) => el('div', null, el('dt', null, k), el('dd', null, v))));
    C.mark(form, {});
    C.fillForm(form, pairs(e));
    flyer.old = flyer_url;
    flyer.set(null);
    document.querySelector('[data-act=approve]').textContent = e.status === 'pending' ? 'Approve' : e.status === 'cancelled' ? 'Put it back on' : 'Approve it after all';
    for (const b of document.querySelectorAll('[data-act]')) if (b.dataset.act !== 'resend') b.hidden = !e.moves.includes(b.dataset.act);
    $('no').hidden = !e.moves.includes('decline');
    form.hidden = !e.moves.length;
    $('event-view').hidden = false;
  }

  function showMonth({ issue: i, html }) {
    $('heading').textContent = `${C.monthName(i.month)}\u2019s email`;
    $('month-state').textContent = monthWords(i, Date.now());
    for (const b of document.querySelectorAll('[data-press]')) b.hidden = !i.can.includes(b.dataset.press);
    $('month-people').textContent = peopleWords(i);
    $('month-events').replaceChildren(...!i.events.length ? [el('li', null, 'Nothing yet')] : i.events.map((e) => el('li', null, el('a', { href: e.link }, e.title), ` ${C.shortDay(e.starts_at)}${e.ours ? '. Gas Noir event' : ''}`)));
    if (html) { $('month-email').lastElementChild.srcdoc = html; $('month-email').hidden = false; }
    $('month-view').hidden = false;
  }

  document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-act], [data-press]');
    if (!b) return;
    const { act, press } = b.dataset, all = document.querySelectorAll('[data-act], [data-press]');
    all.forEach((x) => { x.disabled = true; });
    say('One second.');
    try {
      if (press) {
        const got = await call('issue', { month: link.month, code: link.code, action: press });
        showMonth(got);
        say(got.result === 'ok' ? 'Done.' : got.result === 'already' ? 'Already done.' : 'That can\u2019t be done any more. Here\u2019s how it is now.');
      } else {
        await flyer.ready;
        const edits = ['approve', 'edit'].includes(act);                  // a no doesn't need the fields to be right
        const got = await call('decide', { id: link.id, code: link.code, rev: event.rev, action: act, reason: $('reason').value, ...(edits ? { fields: C.readForm(new FormData(form)), flyer: flyer.value } : {}) });
        say(said(act, got.result));
        if (got.result === 'fields') { if (!C.mark(form, got.fields || {})) say('One of these fields isn\u2019t right. Check them all.'); return; }
        showEvent(got);
      }
      scrollTo(0, 0);
      $('heading').focus();
    } catch (err) {
      say(BROKEN[err.message] || 'No answer from our server. Press it again. Nothing happens twice.');
      scrollTo(0, 0);
    } finally { all.forEach((x) => { x.disabled = false; }); }
  });

  // ---- opening the link
  const BROKEN = { link: 'This link doesn\u2019t work. Part of it may be missing. Open it from the email again.', old: 'This link is too old.' };
  if (!link) say(BROKEN.link);
  else call('review', link).then((got) => { say(''); (link.kind === 'event' ? showEvent : showMonth)(got); }).catch((err) => say(BROKEN[err.message] || 'That didn\u2019t load. Check your connection and open the link again.'));
  root.addEventListener('hashchange', () => location.reload());          // another link pasted into the same tab
})(typeof window !== 'undefined' ? window : globalThis);
