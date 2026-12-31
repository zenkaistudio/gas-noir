/* ============================================
   GAS NOIR: photo shoot, Sunday January 24, 2027, 12 to 10 PM. Early list.
   Rules first (pure, tested in ../tests), page wiring second.
   Saves through the site's own /js/capture.js into gnd_site_requests, so Jerome gets the usual alert.
============================================ */
(function (root) {
  'use strict';

  /* Prices confirmed by Jerome, Dec 30, 2026. The page's cards show the same amounts; a test compares them. */
  var SESSIONS = {
    stills: { price: '$50', name: 'Stills', what: 'Just stills.' },
    hour: { price: '$100', name: 'The hour', what: 'One hour. Stills and short video.' },
    shorts: { price: '$250', name: 'The edit', what: 'Two edited shorts, plus edited photos.' }
  };
  var TIMES = { midday: 'Midday', afternoon: 'Afternoon', evening: 'Evening' };
  var QUEUE = 'gnd_capture_queue_v1';   // QUEUE_KEY in /js/capture.js
  var CODES = ['FRAME24', 'FRAME17'];   // a convenience, not a lock: Jerome approves every invited creator

  function str(v, max) { return v === undefined || v === null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, max); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  /* '@name' when we can tell. Otherwise what they typed, so Jerome can still find them. */
  function handle(v) {
    var raw = str(v, 200);
    var h = raw.replace(/^https?:\/\//i, '').replace(/^([a-z0-9-]+\.)?instagram\.com\/(stories\/)?/i, '');
    if (h !== raw) h = h.replace(/[/?#]*$/, '').replace(/[?#].*$/, '').replace(/^([^/]+)\/\d+$/, '$1').replace(/\/$/, '');
    h = h.replace(/^@+/, '');
    return /^[a-z0-9._]{1,30}$/i.test(h) ? '@' + h : raw;
  }
  /* Is one of OUR sign-ups waiting on this device? The queue is shared with every page of the site. */
  function waiting(storage) {
    try { return JSON.parse(storage.getItem(QUEUE) || '[]').some(function (x) { return /^Jan (17|24) shoot/.test(x.service || ''); }); } catch (e) { return false; }
  }
  /* Take one waiting row out of capture.js's on-device queue. */
  function unqueue(storage, id) {
    try {
      var q = JSON.parse(storage.getItem(QUEUE) || '[]');
      var keep = q.filter(function (x) { return x.id !== id; });
      if (keep.length !== q.length) storage.setItem(QUEUE, JSON.stringify(keep));
    } catch (e) { /* storage blocked or empty: nothing is waiting */ }
  }

  /* { row } ready for capture.js, or { error: field } naming the first thing to fix. */
  function build(f) {
    f = f || {};
    var invited = f.invited === true, code = str(f.code, 40).toUpperCase();
    if (invited && !code) return { error: 'code' };
    if (!invited && !has(SESSIONS, f.session)) return { error: 'session' };
    var times = (Array.isArray(f.times) ? f.times : []).filter(function (t) { return has(TIMES, t); });
    if (!times.length) return { error: 'times' };
    var name = str(f.name, 120), email = str(f.email, 254), phone = str(f.phone, 40);
    if (!name) return { error: 'name' };
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(email)) return { error: 'email' };
    if (phone.replace(/\D/g, '').length < 10) return { error: 'phone' };
    if (f.who !== 'adult' && f.who !== 'guardian') return { error: 'who' };

    var s = invited ? null : SESSIONS[f.session], minor = f.who === 'guardian';
    var lines = [
      invited ? 'INVITED CREATOR, code ' + code + (CODES.indexOf(code) < 0 ? ' (CODE NOT RECOGNISED, check who this is)' : '') : 'PAID SESSION, ' + s.price + ', ' + s.name,
      'Phone: ' + phone,
      'Wants: ' + (str(f.want, 1500) || '-'),
      'Photo use: ' + (invited ? 'WILL BE USED, the page says so before they join (no box to tick)' : f.photo_ok === true ? 'YES, Gas Noir Digital and @thereelmonty may post their photos and video' : 'NO, ask before posting'),
      'Age: ' + (minor ? 'UNDER 18, signed up by a parent or guardian' : '18 or older')
    ];
    var row = {
      name: name, email: email,
      service: 'Jan 24 shoot' + (minor ? ', UNDER 18' : '') + ': ' + (s ? s.price + ' ' + s.name + '. ' + s.what : 'invited creator'),
      times: times.map(function (t) { return TIMES[t]; }).join(', '),
      message: lines.join('\n')
    };
    if (s) row.budget = s.price;
    if (handle(f.instagram)) row.business = handle(f.instagram);
    return { row: row };
  }

  var api = { SESSIONS: SESSIONS, TIMES: TIMES, build: build, unqueue: unqueue, waiting: waiting };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  /* ---------- page ---------- */
  var ERR = {
    session: 'Pick a session.', times: 'Pick at least one part of the day.', name: 'Enter your name.', email: 'Enter an email we can reach you at.',
    phone: 'Enter a phone number with the area code.', code: 'Enter the code from your invite.',
    who: 'Pick one so we know who we’re booking.'
  };
  var MAIL = 'hello@gasnoir.digital';
  var doc = root.document, form = doc.getElementById('book');
  var $ = function (id) { return doc.getElementById(id); };
  var client = root.GNDCapture ? root.GNDCapture.create({ url: 'https://zvwriojpfjbcyszovggk.supabase.co', key: 'sb_publishable_8BtZE8ixahhRAfr1ZYFslw_MUVFM3AC' }) : null;
  var box = null; try { box = root.localStorage; } catch (e) { /* storage blocked */ }
  var ours = waiting(box);
  if (client && client.ready) client.flush().then(function (n) { if (n && ours && !waiting(box)) $('earlier').hidden = false; });

  var invited = false, busy = false, last = { sig: '', id: '' };
  function setInvited(on) {
    invited = on;
    form.classList.toggle('invited', on);
    doc.documentElement.classList.toggle('inv', on);   // set in the page head too, so prices never flash on an invite link
    $('s-session').hidden = on; $('s-code').hidden = !on;
    $('pay').textContent = on ? 'Nothing to pay. We confirm the details with you by email.' : 'Nothing to pay today. We confirm the details with you before you pay.';
    $('swap').textContent = on ? 'No code? Book a paid session' : 'Got a creator invite code?';
    $('photo-ask').hidden = on; $('photo-note').hidden = !on;
  }
  $('swap').addEventListener('click', function () { setInvited(!invited); show(''); if (invited) $('code').focus(); });
  var fromLink = /[?&]code=([a-z0-9-]{1,40})(?=&|$)/i.exec(root.location.search);
  if (fromLink) { setInvited(true); $('code').value = fromLink[1].toUpperCase(); }

  function read() {
    var d = new FormData(form);
    return {
      invited: invited, code: d.get('code'), session: d.get('session'), times: d.getAll('times'), name: d.get('name'), email: d.get('email'), phone: d.get('phone'),
      instagram: d.get('instagram'), want: d.get('want'), photo_ok: d.get('photo_ok') === 'on', who: d.get('who')
    };
  }
  function show(field) {
    Object.keys(ERR).forEach(function (k) {
      var p = $('e-' + k), els = form.querySelectorAll('[name="' + k + '"]');
      p.textContent = k === field ? ERR[k] : '';
      els.forEach(function (el) { if (k === field) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid'); });
      if (k === field && els[0]) { els[0].focus({ preventScroll: true }); p.scrollIntoView({ block: 'center', behavior: 'instant' }); }
    });
  }
  function say(text, mail) {
    var s = $('status'); s.textContent = text;
    if (!mail) return;
    var a = doc.createElement('a');
    a.href = 'mailto:' + MAIL + '?subject=' + encodeURIComponent('January 24 shoot') + '&body=' + encodeURIComponent(mail);
    a.textContent = 'Email us instead';
    s.append(' ', a);
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (busy) return;
    say('');
    var r = build(read());
    show(r.error || '');
    if (r.error) return;
    var plain = ['Name: ' + r.row.name, 'Email: ' + r.row.email, r.row.service, 'Times: ' + r.row.times, r.row.message].join('\n');
    if (!client || !client.ready) return say('We can’t save that right now.', plain);
    var sig = JSON.stringify(r.row);
    if (sig !== last.sig) {
      if (last.id) unqueue(box, last.id);   // a changed answer replaces the one still waiting
      last = { sig: sig, id: root.crypto && root.crypto.randomUUID ? root.crypto.randomUUID() : undefined };
    }
    r.row.website = form.elements.hp_x.value;
    r.row.referrer = root.GNDCapture.sourceOf(root.location.search, doc.referrer);
    var btn = $('send'), label = btn.textContent;
    busy = true; btn.disabled = true; btn.textContent = 'Saving…';
    var slow = new Promise(function (done) { setTimeout(done, 15000, { ok: false, queued: true }); });   // a weak signal can hang forever
    Promise.race([client.submit('booking', r.row, last.id), slow]).then(function (out) {
      busy = false; btn.disabled = false; btn.textContent = label;
      if (out.ok) {
        $('done-t').textContent = invited ? 'We’ll check your invite and email you when booking opens.' : 'When booking opens, you’ll get an email and 24 hours to pick your time before everyone else.';
        form.hidden = true; $('join').hidden = true; $('earlier').hidden = true; $('done').hidden = false; $('done').focus();
      } else if (out.queued) say('We couldn’t reach our server. Your answers are saved on this device and will send when you open this page again.', plain);
      else say('That didn’t go through.', plain);
    });
  });
  form.addEventListener('input', function (e) { var p = $('e-' + e.target.name); if (p) p.textContent = ''; e.target.removeAttribute('aria-invalid'); });

  var hold = $('hold'), rolls = $('rolls');
  hold.addEventListener('click', function () { hold.textContent = rolls.classList.toggle('still') ? 'Play film' : 'Pause film'; });
  $('send').disabled = false;
})(typeof window !== 'undefined' ? window : globalThis);
