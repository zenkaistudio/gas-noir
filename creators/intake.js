/* ============================================
   GAS NOIR CREATIVE NETWORK: intake capture
   Needs clean.js (the one contact-detail cleaner) and nothing else, so the form can ship on its own.
   - Banks every submission on the device BEFORE it is saved anywhere.
   - Retries anything undelivered on the next visit.
   - Never reports success unless the row was really stored.
   - Takes a "sink": an object whose save(row) resolves 'saved', 'retry' or
     'rejected'. A sink always wins over a url, so a sandbox can't reach a server.
   - Sink rows queue under their own key, so test rows can never be flushed
     by a live form on the same origin.
   - sink.ownsQueue:true means the host keeps unsaved rows itself: nothing is queued
     here, and its save() may also answer 'held' (kept by the host, not saved yet).
   - clear(client_id) takes one held row off this device. Delete must call it.
   - An optional photo (meta.photo: a JPEG Blob made by form.js) goes up first, to the private bucket
     collective-photos at signup/<client_id>.jpg, with x-upsert: false. The answers carry payload.photo only if
     that upload really landed (a 409 on that path counts: an earlier try of this same row already put it there).
     A failed or slow upload (8 s) never stops the answers. The row is banked before the upload. A slow upload is not
     cut off: if it lands later while the row is still held on this device, the held row gets payload.photo too.
     Whatever happens, the bucket name is always signup/<the row's client_id>.jpg, so a removal finds it by row.
     A sink stores the photo only if it has savePhoto(path, blob) answering 'saved'.
   Tests: intake.test.cjs
============================================ */
(function (root) {
  'use strict';
  var Cleaner = root.GNClean || (typeof module !== 'undefined' && module.exports ? require('./clean.js') : null);
  if (!Cleaner) throw new Error('intake.js: load clean.js first');

  var LIVE_QUEUE = 'gn_creator_intake_queue_v1';
  var SINK_QUEUE = 'gn_sandbox_intake_queue_v1';
  var MODES = ['apply', 'met', 'refer'];
  var MAX_PAYLOAD = 18000;
  var WORKLOADS = ['open', 'some', 'full'];
  var LINK_FIELDS = ['links', 'reel', 'sample_link', 'music_link', 'result_link'];
  var PHOTO_BUCKET = 'collective-photos';
  var PHOTO_MAX_BYTES = 2 * 1024 * 1024;                                  // the bucket's own limit (migration 007)
  var ID_OK = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  var sending = {};   // client_ids being saved right now, shared by every copy of the form on the page

  function uuid() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && c.randomUUID) return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function clean(v) {
    if (Array.isArray(v)) return v.map(clean).filter(function (x) { return x !== ''; }).slice(0, 40);
    if (typeof v === 'boolean' || typeof v === 'number') return v;
    if (v === null || v === undefined) return '';
    return String(v).trim().slice(0, 2000);
  }

  /* 2 to 32 characters, the same rule the database has. */
  function slug(v, max) {
    var s = String(v || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, max);
    return s.length >= 2 ? s : null;
  }

  function isRow(r) { return !!r && typeof r.client_id === 'string'; }
  function queue(getStorage, key) {
    function read() { try { var q = JSON.parse(getStorage().getItem(key) || '[]'); return Array.isArray(q) ? q.filter(isRow) : []; } catch (e) { return []; } }
    function write(q) { try { q.length ? getStorage().setItem(key, JSON.stringify(q)) : getStorage().removeItem(key); } catch (e) {} }
    function has(id) { return read().some(function (r) { return r.client_id === id; }); }
    function drop(id) { write(read().filter(function (r) { return r.client_id !== id; })); }
    return {
      read: read, write: write, has: has, drop: drop,
      add: function (row) { if (!has(row.client_id)) write(read().concat([row])); },
      clear: function (id) { var was = typeof id === 'string' && has(id); if (was) drop(id); return was; }
    };
  }
  function pickStorage(given) { if (given) return given; try { return root.localStorage; } catch (e) { return null; } }

  /* Email and phone out, whether they were given kept. */
  function withoutContact(row) {
    var p = row.payload && typeof row.payload === 'object' ? row.payload : {}, out = {};
    Object.keys(p).forEach(function (k) { if (k === 'email' || k === 'phone') out[k + '_given'] = true; else out[k] = p[k]; });
    return Object.assign({}, row, { payload: out });
  }

  function create(cfg) {
    cfg = cfg || {};
    var sink = cfg.sink && typeof cfg.sink.save === 'function' ? cfg.sink : null;
    var queueKey = cfg.queueKey || (sink ? SINK_QUEUE : LIVE_QUEUE);
    var url = (cfg.url || '').replace(/\/+$/, '');
    var key = cfg.key || '';
    var table = cfg.table || 'intake_submissions';
    var timeoutMs = cfg.timeoutMs > 0 ? cfg.timeoutMs : 15000;   // bad signal at an event: give up, keep it here, try again
    var photoTimeoutMs = cfg.photoTimeoutMs > 0 ? cfg.photoTimeoutMs : 8000;   // a photo never holds the answers up for long
    var later = cfg.setTimeout || root.setTimeout || (typeof setTimeout !== 'undefined' ? setTimeout : null);
    var stop = cfg.clearTimeout || root.clearTimeout || (typeof clearTimeout !== 'undefined' ? clearTimeout : null);
    var doFetch = cfg.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    var storage = pickStorage(cfg.storage);
    var owns = !!(sink && sink.ownsQueue === true);
    var ready = !!(sink || (url && key && doFetch));
    var held = queue(function () { return storage; }, queueKey);
    var read = held.read, banked = held.has, unbank = held.drop;
    function bank(row) { if (!owns) held.add(row); }
    function rebank(row) { if (!owns && banked(row.client_id)) held.write(read().map(function (r) { return r.client_id === row.client_id ? row : r; })); }
    /* The host took over: what an older copy left here loses its contact details now, whatever happens next. */
    if (owns && read().length) held.write(read().map(withoutContact));

    function send(row) {
      sending[row.client_id] = true;
      return deliver(row).then(function (result) { delete sending[row.client_id]; return result; });
    }

    /* 'saved' | 'retry' | 'rejected', or 'held' from a host that keeps its own queue. Anything else a sink says is a retry. */
    function deliver(row) {
      if (sink) {
        return Promise.resolve()
          .then(function () { return sink.save(row); })
          .then(function (r) { return r === 'saved' || r === 'rejected' || (owns && r === 'held') ? r : 'retry'; })
          .catch(function () { return 'retry'; });
      }
      var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = null;
      var gaveUp = new Promise(function (done) { if (later) timer = later(function () { if (ctl) ctl.abort(); done('retry'); }, timeoutMs); });
      var post = Promise.resolve()
        .then(function () {
          var o = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', apikey: key, Authorization: 'Bearer ' + key, Prefer: 'return=minimal' },
            body: JSON.stringify(row)
          };
          if (ctl) o.signal = ctl.signal;
          o.keepalive = true;   // a send already on its way finishes even if the tab is closed
          return doFetch(url + '/rest/v1/' + table, o);
        })
        .then(function (res) {
          if (res.ok || res.status === 409) return 'saved';          // 409: an earlier attempt already landed
          // 401/403: our key or policy is wrong, not the answers. Keep the row and try again later.
          if (res.status >= 400 && res.status < 500 && [401, 403, 408, 429].indexOf(res.status) < 0) return 'rejected';
          return 'retry';
        })
        .catch(function () { return 'retry'; });
      return Promise.race([post, gaveUp]).then(function (r) { if (timer !== null && stop) stop(timer); return r; });
    }

    /* The photo, to signup/<client_id>.jpg. Resolves true only when it really landed; never rejects. */
    function photoPath(row) { return 'signup/' + row.client_id + '.jpg'; }
    function isJpeg(photo) { return !!photo && photo.type === 'image/jpeg' && photo.size > 0 && photo.size <= PHOTO_MAX_BYTES; }
    /* Storage says "already there" as HTTP 409, or (older servers) HTTP 400 with statusCode "409" / "Duplicate" in the body. */
    function alreadyThere(res) {
      if (!res) return Promise.resolve(false);
      if (res.status === 409) return Promise.resolve(true);
      if (res.status !== 400 || typeof res.json !== 'function') return Promise.resolve(false);
      return Promise.resolve().then(function () { return res.json(); }).then(function (b) {
        return !!b && (String(b.statusCode) === '409' || /duplicate|already exists/i.test(String(b.error || '') + ' ' + String(b.message || '')));
      }).catch(function () { return false; });
    }
    /* onLate(true) runs if the upload lands after the 8 s wait was given up. */
    function putPhoto(row, photo, onLate) {
      if (!isJpeg(photo) || !ID_OK.test(row.client_id)) return Promise.resolve(false);
      var path = photoPath(row), timer = null, waited = false;
      var gaveUp = new Promise(function (done) { if (later) timer = later(function () { waited = true; done(false); }, photoTimeoutMs); });
      var put = Promise.resolve().then(function () {
        if (sink) return typeof sink.savePhoto === 'function' ? Promise.resolve(sink.savePhoto(path, photo)).then(function (r) { return r === 'saved'; }) : false;
        var o = {
          method: 'POST',
          headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'image/jpeg', 'x-upsert': 'false' },
          body: photo
        };
        return doFetch(url + '/storage/v1/object/' + PHOTO_BUCKET + '/' + path, o).then(function (res) { return res && res.ok ? true : alreadyThere(res); });
      }).catch(function () { return false; });
      put.then(function (ok) { if (ok === true && waited && onLate) onLate(); });
      return Promise.race([put, gaveUp]).then(function (ok) { if (timer !== null && stop) stop(timer); return ok === true; });
    }

    /* Build the row the database accepts. Returns null when the input can never be valid. */
    function buildRow(mode, fields, meta) {
      if (MODES.indexOf(mode) < 0) return null;
      fields = fields || {};
      meta = meta || {};
      var payload = {};
      Object.keys(fields).forEach(function (k) {
        if (k === 'website') return;                                    // honeypot never stored
        if (k === 'photo') return;                                      // set by submit, only after the upload landed
        var v = clean(fields[k]);
        if (v === '' || (Array.isArray(v) && !v.length)) return;
        payload[k] = v;
      });
      payload.page = meta.page || null;
      payload.ua_lang = meta.lang || null;
      if (JSON.stringify(payload).length > MAX_PAYLOAD) return null;
      return {
        client_id: uuid(),
        mode: mode,
        ref_code: slug(meta.ref, 32),
        src: meta.src ? String(meta.src).slice(0, 40) : null,
        event: meta.event ? String(meta.event).slice(0, 80) : null,
        payload: payload
      };
    }

    function submit(mode, fields, meta) {
      fields = fields || {};
      // Honeypot or a bot-speed fill: pretend success, store nothing.
      if (fields.website) return Promise.resolve({ ok: true, dropped: true });
      if (meta && typeof meta.elapsedMs === 'number' && meta.elapsedMs < 2500) return Promise.resolve({ ok: true, dropped: true });
      if (!ready) return Promise.resolve({ ok: false, queued: false, reason: 'not_configured' });
      var row = buildRow(mode, fields, meta);
      if (!row) return Promise.resolve({ ok: false, queued: false, reason: 'invalid' });
      if (meta && typeof meta.onRow === 'function') meta.onRow(row);
      bank(row);
      var photo = meta && meta.photo;
      if (!photo) return send(row).then(settled);
      sending[row.client_id] = true;                                       // a retry tick must not send it without the photo
      return putPhoto(row, photo, function () {
        // Landed after we stopped waiting: a copy still held here goes with the photo next time.
        if (banked(row.client_id)) { row.payload.photo = photoPath(row); rebank(row); }
      }).then(function (ok) {
        if (ok) { row.payload.photo = photoPath(row); rebank(row); }
        return deliver(row);
      }).then(function (result) { delete sending[row.client_id]; return settled(result); });
      function settled(result) {
        if (result === 'saved') { unbank(row.client_id); return { ok: true }; }
        if (result === 'rejected') { unbank(row.client_id); return { ok: false, queued: false, reason: 'rejected' }; }
        // Only say "held on this device" when it really is.
        if (result === 'held') return { ok: false, queued: true };
        return banked(row.client_id) ? { ok: false, queued: true } : { ok: false, queued: false, reason: 'not_stored' };
      }
    }

    function flush() {
      if (!ready) return Promise.resolve(0);
      var sent = 0;
      return read().reduce(function (chain, row) {
        return chain.then(function () {
          if (sending[row.client_id] || !banked(row.client_id)) return;   // another copy has it, or already delivered it
          return send(row).then(function (result) {
            if (result !== 'retry') unbank(row.client_id);
            if (result === 'saved') sent++;
            if (result !== 'retry' && typeof cfg.onSettled === 'function') { try { cfg.onSettled(row, result); } catch (e) { /* the page's problem */ } }
          });
        });
      }, Promise.resolve()).then(function () { return sent; });
    }

    return { ready: ready, submit: submit, flush: flush, buildRow: buildRow, queued: function () { return read().length; }, clear: held.clear };
  }

  /* Takes one held row off this device, with or without a form on the page. True when there was one. */
  function clear(clientId, opts) {
    var storage = pickStorage(opts && opts.storage);
    return [SINK_QUEUE, LIVE_QUEUE].map(function (key) { return queue(function () { return storage; }, key).clear(clientId); }).some(Boolean);
  }

  /* ---------- what counts as a good answer. Pure. ---------- */

  /* Characters nobody can see: zero-width, direction marks, fillers. Same list as form-config.js. */
  var UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufeff\uffa0]/g;
  function seen(v) { return String(v === null || v === undefined ? '' : v).replace(UNSEEN, '').trim(); }

  function emailOk(v) {
    var parts = seen(v).split('@');
    if (parts.length !== 2 || /[\s,;:<>()"\\]/.test(parts.join(''))) return false;
    var labels = parts[1].split('.');
    return parts[0].split('.').every(Boolean) && labels.length > 1 && labels.every(function (l) { return !!l && !/^-|-$/.test(l); }) && /^[^\d]{2,}$/.test(labels[labels.length - 1]);
  }

  /* A name needs at least one letter or number that shows. Marks, joiners and tags on their own are no name. */
  function nameOk(v) { return /[\p{L}\p{N}]/u.test(seen(v)); }

  /* '' when it can be a handle, else 'is_email' | 'is_phone' | 'bad_link' | 'no_handle'. Links that name a person are read in form-config.js first.
     The email and phone test is the one the store uses, so nothing is accepted here and wiped there. */
  var NO_ANSWER = /^(?:n\s*[\/.]?\s*a|no|nope|none(?: yet)?|not yet|no handle|nil|null|nothing|tbd|(?:i )?(?:don['’]?t|do not) (?:have|use) (?:one|any|it|them|that|social media|socials))[.!]?$/i;
  var SITE_ONLY = /^(?:www\.)?(?:(?:instagram|instagr|tiktok|youtube|threads|twitter|x|facebook|snapchat|soundcloud|spotify|twitch|linkedin|imdb|linktr)\.(?:com|net|tv|am|ee|ca)|instagram|tiktok|youtube|facebook|snapchat)$/i;
  function handleProblem(v) {
    var s = seen(v).replace(/^[@\s]+/, '');
    if (!s) return seen(v) ? 'no_handle' : '';
    if (NO_ANSWER.test(s) || SITE_ONLY.test(s)) return 'no_handle';
    if (/:\/\/|\/|^www\./i.test(s)) return 'bad_link';
    var found = Cleaner.strip(s);
    if (found.emails || /\S@\S|\S\s+(at|\(at\))\s+\S+\s*(\.|\sdot\s)\s*\S/i.test(s)) return 'is_email';
    if (found.phones) return 'is_phone';
    if (!/[\p{L}\p{N}]/u.test(s)) return 'no_handle';
    if (!/\p{L}|_/u.test(s) && s.replace(/\D/g, '').length >= 10) return 'is_phone';
    return '';
  }

  /* Emails and phone numbers inside ordinary words. */
  function hasContact(text) { return Cleaner.has(text); }
  function hideContact(text) { return Cleaner.strip(text).text.replace(/\[(?:email|phone) removed\]/g, '•••'); }

  /* What needs fixing, in order: [id, code]. One code per id. */
  function check(mode, f) {
    var out = [];
    function add(id, code) { if (!out.some(function (x) { return x[0] === id; })) out.push([id, code]); }
    function blank(v) { return Array.isArray(v) ? !v.length : typeof v === 'boolean' ? !v : !seen(v); }
    function need() { [].forEach.call(arguments, function (id) { if (blank(f[id]) || (id === 'name' && !nameOk(f[id]))) add(id, 'empty'); }); }
    function workload() { if (blank(f.workload) || WORKLOADS.indexOf(f.workload) < 0) add('workload', 'empty'); }
    if (MODES.indexOf(mode) < 0) return [['mode', 'mode']];
    f = f || {};
    if (f.email && !blank(f.email) && !emailOk(f.email)) add('email', 'bad_email');
    if (f.handle && handleProblem(f.handle)) add('handle', handleProblem(f.handle));
    LINK_FIELDS.forEach(function (k) { if (f[k] && /(^|\s)(javascript:|vbscript:|data:\w+\/)/i.test(String(f[k]))) add(k, 'script'); });
    if (f.worked_with && hasContact(f.worked_with)) add('worked_with', 'named_contact');
    if (mode === 'apply') {
      need('name', 'email', 'city', 'handle', 'types', 'best_at');
      workload();
      need('adult', 'consent');
    } else if (mode === 'met') {
      need('name');
      if (blank(f.email) && blank(f.handle)) add('handle', 'empty');
      else if (blank(f.email) && /\s/.test(seen(f.handle))) add('handle', 'handle_words');   // the only way to reach them has to be one
      need('types');
      workload();
      need('adult', 'consent');
    } else {
      need('referrer', 'name', 'handle', 'types', 'how_know', 'adult');
      if (!f.ok_to_share) {
        if (f.email || f.phone) add('ok_to_share', 'empty');
        Object.keys(f).forEach(function (k) {
          if (['email', 'phone', 'website', 'handle'].indexOf(k) < 0 && typeof f[k] === 'string' && hasContact(f[k])) add(k, 'shared_contact');
        });
      }
    }
    return out;
  }

  /* The same thing as a list of field ids. */
  function validate(mode, f) { return check(mode, f).map(function (x) { return x[0]; }); }

  var api = { create: create, clear: clear, check: check, validate: validate, emailOk: emailOk, nameOk: nameOk, handleProblem: handleProblem, hasContact: hasContact, hideContact: hideContact };
  root.GNCreatorIntake = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
