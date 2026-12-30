/* /events/confirm/: the page behind "Confirm your email". Opening it does nothing. Only the button confirms,
   so a mail scanner that opens every link can't sign anyone up. Tests: tests/events.test.cjs */
(function (root) {
  'use strict';
  const { nextEmail, dayName } = root.GNDEvents || require('./events-core.js');
  const OPEN = 'https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/guide/open';

  /* The code sits after the #, so it never reaches our logs. */
  const codeIn = (hash) => (/^#t=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(hash) || [])[1] || null;

  /* 'confirmed', 'already', 'old', 'blocked', 'unknown', or 'failed' when there was no proper answer */
  async function ask(code, doFetch) {
    try {
      const res = await doFetch(OPEN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: code }) });
      if (res.status === 404) return 'unknown';
      return (res.ok && (await res.json()).state) || 'failed';
    } catch { return 'failed'; }
  }

  function words(state, now) {
    const day = dayName(nextEmail(now).send);
    return {
      confirmed: { title: 'You\u2019re in.', text: `Your first events email comes around ${day}.` },
      already: { title: 'You\u2019re already in.', text: `Nothing else to do. Your next events email comes around ${day}.` },
      old: { title: 'This link is old.', text: 'You unsubscribed after we sent it, so we left things as they are.', link: ['/events/', 'Sign up again'] },
      blocked: { title: 'We can\u2019t send to this address.', text: 'An email we sent there came back, or was marked as spam. If you still want our events, email us and we\u2019ll sort it out.', link: ['mailto:jerome.gasnoirdigital@gmail.com?subject=Events%20email', 'Email us'] },
      unknown: { title: 'This link doesn\u2019t work.', text: 'Part of it may be missing. Try the button in your email again.', link: ['mailto:jerome.gasnoirdigital@gmail.com?subject=Confirm%20link', 'Or email us'] },
    }[state];
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { codeIn, ask, words }; return; }

  const $ = (id) => document.getElementById(id);
  const code = codeIn(location.hash), button = $('yes');
  function show(state) {
    const { title, text, link } = words(state, Date.now());
    $('title').textContent = title;
    $('text').textContent = text;
    button.hidden = true;
    $('say').textContent = '';
    if (link) { $('more').href = link[0]; $('more').textContent = link[1]; $('more').hidden = false; }
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    $('say').textContent = 'One second.';
    const state = await ask(code, fetch);
    button.disabled = false;
    if (state === 'failed') { $('say').textContent = 'That didn\u2019t go through. Check your connection and press it again.'; return; }
    show(state);
    $('title').focus();
  });
  if (!code) show('unknown');
  root.addEventListener('hashchange', () => location.reload());          // another link pasted into the same tab
})(typeof window !== 'undefined' ? window : globalThis);
