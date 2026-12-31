/* ============================================
   GAS NOIR — List + RSVP sign-up sender
   Writes one row to Supabase table net_signups (insert-only for the public key).
   The database turns each row into a contact; this file never claims success
   unless the row really landed. Same banking pattern as js/capture.js:
   saved on the device before the network call, resent on the next visit,
   and the same client_id on every retry (the database dedupes on it).
   Tests: node --test tests/
============================================ */
(function (root) {
  'use strict';

  var QUEUE_KEY = 'gn_list_signup_queue_v1';
  var GROUPS = ['family', 'friends', 'network', 'clients', 'creatives', 'food', 'music', 'apparel'];

  function uuid() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && c.randomUUID) return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }
  function str(v, max) { return v === undefined || v === null ? '' : String(v).trim().slice(0, max); }
  function slug(v) { var s = str(v, 40).toLowerCase(); return /^[a-z0-9_-]{1,40}$/.test(s) ? s : undefined; }
  function digits(v) { return str(v, 40).replace(/[^0-9]/g, ''); }
  // Same rules as the database's net_phone(): if this says yes, the database stores the number.
  var NANP = /^[2-9](?!11)[0-9]{2}[2-9][0-9]{6}$/;
  function phoneLooksReal(v) {
    var s = str(v, 40).replace(/\s*(;.*|(ext\.?|extension|x|#|,|p|w)\s*\d.*)$/i, '').replace(/\(0\)/g, '').trim();
    var d = s.replace(/[^0-9]/g, '');
    if (s.charAt(0) === '+') {
      if (d.length < 8 || d.length > 15 || d.charAt(0) === '0') return false;
      return d.charAt(0) !== '1' || (d.length === 11 && NANP.test(d.slice(1)) && d.charAt(2) !== '9');
    }
    if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
    return d.length === 10 && NANP.test(d) && d.charAt(1) !== '9';
  }
  // Same rule as isEmail in supabase/functions/_shared/guide.ts: an address it refuses would never get the confirm email.
  function emailLooksReal(v) { var e = str(v, 254); return /^[!-~]{5,254}$/.test(e) && /^[^@<>",;]+@[^@<>",;]+\.[^@<>",;]+$/.test(e); }

  /* The row the database accepts, or { error } naming the first problem. */
  function buildRow(kind, f, meta) {
    f = f || {}; meta = meta || {};
    if (kind !== 'list' && kind !== 'rsvp') return { error: 'kind' };
    var name = str(f.full_name, 120);
    if (!name) return { error: 'name' };
    var wantSms = f.consent_sms === true, wantEmail = f.consent_email === true;
    if (!wantSms && !wantEmail) return { error: 'consent' };
    var phone = str(f.phone, 40), email = str(f.email, 254).toLowerCase();
    var joinSms = kind === 'rsvp' && f.join_sms === true, joinEmail = kind === 'rsvp' && f.join_email === true;   // future events: one box per channel
    if ((wantSms || joinSms) && !phoneLooksReal(phone)) return { error: 'phone' };
    if ((wantEmail || joinEmail) && !emailLooksReal(email)) return { error: 'email' };
    var row = { kind: kind, full_name: name, consent_sms: wantSms, consent_email: wantEmail };
    if (wantSms || joinSms) row.phone = phone;                               // no consent for an address = we don't take it
    if (wantEmail || joinEmail) row.email = email;
    var seen = {};
    row.groups = (Array.isArray(f.groups) ? f.groups : []).map(function (g) { return str(g, 20).toLowerCase(); })
      .filter(function (g) { if (GROUPS.indexOf(g) < 0 || seen[g]) return false; seen[g] = true; return true; });
    if (kind === 'rsvp') {
      var code = str(f.event_code, 40);
      if (!/^[a-z0-9-]{3,28}$/.test(code)) return { error: 'event' };
      row.event_code = code;
      row.join_sms = joinSms; row.join_email = joinEmail;
      row.days = (Array.isArray(f.days) ? f.days : []).map(function (d) { return str(d, 20).toLowerCase(); })
        .filter(function (d) { return /^[a-z0-9 -]{1,20}$/.test(d); }).slice(0, 7);
    } else row.days = [];
    var src = slug(meta.src), ref = slug(meta.ref);
    if (src) row.src = src;
    if (ref) row.ref = ref;
    return row;
  }

  function create(cfg) {
    cfg = cfg || {};
    var url = (cfg.url || '').replace(/\/+$/, '');
    var key = cfg.key || '';
    var doFetch = cfg.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    var storage = cfg.storage || null;
    if (!storage) { try { storage = root.localStorage; } catch (e) { storage = null; } }
    var ua = cfg.ua !== undefined ? cfg.ua : (root.navigator && root.navigator.userAgent) || '';
    var timeoutMs = cfg.timeoutMs || 12000;
    var ready = !!(url && key && doFetch), landed = {};               // landed: sign-ups that a resend got through

    function read() { try { var q = JSON.parse(storage.getItem(QUEUE_KEY) || '[]'); return Array.isArray(q) ? q : []; } catch (e) { return []; } }
    function write(q) { try { q.length ? storage.setItem(QUEUE_KEY, JSON.stringify(q)) : storage.removeItem(QUEUE_KEY); } catch (e) {} }
    function bank(row) {                                          // true only if it really is on the device
      try {
        var q = read();
        if (!q.some(function (r) { return r.client_id === row.client_id; })) { q.push(row); storage.setItem(QUEUE_KEY, JSON.stringify(q)); }
        return read().some(function (r) { return r.client_id === row.client_id; });
      } catch (e) { return false; }
    }
    function unbank(id) { write(read().filter(function (r) { return r.client_id !== id; })); }

    /* 'saved' | 'retry' | 'rejected' */
    function body(res) { return res && typeof res.text === 'function' ? res.text().catch(function () { return ''; }) : Promise.resolve(''); }
    function send(row) {
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null, timer;
      var timeout = new Promise(function (_, reject) {
        timer = setTimeout(function () { if (ctl) ctl.abort(); reject(new Error('timeout')); }, timeoutMs);
      });
      return Promise.race([
        Promise.resolve().then(function () {
          return doFetch(url + '/rest/v1/net_signups', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
            body: JSON.stringify(row),
            keepalive: true,                                          // a send on its way finishes even if the tab closes
            signal: ctl ? ctl.signal : undefined
          });
        }),
        timeout
      ])
        .then(function (res) {
          clearTimeout(timer);
          if (res.ok) return 'saved';
          if (res.status === 409) {                                   // saved only if it's this client_id that already landed
            return body(res).then(function (t) { return /net_signups_client_id_key/.test(t) ? 'saved' : 'retry'; });
          }
          if (res.status === 401 || res.status === 403) {             // 42501 = the database refuses this row for good
            return body(res).then(function (t) { return /"42501"/.test(t) ? 'rejected' : 'retry'; });
          }
          if (res.status >= 400 && res.status < 500 && [408, 429].indexOf(res.status) < 0) return 'rejected';
          return 'retry';
        })
        .catch(function () { clearTimeout(timer); return 'retry'; });
    }

    /* opts.client_id: the form's id for this fill, so tapping again never makes a second sign-up. */
    function submit(kind, fields, meta, opts) {
      fields = fields || {}; opts = opts || {};
      if (fields.website) return Promise.resolve({ ok: true });       // honeypot: real people never fill it
      if (!ready) return Promise.resolve({ ok: false, queued: false, error: 'offline-config' });
      var row = buildRow(kind, fields, meta);
      if (row.error) return Promise.resolve({ ok: false, queued: false, error: row.error });
      row.client_id = /^[0-9a-f-]{36}$/.test(opts.client_id || '') ? opts.client_id : uuid();
      if (ua) row.ua = String(ua).slice(0, 200);
      var banked = bank(row);
      return send(row).then(function (result) {
        if (result === 'saved' || landed[row.client_id]) { unbank(row.client_id); return { ok: true }; }   // this try gave up, but a resend was faster
        if (result === 'rejected') { unbank(row.client_id); return { ok: false, queued: false }; }
        return banked ? { ok: false, queued: true } : { ok: false, queued: false, error: 'offline' };
      });
    }

    /* Resend anything a previous visit couldn't deliver. Returns how many got through. */
    function flush() {
      if (!ready) return Promise.resolve(0);
      var sent = 0;
      return read().reduce(function (chain, row) {
        return chain.then(function () {
          return send(row).then(function (result) { if (result !== 'retry') unbank(row.client_id); if (result === 'saved') { sent++; landed[row.client_id] = true; } });
        });
      }, Promise.resolve()).then(function () { return sent; });
    }

    return {
      ready: ready, submit: submit, flush: flush, queued: function () { return read().length; },
      has: function (id) { return read().some(function (r) { return r.client_id === id; }); }      // is that sign-up still on this device?
    };
  }

  var api = { create: create, buildRow: buildRow, uuid: uuid, GROUPS: GROUPS };
  root.GNList = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
