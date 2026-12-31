/* ============================================
   GAS NOIR — /list and /rsvp page behaviour.
   Reads the form, checks it, hands it to GNList (js/list-capture.js),
   and only shows "You're in" when the row really landed.
   Anything that couldn't send is retried while the page is open and on the next visit.

   An email typed here is only a request (net_006): its owner has to press a button in an email first.
   GNDSignup (js/signup.js) asks for that email, with the same id. "Email me about this event" doesn't need it.
   Tests: node --test tests/
============================================ */
(function (root) {
  'use strict';
  var TEXTS_LIVE = false;

  /* ─── what to ask for, and what to say (tested) ─────────────── */
  function joinsByEmail(kind, f) { return kind === 'rsvp' ? f.join_email === true : f.consent_email === true; }

  /* The real answer, or 'waiting' if it takes longer than ms. While Cloudflare asks them something the page has to stay. */
  function firstAnswer(answer, asking, ms) {
    return new Promise(function (resolve) {
      var timer = setTimeout(function look() {
        if (asking()) timer = setTimeout(look, 300); else resolve('waiting');
      }, ms);
      answer.then(function (a) { clearTimeout(timer); resolve(a); });
    });
  }

  /* 'sent', 'tomorrow', '' (no confirm email: Jerome's switch is off) or 'failed'. A failed one may still go out on their next visit,
     but only if Cloudflare asks nothing then, so nobody is told to count on that. */
  function inOneWord(r) { return r.ok ? r.confirm || '' : 'failed'; }

  /* Saves the sign-up and asks for the confirm email at the same time. Only the first one decides if they're in.
     Resolves what GNList says, and when it saved: confirm. If confirm is still 'waiting', or it didn't save, later is a promise of it. */
  function signUp(o) {
    var f = o.fields, answer = Promise.resolve('');
    if (o.conf && !f.website && joinsByEmail(o.kind, f) && !(root.GNList || require('./list-capture.js')).buildRow(o.kind, f, o.meta).error) {
      answer = o.conf.submit({ email: f.email, first_name: f.full_name.trim().split(/\s+/)[0], consent: true }, {
        site: 'gasnoir.digital', client_id: o.id, src: o.meta.src, started_at: o.shownAt,
        consentVersion: o.kind === 'rsvp' ? 'gnd-rsvp-2027-01-v1-draft' : 'gnd-join-2027-01-v1-draft',
        source: o.kind + '-page', page: '/' + o.kind + '/'
      }).then(inOneWord);
    }
    return o.cap.submit(o.kind, f, o.meta, { client_id: o.id }).then(function (r) {
      if (!r.ok) { r.later = answer; return r; }
      return firstAnswer(answer, o.asking, o.ms).then(function (now) {
        return now === 'waiting' ? { ok: true, confirm: now, later: answer } : { ok: true, confirm: now };
      });
    });
  }

  function doneText(kind, sms, email) {
    var what = kind === 'rsvp' ? 'the details' : 'when something\'s on';
    if (sms && email) return 'We\'ll email you ' + what + ', and text you too once our texts start. To leave, tap unsubscribe in any email or reply STOP to any text. If you ever replied STOP to us, reply START to that text to get texts again.';
    if (sms) return 'Our texts start soon, and we\'ll text you ' + what + ' then. Want them sooner? ' + (kind === 'rsvp' ? 'RSVP' : 'Sign up') + ' again and tick "Email me". To stop texts, reply STOP any time. If you ever replied STOP to us, reply START to that text to get them again.';
    return kind === 'rsvp'
      ? 'You\'re on the guest list. We\'ll email you the details. Every email has an unsubscribe link.'
      : 'You\'re saved. We\'ll email you when something\'s on. Every email has an unsubscribe link.';
  }

  /* What the page says once the sign-up is saved. An RSVP is settled whatever happens to the button: that's only about future events. */
  function words(kind, f, confirm) {
    var write = ' again later, or write to hello@gasnoir.digital.', left = ' Unsubscribed before and nothing arrived? Write to hello@gasnoir.digital.';
    if (kind === 'rsvp') {
      return { title: 'You\'re in', text: doneText(kind, f.consent_sms, f.consent_email) + ({
        sent: ' One more step for future events: check your email and press the button in it.' + left,
        tomorrow: ' For future events, one more email comes tomorrow. Press the button in it.',
        waiting: ' If an email from us asks you to press a button, press it, and you\'ll hear about future events too.',
        failed: ' The email that signs you up for future events didn\'t go out. RSVP' + write
      }[confirm] || '') };
    }
    var texts = f.consent_sms ? ' We\'ll text you too once our texts start. To stop texts, reply STOP any time. If you ever replied STOP to us, reply START to that text to get them again.' : '';
    var after = ' After that, we\'ll email you when something\'s on.';
    return {
      sent: { title: 'One more step', text: 'Check your email and press the button in it.' + after + ' Nothing there? Look in your spam folder.' + left + texts },
      tomorrow: { title: 'One more step', text: 'We\'ve already sent a few emails today, so yours comes tomorrow. Press the button in it.' + after + texts },
      waiting: { title: 'You\'re saved', text: 'If an email from us asks you to press a button, press it. That tells us the address is yours.' + texts },
      failed: { title: 'You\'re saved', text: 'But the email that checks your address didn\'t go out. Sign up' + write + texts }
    }[confirm] || { title: 'You\'re on the list', text: doneText(kind, f.consent_sms, f.consent_email) };
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { signUp: signUp, words: words, firstAnswer: firstAnswer }; return; }

  /* ─── the page ──────────────────────────────────────────────── */
  var CFG = {
    url: 'https://zvwriojpfjbcyszovggk.supabase.co',
    key: 'sb_publishable_8BtZE8ixahhRAfr1ZYFslw_MUVFM3AC'          // publishable: can insert a sign-up and nothing else
  };
  var form = document.getElementById('gn-list');
  if (!form || !window.GNList) return;
  var kind = form.getAttribute('data-kind') === 'rsvp' ? 'rsvp' : 'list';
  var cap = window.GNList.create(CFG);

  var params = new URLSearchParams(location.search);
  var meta = { src: params.get('src') || '', ref: params.get('ref') || '' };
  var statusEl = document.getElementById('gn-status');
  var btn = form.querySelector('button[type=submit]');
  var done = document.getElementById('gn-done');
  var clientId = window.GNList.uuid();                               // one id per form fill: tapping again never doubles it
  var shownAt = Date.now();

  btn.disabled = false;                                              // the form only works once this script is running

  // ---------- the confirm email ----------
  var QUESTION = 'One quick check that you\'re a person, just above.', before = [];
  var asking = false, S = window.GNDSignup, slot = document.getElementById('gn-person'), conf = null;   // asking: Cloudflare is showing its "are you a person" box
  if (S && slot && S.isConfigured()) {
    conf = S.create({ endpoint: S.CONFIG.endpoint, getToken: S.tokenGetter(slot, function (on) {
      if (on === asking) return;
      asking = on;
      form.classList[on ? 'add' : 'remove']('asking');
      if (on) {
        before = [statusEl.className, statusEl.textContent];
        statusEl.className = 'status'; statusEl.textContent = QUESTION;
        slot.scrollIntoView({ block: 'nearest' });
      } else if (statusEl.textContent === QUESTION) { statusEl.className = before[0]; statusEl.textContent = before[1]; }
    }) });
    form.addEventListener('input', S.loadTurnstile, { once: true });   // ready by the time they tap
  }
  function resendConfirm() { return conf && conf.queued() ? conf.flush() : null; }   // in the background: it never shows that box

  // ---------- resend anything that couldn't go out ----------
  var waits = [5000, 15000, 45000, 120000], tries = 0, timer = null, flushing = false, asksForConfirm = false, waiting = {};   // waiting: the last sign-up that couldn't go out
  function retry() {
    if (flushing || !cap.queued()) return;
    flushing = true;
    cap.flush().then(function (sent) {
      var start = '', line = '', w = waiting;
      flushing = false;
      if (sent && !cap.has(w.id) && statusEl.getAttribute('data-queued') === '1') {   // an older one going out says nothing about this one
        statusEl.removeAttribute('data-queued');
        statusEl.className = 'status ok';
        start = 'Sent. You\'re ' + (asksForConfirm && kind === 'list' ? 'saved.' : 'in.');
        statusEl.textContent = line = start + (asksForConfirm ? ' If an email from us asks you to press a button, press it.' : '');
      }
      var again = sent ? resendConfirm() : null;
      if (line && asksForConfirm) Promise.all([w.later, again]).then(function () {   // every try is over, and it's still on this device
        if (conf.has(w.id) && statusEl.textContent === line) statusEl.textContent = start + ' But the email with the button didn\'t go out. Tap the button above to try again.';
      });
      if (cap.queued() && tries < waits.length) { clearTimeout(timer); timer = setTimeout(retry, waits[tries++]); }
    });
  }
  retry(); resendConfirm();
  window.addEventListener('online', function () { tries = 0; retry(); resendConfirm(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') retry(); });

  // ---------- messages ----------
  var MESSAGES = {
    name: ['full_name', 'Add your name.'],
    consent: ['consent', kind === 'rsvp'
      ? 'Tick "Email me" or "Text me" so we can send you the details.'
      : 'Tick "Email me", "Text me" or both, so we know how to reach you.'],
    phone: ['phone', 'Add a mobile number we can text (10 digits, or start with + for outside Canada/US).'],
    email: ['email', 'That email doesn\'t look right.'],
    event: ['', 'This RSVP link is missing its event. Join the list instead.'],
    textsoff: ['consent', 'Our texts start soon, so tick "Email me about this event" too. For now, that\'s how the details reach you.'],
    offline: ['', 'No connection right now, and this browser can\'t save it for later. Try again when you\'re back online.']
  };

  function el(id) { return document.getElementById(id); }
  function val(id) { var e = el(id); return e ? e.value : ''; }
  function isChecked(id) { var e = el(id); return !!(e && e.checked); }
  function checked(name) { return Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (i) { return i.value; }); }
  function clearErrors() {
    Array.prototype.forEach.call(form.querySelectorAll('.invalid'), function (e) { e.classList.remove('invalid'); e.removeAttribute('aria-invalid'); });
    Array.prototype.forEach.call(form.querySelectorAll('.field-err'), function (e) { e.textContent = ''; e.hidden = true; });
    statusEl.textContent = ''; statusEl.className = 'status'; statusEl.removeAttribute('data-queued');
  }
  function showError(code) {
    var m = MESSAGES[code] || ['', 'Something went wrong. Please try again.'];
    var err = m[0] && el('err-' + m[0]);
    if (err) {
      err.textContent = m[1]; err.hidden = false;
      var box = el('gn-' + m[0]);
      if (box) { box.classList.add('invalid'); box.setAttribute('aria-invalid', 'true'); box.focus(); }   // aria-describedby reads the error
      else err.scrollIntoView({ block: 'center' });
      return;
    }
    statusEl.className = 'status err';                               // role=status: announced
    statusEl.textContent = m[1];
  }

  // a changed form is a new sign-up; the same form tapped twice is not
  form.addEventListener('input', function (e) { if (e.target && e.target.name !== 'website') clientId = window.GNList.uuid(); });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (btn.disabled) return;
    clearErrors();
    var fields = {
      full_name: val('gn-full_name'), phone: val('gn-phone'), email: val('gn-email'),
      consent_sms: isChecked('gn-consent_sms'), consent_email: isChecked('gn-consent_email'),
      join_sms: isChecked('gn-join_sms'), join_email: isChecked('gn-join_email'),
      groups: checked('groups'), days: checked('days'),
      event_code: form.getAttribute('data-event') || '', website: val('gn-website')
    };
    // Texts aren't live yet: an RSVP must also tick email, or the details never reach them. Set to true when Twilio is approved.
    if (!TEXTS_LIVE && kind === 'rsvp' && fields.consent_sms && !fields.consent_email) { showError('textsoff'); return; }
    var id = clientId;                                               // they can still change the form while it's saving
    btn.disabled = true; btn.textContent = 'Saving…';
    asksForConfirm = !!conf && joinsByEmail(kind, fields);
    function say(confirm) {
      var w = words(kind, fields, confirm), title = el('gn-done-title');
      if (title) title.textContent = w.title;                        // a page they opened before this script came has no id there
      el('gn-done-text').textContent = w.text;
    }
    signUp({ kind: kind, fields: fields, meta: meta, id: id, shownAt: shownAt, cap: cap, conf: conf, asking: function () { return asking; }, ms: 8000 }).then(function (r) {
      btn.disabled = false; btn.textContent = btn.getAttribute('data-label');
      if (r.ok) {
        clientId = window.GNList.uuid();
        say(r.confirm);
        if (r.later) r.later.then(say);
        if (conf) form.classList.add('saved'); else form.hidden = true;   // Cloudflare may still ask: its box is in the form, and stays (list.css)
        done.hidden = false; done.focus(); return;
      }
      if (r.error) { showError(r.error); return; }
      if (r.queued) {
        waiting = { id: id, later: r.later };
        statusEl.className = 'status';
        statusEl.setAttribute('data-queued', '1');
        statusEl.textContent = 'No connection right now. Your details are saved on this device and will send as soon as you\'re back online.';
        tries = 0; clearTimeout(timer); timer = setTimeout(retry, waits[tries++]);
        return;
      }
      statusEl.className = 'status err';
      statusEl.textContent = 'We couldn\'t save that. Check your details and try again.';
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
