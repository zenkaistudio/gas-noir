/* ============================================
   GAS NOIR — Email list signup  →  cap_signups
   Browser → Supabase Edge Function `capture` (Turnstile + honeypot checked
   server-side) → table cap_signups. The browser never writes to the table.

   OFF UNTIL FULLY CONFIGURED. While the Turnstile site key or the mailing
   address below is still a placeholder, this file changes nothing on the page:
   the forms keep their original email hand-off (js/main.js, js/pages.js).
   Once configured it takes over any <form data-signup-source="…">, adds the
   consent box, honeypot and Turnstile slot, and marks the form data-signup-active.

   - The signup is banked in localStorage BEFORE the network call.
   - The queue clears an item only after a 2xx. It is capped, and retried on
     page load, when the device comes back online, and every 15 minutes while
     the tab is visible. Background retries never show a Turnstile challenge.
   - 3 failed tries in a row → the visitor is offered an email hand-off.
   - Success is shown only when the server said 2xx. Never faked.
   - If our service is down, one row also goes where Jerome's alert looks (js/capture.js).

   Form attributes:
   - data-signup-consent="…"  the wording to show and record (CONSENT below). Default: the list.
   - data-signup-unlock       this form opens something. It fires `gnd:signup` once the sign-up is
     saved, or after 6 s if it is safely kept on the device, so a slow server never locks anyone out.
     It waits while Cloudflare asks "are you a person": opening would hide that box.
     It can fire twice: `saved` turns true and the PDF link arrives when the slow answer does.
   - data-signup-next="…"     one more sentence, shown only when a confirm email is on its way (the calendar
     page names the first issue here).
   Tests: node --test tests/
============================================ */
(function (root) {
  'use strict';

  /* ─── CONFIG (one place to swap) ─────────────────────────────── */
  var CONFIG = {
    endpoint: 'https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/capture',
    siteKey: '0x4AAAAAAG-0anzCGSSw1_Pw',            // Cloudflare Turnstile site key (public)
    mailingAddress: '3 Summerland Terrace, Etobicoke, ON M9A 0B4',     // CASL mailing address
    site: 'gasnoir.digital',
    consentVersion: 'gnd-list-2027-01-v1-draft',   // server copy: CONSENT in supabase/functions/capture/handler.ts
    email: 'hello@gasnoir.digital',               // forwards to Jerome's Gmail
    privacyUrl: 'https://gasnoir.digital/privacy-policy',
    // Where Jerome's alert looks, for when our own service is down. Public key, same as js/pages.js.
    leads: { url: 'https://zvwriojpfjbcyszovggk.supabase.co', key: 'sb_publishable_8BtZE8ixahhRAfr1ZYFslw_MUVFM3AC', table: 'gnd_site_requests' }
  };

  /* DRAFT consent wording (SOP default, not lawyer-reviewed). The server stores its
     own copy of this exact string per version; tests/signup.test.cjs checks they match. */
  var CONSENT = {
    'gnd-list-2026-12-v1-draft': 'Yes, email me news, offers and event updates from Gas Noir Digital. I can unsubscribe anytime. ',
    'gnd-guide-2026-12-v1-draft': 'Yes, email me the guide, two follow-ups and news from Gas Noir Digital. I can unsubscribe anytime. ',
    'gnd-list-2027-01-v1-draft': 'Yes, email me news, offers and event updates from Gas Noir Digital. I can unsubscribe anytime. ',
    'gnd-guide-2027-01-v1-draft': 'Yes, email me the guide, two follow-ups and news from Gas Noir Digital. I can unsubscribe anytime. ',
    'gnd-events-2027-01-v1-draft': 'Send me the monthly events email and invites to Gas Noir events. I can unsubscribe anytime. ',
    'gnd-join-2027-01-v1-draft': 'Email me about Gas Noir events and news. Every email has an unsubscribe link. ',            // the box on /list/
    'gnd-rsvp-2027-01-v1-draft': 'Email me about future Gas Noir events and news. Every email has an unsubscribe link. '      // "future events" on /rsvp/
  };
  /* What somebody said yes to never changes, so the December wordings keep the address they had. */
  var DECEMBER_EMAIL = 'jerome.gasnoirdigital@gmail.com';
  function consentText(cfg, version) {
    cfg = cfg || CONFIG;
    version = version || CONFIG.consentVersion;
    return CONSENT[version] +
      'Gas Noir Digital, ' + cfg.mailingAddress + ', ' + (version.indexOf('2026-12') > 0 ? DECEMBER_EMAIL : cfg.email) + '. Privacy policy: ' + cfg.privacyUrl;
  }

  var QUEUE_KEY = 'gnd_signup_queue_v1';
  var MAX_QUEUE = 25;                 // oldest dropped past this
  var MAX_ATTEMPTS = 20;              // background retries before an item is given up
  var MAX_AGE_MS = 30 * 24 * 3600e3;  // 30 days
  var TRY_DELAYS = [0, 1500, 4000];   // 3 tries on submit, then offer email
  var MIN_ELAPSED_MS = 2100;          // server rejects < 2000 ms from form shown to send
  var RETRY_EVERY_MS = 15 * 60e3;
  var OPEN_ANYWAY_MS = 6000;
  var LOCATIONS = ['hero', 'inline', 'footer', 'popup', 'exit', 'nav', 'sticky'];

  function isPlaceholder(v) { return !v || /^TURNSTILE_SITE_KEY_|^CAPTURE_ENDPOINT_|\{\{/.test(String(v)); }
  function isConfigured(cfg) {
    cfg = cfg || CONFIG;
    return !isPlaceholder(cfg.endpoint) && !isPlaceholder(cfg.siteKey) && !isPlaceholder(cfg.mailingAddress);
  }
  function uuid() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && c.randomUUID) return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
  function str(v, max) { return v === undefined || v === null ? '' : String(v).trim().slice(0, max); }
  function emailOk(e) { return /^[!-~]{5,254}$/.test(e) && /^[^@<>",;]+@[^@<>",;]+\.[^@<>",;]+$/.test(e); }

  /* The payload the function accepts (minus token + elapsed_ms, added per send), or { error }. */
  function buildPayload(fields, meta) {
    fields = fields || {}; meta = meta || {};
    var email = str(fields.email, 254).toLowerCase();
    if (!emailOk(email)) return { error: 'email' };
    if (fields.consent !== true) return { error: 'consent' };
    var source = str(meta.source, 60).toLowerCase();
    if (!/^[a-z0-9-]{1,60}$/.test(source)) return { error: 'source' };
    var p = {
      site: str(meta.site, 100),
      client_id: /^[0-9a-f-]{36}$/.test(meta.client_id || '') ? meta.client_id : uuid(),
      email: email,
      consent: true,
      consent_version: str(meta.consentVersion, 40),
      source: source,
      location: LOCATIONS.indexOf(meta.location) >= 0 ? meta.location : 'inline',
      page: str(meta.page || '/', 300),
      started_at: Number(meta.started_at) || 0,    // when the form was shown; elapsed_ms is measured at each send
      website: str(fields.website, 200)            // honeypot: the server rejects anything in it
    };
    var first = str(fields.first_name, 80);
    if (first) p.first_name = first;
    if (/^[a-z0-9-]{1,40}$/.test(meta.src || '')) p.src = meta.src;
    return p;
  }

  /* 'saved' | 'rejected' | 'retry'. Only 400/422 drop a signup (bad field / honeypot).
     404 (not deployed), 401/403 (config, Turnstile), 429 (too fast), 5xx keep it queued. */
  function classify(status) {
    if (status >= 200 && status < 300) return 'saved';
    if (status === 400 || status === 422) return 'rejected';
    return 'retry';
  }

  /* What the page says once the server has the sign-up. `confirm` is the server's answer: a confirm email went out,
     it goes out tomorrow, or there isn't one (undefined). With one on its way, sending again counts as a new sign-up,
     so a lost email can be sent again. */
  function done(confirm, email, form) {
    form = form || {};
    if (!confirm) return { text: form.success || 'You\'re signed up with ' + email + '.', again: false, help: '' };
    return {
      text: (confirm === 'tomorrow' ? 'We\'ve already sent a few today. The next one goes out tomorrow.'
        : 'Almost done. Check your email and press the button in it.') + (form.next ? ' ' + form.next : ''),
      again: true,
      help: confirm === 'sent' ? 'Unsubscribed before and nothing arrived?' : ''        // an "Email us" link follows it
    };
  }

  function create(cfg) {
    cfg = cfg || {};
    var endpoint = cfg.endpoint || '';
    var doFetch = cfg.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    var getToken = cfg.getToken || null;
    var storage = cfg.storage;
    if (storage === undefined) { try { storage = root.localStorage; } catch (e) { storage = null; } }
    var now = cfg.now || function () { return Date.now(); };
    var sleep = cfg.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    var timeoutMs = cfg.timeoutMs || 12000;
    var ready = !!(endpoint && !isPlaceholder(endpoint) && doFetch && getToken);

    function read() {
      try { var q = JSON.parse(storage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; }
    }
    function write(q) {
      try { q.length ? storage.setItem(QUEUE_KEY, JSON.stringify(q)) : storage.removeItem(QUEUE_KEY); return true; } catch (e) { return false; }
    }
    function has(id) { return read().some(function (it) { return it.payload.client_id === id; }); }
    /* true only if the item really is on the device */
    function bank(payload) {
      try {
        var q = read();
        if (!q.some(function (it) { return it.payload.client_id === payload.client_id; })) {
          q.push({ payload: payload, attempts: 0, first_at: now() });
          while (q.length > MAX_QUEUE) q.shift();
          if (!write(q)) return false;
        }
        return has(payload.client_id);
      } catch (e) { return false; }
    }
    function unbank(id) { write(read().filter(function (it) { return it.payload.client_id !== id; })); }
    function bump(id) {
      write(read().map(function (it) { if (it.payload.client_id === id) it.attempts = (it.attempts || 0) + 1; return it; }));
    }

    /* Resolves { state: 'saved' | 'rejected' | 'retry', data: the server's answer when saved } */
    function send(payload, tokenOpts) {
      var timer;
      return Promise.resolve()
        .then(function () { return getToken(tokenOpts || {}); })
        .then(function (token) {
          if (!token) return { state: 'retry' };
          var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          var timeout = new Promise(function (_, reject) {
            timer = setTimeout(function () { if (ctl) ctl.abort(); reject(new Error('timeout')); }, timeoutMs);
          });
          var body = {};
          Object.keys(payload).forEach(function (k) { if (k !== 'started_at') body[k] = payload[k]; });
          body.elapsed_ms = Math.max(0, Math.round(now() - (payload.started_at || 0)));
          body.turnstile_token = token;
          return Promise.race([
            doFetch(endpoint, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              keepalive: true,
              signal: ctl ? ctl.signal : undefined
            }),
            timeout
          ]).then(function (res) {
            clearTimeout(timer);
            var state = classify(res.status);
            if (state !== 'saved' || !res.json) return { state: state };
            return res.json().then(function (d) { return { state: state, data: d }; }, function () { return { state: state }; });
          });
        })
        .catch(function () { clearTimeout(timer); return { state: 'retry' }; });
    }

    /* Resolves { ok:true, pdfUrl?, confirm? } | { ok:false, rejected:true } |
       { ok:false, queued:bool, offerMailto:true } | { ok:false, error } */
    function submit(fields, meta) {
      if (!ready) return Promise.resolve({ ok: false, error: 'not-ready' });
      var payload = buildPayload(fields, meta);
      if (payload.error) return Promise.resolve({ ok: false, error: payload.error });
      var banked = bank(payload);
      var i = 0;
      // A fast human (autofill) waits out the server's 2 s floor instead of being rejected.
      var wait = Math.max(0, MIN_ELAPSED_MS - (now() - payload.started_at));
      function attempt() {
        return sleep(i === 0 ? Math.max(wait, TRY_DELAYS[0]) : TRY_DELAYS[i]).then(function () { return send(payload); }).then(function (r) {
          if (r.state === 'saved') {
            unbank(payload.client_id);
            var out = { ok: true };
            ['pdfUrl', 'confirm'].forEach(function (k) { if (r.data && r.data[k]) out[k] = r.data[k]; });
            return out;
          }
          if (r.state === 'rejected') { unbank(payload.client_id); return { ok: false, rejected: true }; }
          i++;
          if (i < TRY_DELAYS.length) return attempt();
          if (banked) bump(payload.client_id);
          return { ok: false, queued: banked && has(payload.client_id), offerMailto: true };
        });
      }
      return attempt();
    }

    /* Resend what earlier visits couldn't deliver, oldest first. Background mode:
       the token source must give up rather than show a challenge. Returns how many landed. */
    function flush() {
      if (!ready) return Promise.resolve(0);
      var sent = 0;
      return read().reduce(function (chain, it) {
        return chain.then(function () {
          var id = it.payload.client_id;
          if ((it.attempts || 0) >= MAX_ATTEMPTS || now() - (it.first_at || 0) > MAX_AGE_MS) { unbank(id); return; }
          return send(it.payload, { background: true }).then(function (r) {
            if (r.state === 'retry') { bump(id); return; }
            unbank(id);
            if (r.state === 'saved') sent++;
          });
        });
      }, Promise.resolve()).then(function () { return sent; });
    }

    return { ready: ready, submit: submit, flush: flush, has: has, queued: function () { return read().length; } };
  }

  var api = {
    create: create, buildPayload: buildPayload, classify: classify, uuid: uuid,
    isPlaceholder: isPlaceholder, isConfigured: isConfigured, consentText: consentText, CONSENT: CONSENT, done: done,
    CONFIG: CONFIG, QUEUE_KEY: QUEUE_KEY, MAX_QUEUE: MAX_QUEUE, MAX_ATTEMPTS: MAX_ATTEMPTS, MIN_ELAPSED_MS: MIN_ELAPSED_MS,
    loadTurnstile: loadTurnstile,
    tokenGetter: tokenGetter   // the event form (js/events-submit.js), /list/ and /rsvp/ (js/list-page.js) need the same check that they're a person
  };
  root.GNDSignup = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  /* ─── PAGE WIRING (only when fully configured) ──────────────── */
  if (typeof document === 'undefined' || !root.addEventListener) return;
  if (!isConfigured(CONFIG)) return;   // placeholders still in CONFIG: leave the page exactly as it was

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text) n.textContent = text;
    return n;
  }
  var blocked = false;   // their browser or network refused Cloudflare's script
  function loadTurnstile() {
    if (root.turnstile || document.querySelector('script[data-gnd-turnstile]')) return;
    var s = el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', 'data-gnd-turnstile': '' });
    s.async = true; s.defer = true;
    s.onerror = function () { blocked = true; s.remove(); };
    document.head.appendChild(s);
  }
  function waitForTurnstile(ms) {
    return new Promise(function (resolve, reject) {
      var t0 = Date.now();
      blocked = false;
      loadTurnstile();      // tries again if it was refused before
      (function poll() {
        if (root.turnstile && root.turnstile.render) return resolve(root.turnstile);
        if (blocked || Date.now() - t0 > ms) return reject(new Error('turnstile-missing'));
        setTimeout(poll, 200);
      })();
    });
  }
  /* One widget per page; a fresh token for every send. In background mode the
     widget is stopped the moment Cloudflare wants an interaction, so a reader is
     never shown a challenge they didn't ask for. */
  function tokenGetter(slot, onAsk) {
    var widgetId = null, pending = null, chain = Promise.resolve();
    function one(opts) {
      var background = !!(opts && opts.background);
      return waitForTurnstile(15000).then(function (ts) {
        return new Promise(function (resolve, reject) {
          var timer = setTimeout(function () { finish(); reject(new Error('turnstile-timeout')); }, 30000);
          function finish() { clearTimeout(timer); pending = null; onAsk(false); }
          pending = {
            background: background,
            ok: function (t) { finish(); resolve(t); },
            fail: function (why) { finish(); reject(new Error(why || 'turnstile-error')); }
          };
          if (widgetId === null) {
            widgetId = ts.render(slot, {
              sitekey: CONFIG.siteKey,
              execution: 'execute',
              appearance: 'interaction-only',
              callback: function (t) { if (pending) pending.ok(t); },
              'error-callback': function () { if (pending) pending.fail(); },
              'expired-callback': function () {},
              'before-interactive-callback': function () {
                if (pending && pending.background) { ts.reset(widgetId); pending.fail('needs-interaction'); }
                else onAsk(true);
              },
              'after-interactive-callback': function () { onAsk(false); }
            });
          } else {
            ts.reset(widgetId);
          }
          ts.execute(widgetId);
        });
      });
    }
    return function (opts) { var p = chain.then(function () { return one(opts); }, function () { return one(opts); }); chain = p.catch(function () {}); return p; };
  }

  function mailtoFor(email) {
    return 'mailto:' + CONFIG.email + '?subject=' + encodeURIComponent('List signup — gasnoir.digital')
      + '&body=' + encodeURIComponent('Please add me to the Gas Noir Digital email list: ' + (email || ''));
  }
  function say(statusEl, text, mailEmail, linkText) {
    statusEl.textContent = text;
    if (mailEmail !== undefined) {
      statusEl.appendChild(document.createTextNode(' '));
      statusEl.appendChild(el('a', { href: mailtoFor(mailEmail) }, linkText || 'Email us to join →'));
    }
  }
  /* Honeypot, consent box (unticked), Turnstile slot, status line. */
  function addParts(form) {
    if (!form.querySelector('input[name="website"]')) {
      var hp = el('div', { class: 'signup-hp', 'aria-hidden': 'true' });
      var hpLabel = el('label', null, 'Leave this field empty ');
      hpLabel.appendChild(el('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off' }));
      hp.appendChild(hpLabel);
      form.appendChild(hp);
    }
    var consent = el('label', { class: 'signup-consent' });
    consent.appendChild(el('input', { type: 'checkbox', name: 'consent', value: 'yes' }));
    var span = el('span', null, ' ' + consentText(CONFIG, form.getAttribute('data-signup-consent')).replace(/ Privacy policy: \S+$/, ' '));
    span.appendChild(el('a', { href: '/privacy-policy' }, 'Privacy policy'));
    consent.appendChild(span);
    var slot = el('div', { class: 'signup-turnstile' });
    var status = el('p', { class: 'signup-status', role: 'status', 'aria-live': 'polite' });
    var before = form.matches('[data-signup-unlock], [data-signup-box-first]') ? form.querySelector('[type="submit"]') : null;   // null = at the end
    form.insertBefore(consent, before);
    form.insertBefore(slot, before);
    form.appendChild(status);
    return { slot: slot, status: status };
  }

  /* Our service didn't answer: leave one row where Jerome's alert looks. The id is the sign-up's own,
     so when the full sign-up lands later he isn't told twice. */
  function tellJerome(id, form, first, email) {
    var c = root.GNDCapture;
    if (!c) return;
    var guide = form.hasAttribute('data-signup-unlock');
    c.create(CONFIG.leads).submit(guide ? 'optin' : 'newsletter', {
      name: first, email: email, referrer: c.sourceOf(root.location.search, document.referrer),
      message: (guide ? 'Signed up for the free guide' : 'Joined the email list') + ', but our service was slow or blocked, so it may not have gone through. ' +
        'Check they\'re on the list, and write to them by hand if not.' + (form.getAttribute('data-signup-source') === 'home-lets-build' ? ' They expect a reply.' : '')
    }, id);
  }

  function wire() {
    var forms = Array.prototype.slice.call(document.querySelectorAll('form[data-signup-source]'));
    if (!forms.length || typeof fetch === 'undefined') return;
    var parts = forms.map(addParts);
    loadTurnstile();
    var asking = false;   // Cloudflare is showing its "are you a person" box: don't cover it
    var client = create({ endpoint: CONFIG.endpoint, getToken: tokenGetter(parts[0].slot, function (on) {
      asking = on;
      if (on) say(parts[0].status, 'One quick check that you\'re a person, just above.');
    }) });
    if (!client.ready) return;

    var src = (/[?&]src=([a-z0-9-]{1,40})(?=&|$)/i.exec(root.location.search) || [])[1];
    forms.forEach(function (form, n) {
      var last = {};
      var unlock = form.hasAttribute('data-signup-unlock');
      var shownAt = Date.now();
      var statusEl = parts[n].status;
      var btn = form.querySelector('[type="submit"]');
      form.noValidate = true;
      form.setAttribute('data-signup-active', '');
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        var emailEl = form.querySelector('input[name="email"]');
        var consentEl = form.querySelector('input[name="consent"]');
        var firstEl = form.querySelector('input[name="first_name"]');
        var hpEl = form.querySelector('input[name="website"]');
        var email = emailEl ? emailEl.value.trim() : '';
        var fault = !emailOk(email.toLowerCase()) ? emailEl : firstEl && firstEl.required && !firstEl.value.trim() ? firstEl : null;
        [emailEl, firstEl].forEach(function (f) {
          if (!f) return;
          f.style.borderColor = f === fault ? '#e5484d' : '';
          f.setAttribute('aria-invalid', String(f === fault));
        });
        if (fault) { say(statusEl, fault === emailEl ? 'Check your email address.' : 'Add your first name.'); fault.focus(); return; }
        if (!consentEl.checked) { say(statusEl, 'Tick the box to join the list.'); consentEl.focus(); return; }

        var first = firstEl ? firstEl.value.trim() : '';
        if (last.email !== email) last = { email: email, id: uuid() };   // pressing again is the same sign-up
        var id = last.id;
        var open = function (r) {
          form.dispatchEvent(new CustomEvent('gnd:signup', { bubbles: true, detail: { firstName: first, email: email, saved: r.ok, pdfUrl: r.pdfUrl || null } }));
        };
        var told = false;
        var tell = function () { if (!told) { told = true; tellJerome(id, form, first, email); } };
        if (unlock) setTimeout(function () {
          if (client.has(id) && !asking) { tell(); open({ ok: false }); }   // tell him now: they may close the page
        }, OPEN_ANYWAY_MS);

        var label = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = 'Sending…'; }
        say(statusEl, 'Sending…');
        client.submit(
          { email: email, first_name: first, consent: true, website: hpEl ? hpEl.value : '' },
          {
            site: CONFIG.site, client_id: id, src: src && src.toLowerCase(),
            consentVersion: form.getAttribute('data-signup-consent') || CONFIG.consentVersion,
            source: form.getAttribute('data-signup-source'),
            location: form.getAttribute('data-signup-location') || 'inline',
            page: root.location ? root.location.pathname : '/',
            started_at: shownAt
          }
        ).then(function (r) {
          if (btn) { btn.disabled = false; btn.textContent = label; }
          if (r.offerMailto) tell();
          if (unlock && (r.ok || r.queued)) { say(statusEl, ''); open(r); return; }
          if (r.ok) {
            var d = done(r.confirm, email, { success: form.getAttribute('data-signup-success'), next: form.getAttribute('data-signup-next') });
            if (d.again) last = {}; else form.reset();             // to send again, the form keeps what they typed
            if (d.help) say(statusEl, d.text + ' ' + d.help, email, 'Email us'); else say(statusEl, d.text);
          } else if (r.rejected) {
            say(statusEl, 'That didn\'t go through. Check your email address, or', email);
          } else if (r.queued) {
            say(statusEl, 'We couldn\'t reach our server. Your signup is saved on this device and will send automatically. Or', email);
          } else {
            say(statusEl, 'That didn\'t go through, and this browser couldn\'t save it for later.', email);
          }
        });
      });
    });

    var kick = function () {
      if (document.visibilityState === 'hidden') return;   // retry only while the visitor is here
      if (client.queued()) client.flush();
    };
    kick();
    setInterval(kick, RETRY_EVERY_MS);
    root.addEventListener('online', kick);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire);
  else wire();
})(typeof window !== 'undefined' ? window : globalThis);
