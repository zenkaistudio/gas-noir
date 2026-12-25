/* ============================================
   GAS NOIR — Lead capture
   Sends booking / contact requests to our own Supabase table.
   A request is banked on the device BEFORE the network call and
   retried on the next page load, so an outage never loses a lead.
   Tests: node --test tests/
============================================ */
(function (root) {
  'use strict';

  var QUEUE_KEY = 'gnd_capture_queue_v1';
  var FIELDS = ['name', 'email', 'business', 'service', 'budget', 'times', 'message', 'referrer'];

  function uuid() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && c.randomUUID) return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function create(cfg) {
    cfg = cfg || {};
    var url = (cfg.url || '').replace(/\/+$/, '');
    var key = cfg.key || '';
    var table = cfg.table || 'gnd_site_requests';
    var doFetch = cfg.fetch || (typeof fetch !== 'undefined' ? fetch.bind(root) : null);
    var storage = cfg.storage || null;
    if (!storage) { try { storage = root.localStorage; } catch (e) { storage = null; } }
    var ready = !!(url && key && doFetch);

    function read() {
      try { return JSON.parse(storage.getItem(QUEUE_KEY) || '[]') || []; } catch (e) { return []; }
    }
    function write(q) {
      try { q.length ? storage.setItem(QUEUE_KEY, JSON.stringify(q)) : storage.removeItem(QUEUE_KEY); } catch (e) {}
    }
    function bank(row) {
      var q = read();
      if (!q.some(function (r) { return r.id === row.id; })) { q.push(row); write(q); }
    }
    function unbank(id) {
      write(read().filter(function (r) { return r.id !== id; }));
    }

    /* 'saved' | 'retry' | 'rejected' */
    function send(row) {
      return Promise.resolve()
        .then(function () {
          return doFetch(url + '/rest/v1/' + table, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              apikey: key,
              Authorization: 'Bearer ' + key,
              Prefer: 'return=minimal'
            },
            body: JSON.stringify(row)
          });
        })
        .then(function (res) {
          // 409 = this id is already stored: an earlier attempt got through.
          if (res.ok || res.status === 409) return 'saved';
          // Other 4xx = the server will never accept this row. Do not retry it forever.
          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return 'rejected';
          return 'retry';
        })
        .catch(function () { return 'retry'; });
    }

    /* Pass the same id to repeat a try: the server and the queue both spot the duplicate. */
    function submit(kind, fields, id) {
      fields = fields || {};
      // Honeypot: a real visitor never fills the hidden "website" field.
      if (fields.website) return Promise.resolve({ ok: true });
      if (!ready) return Promise.resolve({ ok: false, queued: false });

      var row = { id: id || uuid(), kind: kind };
      row.page = cfg.page || (root.location ? root.location.pathname : null);
      FIELDS.forEach(function (f) {
        var v = fields[f];
        if (v !== undefined && v !== null && String(v).trim() !== '') row[f] = String(v).trim();
      });

      bank(row);
      return send(row).then(function (result) {
        if (result === 'saved') { unbank(row.id); return { ok: true }; }
        if (result === 'rejected') { unbank(row.id); return { ok: false, queued: false }; }
        return { ok: false, queued: true };
      });
    }

    /* Resend anything a previous visit could not deliver. Returns how many got through. */
    function flush() {
      if (!ready) return Promise.resolve(0);
      var sent = 0;
      return read().reduce(function (chain, row) {
        return chain.then(function () {
          return send(row).then(function (result) {
            if (result !== 'retry') unbank(row.id);
            if (result === 'saved') sent++;
          });
        });
      }, Promise.resolve()).then(function () { return sent; });
    }

    return { ready: ready, submit: submit, flush: flush, queued: function () { return read().length; } };
  }

  /* Where the visitor came from: ?src=ig-bio plus the referring page, inside the column's 600 limit. */
  function sourceOf(search, referrer) {
    var m = /[?&]src=([a-z0-9-]{1,40})(?=&|$)/i.exec(search || '');
    return [m ? 'src=' + m[1].toLowerCase() : '', referrer || ''].filter(Boolean).join(' | ').slice(0, 600);
  }

  /* One email form: guide waitlist, home page, blog.
     Says "you're on the list" only when the row is saved. Otherwise it offers email. */
  function wireForm(form, client, opts) {
    var doc = form.ownerDocument;
    var view = doc.defaultView || root;
    var status = doc.createElement('p');
    status.className = 'form-status';
    status.setAttribute('role', 'status');
    form.appendChild(status);
    var busy = false, last = {};

    function field(name) { return form.querySelector('input[name="' + name + '"]'); }
    function value(name) { var el = field(name); return el ? el.value.trim() : ''; }
    function say(text, el) {
      status.textContent = text;
      ['name', 'email'].forEach(function (n) { var f = field(n); if (f) f.style.borderColor = f === el ? '#e5484d' : ''; });
      if (el) el.focus();
    }
    function offerEmail(text) {
      say(text + ' ');
      var a = doc.createElement('a');
      a.setAttribute('href', 'mailto:' + opts.mailTo + '?subject=' + encodeURIComponent(opts.mailSubject) +
        '&body=' + encodeURIComponent('Please add me to the list: ' + value('email')));
      a.textContent = 'Email us instead';
      status.appendChild(a);
    }

    form.removeAttribute('onsubmit');
    form.addEventListener('submit', function (e) {
      if (form.hasAttribute('data-signup-active')) return;   // js/signup.js took this form over
      e.preventDefault();
      if (busy) return;
      if (field('name') && !value('name')) return say('Enter your first name.', field('name'));
      if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(value('email'))) return say('Enter an email address we can reach you at.', field('email'));
      if (!client || !client.ready) return offerEmail('We can\'t save that here right now.');

      var btn = form.querySelector('[type="submit"]');
      var label = btn.textContent;
      var email = value('email');
      if (last.email !== email) last = { email: email, id: uuid() };
      busy = true;
      btn.disabled = true;
      btn.textContent = 'Saving…';
      say('');
      return client.submit(opts.kind, {
        name: value('name') || value('first_name'), email: email, website: value('website'), message: opts.note,
        referrer: sourceOf(view.location && view.location.search, doc.referrer)
      }, last.id).then(function (r) {
        busy = false;
        btn.disabled = false;
        btn.textContent = label;
        if (r.ok) { last = {}; form.reset(); say(opts.success); }
        else if (r.queued) offerEmail('We couldn\'t reach our server. It\'s saved on this device and will send the next time you open this page.');
        else offerEmail('That didn\'t go through.');
      });
    });
  }

  var api = { create: create, sourceOf: sourceOf, wireForm: wireForm };
  root.GNDCapture = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
