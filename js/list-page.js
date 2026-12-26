/* ============================================
   GAS NOIR — /list and /rsvp page behaviour.
   Reads the form, checks it, hands it to GNList (js/list-capture.js),
   and only shows "You're in" when the row really landed.
   Anything that couldn't send is retried while the page is open and on the next visit.
============================================ */
(function () {
  'use strict';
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

  btn.disabled = false;                                              // the form only works once this script is running

  // ---------- resend anything that couldn't go out ----------
  var waits = [5000, 15000, 45000, 120000], tries = 0, timer = null, flushing = false;
  function retry() {
    if (flushing || !cap.queued()) return;
    flushing = true;
    cap.flush().then(function (sent) {
      flushing = false;
      if (sent && statusEl.getAttribute('data-queued') === '1') {
        statusEl.removeAttribute('data-queued');
        statusEl.className = 'status ok';
        statusEl.textContent = 'Sent. You\'re in.';
      }
      if (cap.queued() && tries < waits.length) { clearTimeout(timer); timer = setTimeout(retry, waits[tries++]); }
    });
  }
  retry();
  window.addEventListener('online', function () { tries = 0; retry(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') retry(); });

  var TEXTS_LIVE = false;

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

  function doneText(sms, email) {
    var what = kind === 'rsvp' ? 'the details' : 'when something\'s on';
    if (sms && email) return 'We\'ll email you ' + what + ', and text you too once our texts start. To leave, tap unsubscribe in any email or reply STOP to any text. If you ever replied STOP to us, reply START to that text to get texts again.';
    if (sms) return 'Our texts start soon, and we\'ll text you ' + what + ' then. Want them sooner? ' + (kind === 'rsvp' ? 'RSVP' : 'Sign up') + ' again and tick "Email me". To stop texts, reply STOP any time. If you ever replied STOP to us, reply START to that text to get them again.';
    return kind === 'rsvp'
      ? 'You\'re on the guest list. We\'ll email you the details. Every email has an unsubscribe link.'
      : 'You\'re saved. We\'ll email you when something\'s on. Every email has an unsubscribe link.';
  }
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
    btn.disabled = true; btn.textContent = 'Saving…';
    cap.submit(kind, fields, meta, { client_id: clientId }).then(function (r) {
      btn.disabled = false; btn.textContent = btn.getAttribute('data-label');
      if (r.ok) {
        clientId = window.GNList.uuid();
        var t = el('gn-done-text');
        if (t) t.textContent = doneText(fields.consent_sms, fields.consent_email);
        form.hidden = true; done.hidden = false; done.focus(); return;
      }
      if (r.error) { showError(r.error); return; }
      if (r.queued) {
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
})();
