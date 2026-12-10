/* ============================================
   GAS NOIR CREATIVE NETWORK: draws and runs the form
   GNForm.mount(root, opts) works when root is the document, a shadow root or any
   element that holds the form markup (index.html, between form:start and form:end).
     opts = { mode:'apply'|'met'|'refer', ref, event, src, sink, team, onSaved(row), lang, privacyHref,
              onPrivacy(section), draft, handoff }
     returns { setMode(mode), destroy(), answers(), clear(client_id), settle(client_id, 'saved'|'deleting'|'deleted') }
   What it asks lives in form-config.js. What it stores lives in intake.js.
   sink.note is the line shown after a save. sink.ownsQueue:true means the host keeps unsaved rows (see intake.js).
   privacyHref:false hides the privacy links. onPrivacy is called instead of following them: section is '',
   'privacy-under-18' or 'privacy-removal'.
   answers() is what is typed so far; pass it back as draft to a later mount. It holds contact details, so keep it in memory.
   It is empty while the under-18 line shows. A draft never brings back consent or the 18 box.
   settle() keeps the thank-you true when a held answer is saved later, or deleted.
   handoff:true (the standalone page) keeps the answers in this tab while the person reads the privacy page, and gives
   them back only on a real return from it. Any other load starts clean.
   "Add a photo" (apply and met, never refer): makePhoto() crops the picked image to a centre square, 640 px at most,
   and re-encodes it as a JPEG (quality 0.85) through a canvas, which drops its hidden details (location, camera).
   intake.js uploads it on Send; the answers go through with or without it. The photo is never kept in answers() or a draft.
   Tests: form.test.cjs, form.dom.test.cjs
============================================ */
(function (global) {
  'use strict';

  var SANDBOX_KEY = 'gn_sandbox_submissions';
  var SANDBOX_NOTE = 'Saved in the sandbox. Nothing was sent anywhere.';   // true of the sink below: this browser only
  var HOST_NOTE = 'Saved in the sandbox.';                                  // a host's sink may store elsewhere, so claim less
  var HANDOFF_KEY = 'gn_form_handoff_v1', HANDOFF_MS = 30 * 60 * 1000, RETURN_MS = 20 * 1000;
  var PROMISES = ['consent', 'adult'];                                      // only ever ticked by the person in front of the screen
  var SANDBOX_PHOTOS = 'gn_sandbox_photos';
  var PHOTO_SIZE = 640, PHOTO_QUALITY = 0.85, PHOTO_IN_MAX = 30 * 1024 * 1024, PHOTO_OUT_MAX = 2 * 1024 * 1024, PHOTO_WAIT_MS = 10000;
  var PHOTO_CONSENT = "Your photo is only used in Gas Noir's private crew directory.";
  var PHOTO_MISSED = "Your photo didn't upload. Everything else is in.";

  /* The centre square of a w x h picture, and its size once shrunk: 640 px at most, never blown up. */
  function photoBox(w, h, max) {
    var side = Math.min(w, h);
    return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), side: side, out: Math.max(1, Math.round(Math.min(side, max || PHOTO_SIZE))) };
  }

  /* A picked file -> a JPEG Blob ready to upload. Rejects when it can't be read. env lets tests stand in for the browser. */
  function decodePhoto(file, g) {
    function asImage() {
      return new Promise(function (ok, no) {
        if (!g.URL || !g.Image) return no(new Error('decode'));
        var src = g.URL.createObjectURL(file), img = new g.Image();
        img.onload = function () { g.URL.revokeObjectURL(src); ok(img); };
        img.onerror = function () { g.URL.revokeObjectURL(src); no(new Error('decode')); };
        img.src = src;
      });
    }
    if (typeof g.createImageBitmap !== 'function') return asImage();
    return Promise.resolve()
      .then(function () { return g.createImageBitmap(file, { imageOrientation: 'from-image' }); })
      .catch(function () { return g.createImageBitmap(file); })
      .catch(asImage);
  }
  function makePhoto(file, env) {
    env = env || {};
    var g = env.global || global;
    return Promise.resolve().then(function () {
      if (!file || typeof file.size !== 'number' || file.size <= 0 || file.size > PHOTO_IN_MAX) throw new Error('size');
      if (file.type && !/^image\//i.test(file.type)) throw new Error('type');
      return (env.decode || decodePhoto)(file, g);
    }).then(function (img) {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      if (!(w > 0 && h > 0)) throw new Error('empty');
      var b = photoBox(w, h, PHOTO_SIZE);
      var canvas = env.canvas ? env.canvas() : g.document.createElement('canvas');
      canvas.width = b.out; canvas.height = b.out;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, b.out, b.out);       // a see-through PNG turns white, not black
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, b.sx, b.sy, b.side, b.side, 0, 0, b.out, b.out);
      if (typeof img.close === 'function') img.close();
      return new Promise(function (ok, no) {
        if (typeof canvas.toBlob !== 'function') return no(new Error('encode'));
        canvas.toBlob(function (blob) {
          if (blob && blob.type === 'image/jpeg' && blob.size > 0 && blob.size <= PHOTO_OUT_MAX) ok(blob); else no(new Error('encode'));
        }, 'image/jpeg', PHOTO_QUALITY);
      });
    });
  }

  /* Keeps rows in this browser only. Says 'saved' only after reading the row back. */
  function sandboxSink(storage) {
    function store() { return storage || global.localStorage; }
    function list() { try { var v = JSON.parse(store().getItem(SANDBOX_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
    function has(id) { return list().some(function (r) { return r && r.client_id === id; }); }
    function photos() { try { var v = JSON.parse(store().getItem(SANDBOX_PHOTOS) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
    return {
      note: SANDBOX_NOTE,
      list: list,
      photos: photos,
      /* Notes that a photo would have gone up: its path, type and size. The picture itself stays in the page. */
      savePhoto: function (path, blob) {
        try {
          if (!photos().some(function (x) { return x && x.path === path; })) store().setItem(SANDBOX_PHOTOS, JSON.stringify(photos().concat([{ path: path, type: blob.type, bytes: blob.size }])));
          return Promise.resolve(photos().some(function (x) { return x && x.path === path; }) ? 'saved' : 'retry');
        } catch (e) { return Promise.resolve('retry'); }
      },
      save: function (row) {
        try {
          if (!has(row.client_id)) store().setItem(SANDBOX_KEY, JSON.stringify(list().concat([row])));
          return Promise.resolve(has(row.client_id) ? 'saved' : 'retry');
        } catch (e) { return Promise.resolve('retry'); }
      }
    };
  }

  function mount(root, opts) {
    var C = global.GNFormConfig, I = global.GNCreatorIntake;
    opts = opts || {};
    if (!C || !I) throw new Error('GNForm: load clean.js, form-config.js and intake.js first');
    var form = root.querySelector('#gnf-intake');
    if (!form) throw new Error('GNForm: the form markup is not in this root');
    if (form.gnForm) form.gnForm.destroy();

    var doc = form.ownerDocument;
    var main = form.closest('main') || form.parentNode;
    var $ = function (s) { return root.querySelector(s); };
    var each = function (s, fn) { [].forEach.call(main.querySelectorAll(s), fn); };
    var listeners = [];
    var on = function (el, type, fn, early) { el.addEventListener(type, fn, !!early); listeners.push([el, type, fn, !!early]); };

    var mode = C.MODES.indexOf(opts.mode) >= 0 ? opts.mode : 'apply';
    var firstMode = mode;
    var ref = C.cleanRef(opts.ref);
    var event = String(opts.event || '').slice(0, 80);
    var started = Date.now(), attempt = 0, busy = false, dead = false, lastReferrer = '';
    var askPrivacy = typeof opts.onPrivacy === 'function';
    var search = (global.location || {}).search || '';
    var sinkNote = !opts.sink ? '' : typeof opts.sink.note === 'string' ? opts.sink.note : HOST_NOTE;
    var capture = I.create(opts.sink ? { sink: opts.sink } : { url: opts.url, key: opts.key,
      onSettled: function (row, result) { if (result === 'saved') settleRow(row.client_id, 'saved'); } });   // a sink always wins: a sandbox copy can't reach a server

    var more = $('#gnf-more'), moreBody = $('[data-more-body]'), rolesBox = $('[data-roles]');
    var status = $('#gnf-status'), done = $('#gnf-done'), submitBtn = $('#gnf-submit');
    var photoSet = $('[data-photo]'), photoBox_ = $('#gnf-photo-box');

    /* ---------- draw ---------- */
    function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; }
    function empty(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function idFor(id, v) { return 'gnf-' + id + '-' + String(v).toLowerCase().replace(/[^a-z0-9_]+/g, '-'); }
    function optional(n) { n.appendChild(doc.createTextNode(' ')); n.appendChild(el('span', 'opt', 'optional')); return n; }

    function drawChips(box, id, options, type) {
      options.forEach(function (o) {
        var lab = el('label', 'chip'), inp = el('input');
        inp.type = type; inp.name = id; inp.value = o[0]; inp.id = idFor(id, o[0]);
        lab.appendChild(inp); lab.appendChild(el('span', '', o[1]));
        box.appendChild(lab);
      });
    }

    /* Pressing Go on a phone moves on; it never sends. */
    function goNext(n) { n.setAttribute('enterkeyhint', 'next'); }

    function drawStatic() {
      each('input:not([type=checkbox]):not([type=radio])', goNext);
      each('[data-chips]', function (box) {
        var id = box.getAttribute('data-chips');
        empty(box);
        if (id !== 'types') return drawChips(box, id, C.OPTIONS[id], id === 'workload' ? 'radio' : 'checkbox');
        C.TYPES.forEach(function (g, i) {
          var group = el('div', 'chip-group'), head = el('p', 'chip-head', g.label), chips = el('div', 'chips');
          head.id = 'gnf-types-g' + i;
          group.setAttribute('role', 'group'); group.setAttribute('aria-labelledby', head.id);
          drawChips(chips, 'types', g.chips, 'checkbox');
          group.appendChild(head); group.appendChild(chips); box.appendChild(group);
        });
      });
      each('select[data-options]', function (sel) {
        var id = sel.name, first = sel.getAttribute('data-options');
        empty(sel);
        if (first) { var b = el('option', '', first); b.value = ''; sel.appendChild(b); }
        (id === 'referrer' ? C.teamList(opts.team) : C.OPTIONS[id]).forEach(function (o) { var n = el('option', '', o[1]); n.value = o[0]; sel.appendChild(n); });
      });
    }

    /* A field used by two blocks (genres) is drawn once and moves to the first block on screen. */
    var shared = {};
    function drawRoles() {
      empty(rolesBox); shared = {};
      C.ROLE_BLOCKS.forEach(function (b) {
        var fs = el('fieldset', 'role');
        fs.setAttribute('data-block', b.id);
        fs.appendChild(el('legend', '', b.title));
        b.fields.forEach(function (f) {
          var spot = doc.createComment(f.id);
          fs.appendChild(spot);
          if (shared[f.id]) { shared[f.id].spots.push({ block: b.id, spot: spot, label: f.label }); return; }
          var made = drawField(f);
          shared[f.id] = { el: made.el, label: made.label, spots: [{ block: b.id, spot: spot, label: f.label }] };
          fs.appendChild(made.el);
        });
        rolesBox.appendChild(fs);
      });
    }
    function drawField(f) {
      var wrap = el('div', 'field'), id = 'gnf-' + f.id, label, text = doc.createTextNode(f.label), input;
      wrap.setAttribute('data-field', f.id);
      if (f.kind === 'chips') {
        label = el('p', 'lbl'); label.id = 'gnf-lb-' + f.id;
        input = el('div', 'chips'); input.id = id;
        input.setAttribute('role', 'group'); input.setAttribute('aria-labelledby', label.id);
        drawChips(input, f.id, f.options, 'checkbox');
      } else {
        label = el('label'); label.htmlFor = id;
        if (f.kind === 'select') {
          input = el('select');
          [['', 'Choose…']].concat(f.options).forEach(function (o) { var n = el('option', '', o[1]); n.value = o[0]; input.appendChild(n); });
        } else {
          input = el('input');
          input.type = f.kind === 'url' ? 'url' : 'text';
          input.maxLength = C.LIMITS[f.id];
          input.autocomplete = 'off';
          if (f.kind === 'url') input.setAttribute('autocapitalize', 'off');
          if (f.inputmode) input.setAttribute('inputmode', f.inputmode);
          if (f.placeholder) input.placeholder = f.placeholder;
          goNext(input);
        }
        input.id = id; input.name = f.id;
      }
      label.appendChild(text); optional(label);
      wrap.appendChild(label); wrap.appendChild(input);
      return { el: wrap, label: text };
    }

    /* Met mode tucks the optional parts into the closed "Add your gear or links". */
    var moveables = [];
    function rememberPlaces() {
      each('[data-more]', function (n) {
        var mark = doc.createComment('more');
        n.parentNode.insertBefore(mark, n);
        moveables.push({ el: n, mark: mark, kind: n.getAttribute('data-more') });
      });
      moveables.sort(function (a, b) { return (b.el === rolesBox) - (a.el === rolesBox); });
    }
    function place() {
      moveables.forEach(function (m) {
        if (mode === 'met' && (m.kind !== 'event' || C.labelFor(event))) moreBody.appendChild(m.el);
        else m.mark.parentNode.insertBefore(m.el, m.mark.nextSibling);
      });
      more.hidden = mode !== 'met';
    }

    function applyCopy() {
      var copy = C.copyFor(mode, event);
      each('[data-copy]', function (n) { n.textContent = copy[n.getAttribute('data-copy')]; });
      var who = mode === 'refer' ? '' : C.teamName(ref), note = $('#gnf-refnote');
      note.hidden = !who;
      note.textContent = who ? who + ' sent you this link, so they get the credit.' : '';
      each('[data-privacy]', function (a) {
        var section = a.getAttribute('data-privacy');
        a.hidden = opts.privacyHref === false && !askPrivacy;
        if (askPrivacy) a.setAttribute('href', '#privacy');
        else if (typeof opts.privacyHref === 'string') {
          a.setAttribute('href', opts.privacyHref + (section && opts.privacyHref.indexOf('#') < 0 ? '#' + section : ''));
          a.target = '_blank'; a.rel = 'noopener';                          // the host's page, with the answers, stays open
        }
      });
    }

    /* ---------- the photo: optional, never in answers() or a draft ---------- */
    var photo = null, photoJob = null, photoTry = 0, photoUrl = '', pic = {};
    function drawPhoto() {
      if (!photoBox_) return;
      empty(photoBox_);
      pic.input = el('input', 'photo-input'); pic.input.type = 'file'; pic.input.id = 'gnf-photo';
      pic.input.accept = 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/*';
      pic.input.setAttribute('aria-describedby', 'gnf-photo-note');
      goNext(pic.input);
      pic.label = el('label', 'btn-small photo-btn', 'Choose a photo'); pic.label.htmlFor = 'gnf-photo';
      pic.remove = el('button', 'btn-small', 'Remove photo'); pic.remove.type = 'button'; pic.remove.hidden = true; pic.remove.id = 'gnf-photo-remove';
      pic.say = el('p', 'help photo-say'); pic.say.setAttribute('role', 'status'); pic.say.id = 'gnf-photo-say';
      [pic.input, pic.label, pic.remove, pic.say].forEach(function (n) { photoBox_.appendChild(n); });
      on(pic.input, 'change', pickPhoto);
      on(pic.remove, 'click', function () { clearPhoto(); pic.input.focus(); });
    }
    function photoSay(text, isError) { if (pic.say) { pic.say.textContent = text || ''; pic.say.className = 'help photo-say' + (isError ? ' field-err' : ''); } }
    function unpreview() {
      if (photoUrl && global.URL && global.URL.revokeObjectURL) global.URL.revokeObjectURL(photoUrl);
      photoUrl = '';
      if (pic.img && pic.img.parentNode) pic.img.parentNode.removeChild(pic.img);   // no picture on the page until there is one
      pic.img = null;
      if (pic.remove) pic.remove.hidden = true;
      if (pic.label) pic.label.textContent = 'Choose a photo';
    }
    function clearPhoto() {
      photoTry++; photo = null; photoJob = null;
      if (pic.input) pic.input.value = '';
      unpreview(); photoSay('');
    }
    function pickPhoto() {
      var file = pic.input.files && pic.input.files[0], mine = ++photoTry;
      photo = null; unpreview();
      if (!file) { photoJob = null; photoSay(''); return; }
      photoSay('Getting your photo ready…');
      photoJob = makePhoto(file).then(function (blob) {
        if (dead || mine !== photoTry) return;
        photo = blob;
        if (global.URL && global.URL.createObjectURL) {
          photoUrl = global.URL.createObjectURL(blob);
          pic.img = el('img', 'photo-preview'); pic.img.alt = 'Your photo'; pic.img.src = photoUrl;
          photoBox_.insertBefore(pic.img, photoBox_.firstChild);
        }
        pic.remove.hidden = false; pic.label.textContent = 'Change photo';
        photoSay('Photo added. It goes with your answers when you tap Send.');
      }, function () {
        if (dead || mine !== photoTry) return;
        photo = null; photoJob = null; pic.input.value = '';
        photoSay("That photo couldn't be used. Try another one, or send the form without it.", true);
      });
    }
    /* Send waits for a photo still being made, 10 seconds at most. */
    function photoReady() {
      if (!photoJob) return Promise.resolve();
      return Promise.race([photoJob, new Promise(function (done) { global.setTimeout(done, PHOTO_WAIT_MS); })]);
    }

    /* ---------- what shows ---------- */
    function inputs(name) { return [].slice.call(form.querySelectorAll('input,select,textarea')).filter(function (n) { return n.name === name; }); }
    function picked(name) { return inputs(name).filter(function (n) { return n.checked; }).map(function (n) { return n.value; }); }
    function shareOk() { return inputs('ok_to_share')[0].checked; }
    function asked() { return C.askedIn({ mode: mode, payload: { types: picked('types'), ok_to_share: shareOk() } }); }

    function sync() {
      var fields = asked(), blocks = C.blocksFor(mode, picked('types'));
      each('[data-block]', function (b) { b.hidden = blocks.indexOf(b.getAttribute('data-block')) < 0; });
      Object.keys(shared).forEach(function (id) {
        var s = shared[id];
        if (s.spots.length < 2) return;
        var at = s.spots.filter(function (x) { return blocks.indexOf(x.block) >= 0; })[0] || s.spots[0];
        if (at.spot.nextSibling !== s.el) at.spot.parentNode.insertBefore(s.el, at.spot.nextSibling);
        s.label.nodeValue = at.label;
      });
      each('[data-field]', function (n) { n.hidden = fields.indexOf(n.getAttribute('data-field')) < 0; });
      rolesBox.hidden = !blocks.length;
      if (photoSet) photoSet.hidden = mode === 'refer';                    // only the person themselves adds a photo of themselves
      each('[data-group]', function (g) {
        g.hidden = ![].some.call(g.querySelectorAll('[data-field]'), function (n) { return !n.hidden; });
      });
    }

    /* ---------- answers ---------- */
    function collect() {
      var f = { website: inputs('website')[0].value };
      asked().forEach(function (id) {
        if (C.CHECKS.indexOf(id) >= 0) f[id] = inputs(id)[0].checked;
        else if (C.isMulti(id)) f[id] = picked(id);
        else if (id === 'workload') f[id] = picked(id)[0] || '';
        else f[id] = C.tidy(id, inputs(id)[0].value);
      });
      var link = C.readHandle(inputs('handle')[0].value);
      if (link.platform) f.platform = link.platform;
      if (!f.handle) { delete f.platform; delete f.followers; }
      return f;
    }

    /* Half-filled answers, by box name. fill() puts them back. */
    function boxes() { return [].filter.call(form.elements, function (n) { return n.name && n.name !== 'website'; }); }
    function ticks(n) { return n.type === 'checkbox' || n.type === 'radio'; }
    function answers() {
      return boxes().reduce(function (out, n) {
        if (!ticks(n)) { if (n.value) out[n.name] = n.value; }
        else if (n.checked) { if (C.CHECKS.indexOf(n.name) >= 0) out[n.name] = true; else (out[n.name] = out[n.name] || []).push(n.value); }
        return out;
      }, {});
    }
    function fill(a) {
      if (!a || typeof a !== 'object' || !Object.keys(a).length) return;
      boxes().forEach(function (n) {
        if (PROMISES.indexOf(n.name) >= 0 || !Object.prototype.hasOwnProperty.call(a, n.name)) return;
        var v = a[n.name];
        if (ticks(n)) n.checked = C.CHECKS.indexOf(n.name) >= 0 ? v === true : Array.isArray(v) && v.indexOf(n.value) >= 0;
        else if (typeof v === 'string') n.value = n.maxLength > 0 ? v.slice(0, n.maxLength) : v;
      });
      started = Math.min(started, Date.now() - 60000);                      // they filled this in earlier, so a quick Send is not a bot
      sync();
      if (!more.hidden && boxes().some(function (n) { return more.contains(n) && (ticks(n) ? n.checked : n.value && n.value !== C.defaultsFor(mode, event)[n.name]); })) more.open = true;   // nothing brought back is out of sight
    }

    /* ---------- what is wrong, beside the box ---------- */
    var marked = {}, notes = {}, keptEmail = '';
    function isChips(id) { return id === 'types' || id === 'workload'; }
    function boxFor(id) { return isChips(id) ? $('#gnf-' + id) : C.CHECKS.indexOf(id) >= 0 ? inputs(id)[0].closest('label') : inputs(id)[0]; }
    function holder(id) { return $('[data-field="' + id + '"]'); }
    /* Above a set of chips, after a tick box, under anything else. */
    function hang(id, line) {
      var wrap = holder(id), chips = wrap.querySelector('.chips,.chip-groups');
      if (wrap.tagName === 'LABEL') wrap.parentNode.insertBefore(line, wrap.nextSibling);
      else if (chips) wrap.insertBefore(line, chips);
      else wrap.appendChild(line);
    }
    function describe(id, key, add) {
      var n = isChips(id) ? $('#gnf-' + id) : inputs(id)[0];
      var all = (n.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (x) { return x && x !== key; });
      if (add) all.push(key);
      if (all.length) n.setAttribute('aria-describedby', all.join(' ')); else n.removeAttribute('aria-describedby');
    }
    function unmark(id) {
      if (!marked[id]) return;
      var key = 'gnf-err-' + id, line = $('#' + key);
      delete marked[id];
      boxFor(id).classList.remove('invalid');
      inputs(id)[0].removeAttribute('aria-invalid');
      describe(id, key, false);
      if (line) line.parentNode.removeChild(line);
    }
    function clearMarks() { Object.keys(marked).forEach(unmark); }
    function markOne(id, code) {
      unmark(id);
      marked[id] = code;
      var line = el('p', 'field-err', C.reasonFor(code === 'pair' ? 'handle' : id, code, mode));
      line.id = 'gnf-err-' + id;
      hang(id, line); describe(id, line.id, true);
      boxFor(id).classList.add('invalid');
      if (!isChips(id)) inputs(id)[0].setAttribute('aria-invalid', 'true');
    }
    function inOrder(a, b) { return inputs(a)[0].compareDocumentPosition(inputs(b)[0]) & 4 ? -1 : 1; }
    function problems() { return Object.keys(marked).filter(function (id) { return marked[id] !== 'pair'; }).sort(inOrder).map(function (id) { return [id, marked[id]]; }); }
    function show(id) {
      var n = inputs(id)[0], box = holder(id);
      if (more.contains(n)) more.open = true;
      n.focus({ preventScroll: true });
      box.scrollIntoView({ block: box.getBoundingClientRect().height > (global.innerHeight || 600) * 0.6 ? 'start' : 'center' });
    }
    function mark(bad) {
      clearMarks();
      bad.forEach(function (b) { markOne(b[0], b[1]); });
      if (mode === 'met' && marked.handle === 'empty' && !marked.email) markOne('email', 'pair');   // one or the other, so both boxes show it
      if (marked.adult && mode !== 'refer') $('#gnf-minor').hidden = false;
      var first = Object.keys(marked).sort(inOrder)[0];
      if (first) show(first);
    }
    function say(text, isError) { status.className = isError ? 'status err' : 'status'; status.textContent = text; }

    /* A line that appears while a finger is coming down would slide the button out from under it, so it waits for the tap to finish. */
    var pressing = false, waiting = [];
    function afterTap(fn) { if (pressing) waiting.push(fn); else fn(); }
    function runWaiting() { var go = waiting; waiting = []; if (!dead) go.forEach(function (fn) { fn(); }); }

    /* ---------- offers: never a change the person didn't tap ---------- */
    function unnote(id) { var n = notes[id]; delete notes[id]; if (n && n.parentNode) n.parentNode.removeChild(n); }
    function unnoteAll() { Object.keys(notes).forEach(unnote); }
    function offer(id, text, choices) {
      unnote(id);
      var note = notes[id] = el('div', 'field-note');
      note.setAttribute('role', 'status'); note.setAttribute('data-note', id);
      note.appendChild(el('span', '', text));
      choices.forEach(function (c) {
        var b = el('button', 'btn-small', c[0]);
        b.type = 'button';
        b.addEventListener('click', c[1]);
        note.appendChild(b);
      });
      hang(id, note);
    }
    function settle(id, text) { unmark(id); offer(id, text, []); recount(); }
    function guessEmail() { var g = C.suggestEmail(inputs('email')[0].value); return g && I.emailOk(g) ? g : ''; }
    function offerEmail() {
      var box = inputs('email')[0], typed = C.tidy('email', box.value), g = guessEmail();
      if (!g || typed === keptEmail) return false;
      var choices = [['Yes, use it', function () { box.value = g; settle('email', 'Changed to ' + g); }]];
      if (I.emailOk(typed)) choices.push(['No, keep mine', function () { keptEmail = typed; unnote('email'); unmark('email'); recount(); }]);
      offer('email', 'Did you mean ' + g + '?', choices);
      return true;
    }
    function readHandleBox() {
      var box = inputs('handle')[0], link = C.readHandle(box.value), code = I.handleProblem(C.tidy('handle', box.value));
      if (link.fromLink) {
        box.value = link.handle;
        inputs('platform')[0].value = link.platform;
        return settle('handle', 'Got it from your link: @' + link.handle + (link.platform === 'Other' ? '' : ' on ' + link.platform) + '.');
      }
      if (link.said && !code) { box.value = link.handle; return settle('handle', 'Got it: @' + link.handle + '.'); }
      if (code === 'is_email' && mode !== 'refer' && !inputs('email')[0].value.trim()) {
        markOne('handle', code);
        return offer('handle', 'Move it?', [['Move it to Email', function () {
          inputs('email')[0].value = C.tidy('email', box.value);
          box.value = ''; settle('handle', 'Moved to Email.'); unmark('email'); recount(); offerEmail();
        }]]);
      }
      if (code && box.value.trim()) { markOne('handle', code); recount(); }
    }
    function recount() { if (status.className === 'status err') say(C.summaryFor(problems(), mode), problems().length > 0); }

    /* ---------- events ---------- */
    function onSubmit(e) {
      e.preventDefault();
      if (busy) return;
      runWaiting();
      var f = collect(), bad = I.check(mode, f);
      if (bad.length) {
        mark(bad);
        if (marked.email && marked.email !== 'pair') offerEmail();
        say(C.summaryFor(problems(), mode), true);
        return;
      }
      clearMarks();
      if (f.email && f.email !== keptEmail && offerEmail()) {               // asked once; sending again keeps it as typed
        keptEmail = f.email;
        show('email');
        say('1 thing to check: email. Tap Send again to keep it as it is.', true);
        return;
      }
      unnoteAll();
      busy = true; submitBtn.disabled = true; say('Saving…');
      var mine = ++attempt, row = null, sentMode = mode;
      var meta = C.metaFor({
        page: global.location && global.location.protocol === 'file:' ? 'sandbox/form' : (global.location || {}).pathname,
        ref: mode === 'refer' ? f.referrer : ref,
        src: (mode === firstMode && opts.src) || mode,
        event: event,
        elapsedMs: Date.now() - started,
        lang: opts.lang || (global.navigator || {}).language
      });
      meta.onRow = function (r) { row = r; };
      /* Tapping Send sends, whatever happens on screen next. A photo still being made is waited for (10 s at most);
         one taken off or replaced in the meantime is left out. */
      var gave = false, pickAt = photoTry;
      var go = function () {
        if (photo && photoTry === pickAt && sentMode !== 'refer') { meta.photo = photo; gave = true; }
        return capture.submit(sentMode, f, meta);
      };
      (photoJob && !photo ? photoReady().then(go) : go()).then(null, function () { return { ok: false, queued: false, reason: 'error' }; }).then(function (r) {
        if (r.ok && !r.dropped && row && typeof opts.onSaved === 'function') { try { opts.onSaved(row); } catch (err) { /* the host's problem, the row is saved */ } }
        if (dead || mine !== attempt) return;
        busy = false; submitBtn.disabled = false;
        var o = C.outcome(sentMode, r, { sink: !!opts.sink, note: sinkNote });
        if (!o.done) return say(o.status, true);
        say('');
        lastReferrer = inputs('referrer')[0].value;
        form.reset(); form.hidden = true;                                   // nothing typed stays behind the thank-you
        clearPhoto();
        thank(r.dropped ? null : row, sentMode, r, o);
        if (gave && r.ok && !r.dropped && !(row && row.payload && row.payload.photo)) {
          var note = $('#gnf-done-note');
          note.textContent = (note.textContent ? note.textContent + ' ' : '') + PHOTO_MISSED; note.hidden = false;
        }
        done.hidden = false;
        done.focus();
      });
    }

    /* The thank-you for a row that was saved, held, or taken out since. Nothing else on screen is touched. */
    var onShow = null;
    function thank(row, sentMode, r, words) {
      onShow = row ? { row: row, mode: sentMode, held: !r.ok } : null;
      drawSent(r.ok && !r.dropped ? row : null);
      $('#gnf-done-title').textContent = words.title;
      $('#gnf-done-body').textContent = words.body;
      $('#gnf-done-note').textContent = words.note;
      $('#gnf-done-note').hidden = !words.note;
      var again = $('#gnf-retry');
      if (again) again.hidden = !(onShow && onShow.held && !opts.sink);
    }
    function settleRow(clientId, state) {
      if (dead || !onShow || onShow.row.client_id !== clientId || done.hidden) return false;
      if (state === 'saved' && onShow.held) thank(onShow.row, onShow.mode, { ok: true }, C.outcome(onShow.mode, { ok: true }, { sink: !!opts.sink, note: sinkNote }));
      else if (state === 'deleted' || state === 'deleting') {
        thank(null, '', { ok: false }, state === 'deleted' ? { title: 'Deleted', body: 'Those answers were taken out.', note: '' } : { title: 'Deleting', body: 'Those answers come out as soon as the save on its way has landed.', note: '' });
        if (state === 'deleting') onShow = { row: { client_id: clientId }, mode: '', held: false };
      } else return false;
      return true;
    }
    function drawSent(row) {
      var list = $('#gnf-done-list'), lines = row ? C.sentLines(row, I.hideContact) : [];
      if (row && row.payload && row.payload.photo) lines = lines.concat([['Photo', 'Added']]);
      empty(list);
      lines.forEach(function (l) {
        var line = el('div');
        line.appendChild(el('dt', '', l[0])); line.appendChild(el('dd', '', l[1]));
        list.appendChild(line);
      });
      $('#gnf-done-sent').hidden = !lines.length;
    }

    function fresh(keepReferrer) {
      var who = inputs('referrer')[0].value || lastReferrer;
      form.reset();
      var start = C.defaultsFor(mode, event);
      Object.keys(start).forEach(function (id) { inputs(id)[0].value = start[id]; });
      var pick = keepReferrer ? who : ref;
      if (mode === 'refer' && pick && C.teamName(pick)) inputs('referrer')[0].value = pick;
      clearMarks(); unnoteAll(); say(''); drawSent(null); onShow = null; clearPhoto();
      keptEmail = ''; lastReferrer = ''; waiting = [];
      $('#gnf-minor').hidden = true;
      attempt++; busy = false; submitBtn.disabled = false;
      started = Date.now();
      more.open = false;
      done.hidden = true; form.hidden = false;
      sync();
    }

    function setMode(next) {
      if (dead || C.MODES.indexOf(next) < 0) return;
      mode = next;
      main.setAttribute('data-form-mode', mode);
      applyCopy(); place(); fresh(false);
    }

    function onAnswer(e) {
      var t = e.target, id = t.name;
      if (!id) return;
      if (e.type === 'input' || ticks(t)) {
        unmark(id);
        if (mode === 'met' && (id === 'handle' || id === 'email')) ['handle', 'email'].forEach(function (x) { if (marked[x] === 'pair' || marked[x] === 'empty') unmark(x); });
        if (id === 'ok_to_share') Object.keys(marked).forEach(function (x) { if (marked[x] === 'shared_contact') unmark(x); });
        unnote(id);
        recount();
      }
      if (e.type !== 'change') return;
      if (id === 'types' || id === 'ok_to_share') sync();
      if (id === 'adult') $('#gnf-minor').hidden = t.checked || mode === 'refer';
      if (id === 'handle') afterTap(readHandleBox);
      if (id === 'email') afterTap(offerEmail);
      if (t.tagName === 'SELECT') { unmark(id); recount(); }
    }

    /* Go or Enter in a one-line box moves to the next one. Only the Send button sends. */
    function onKey(e) {
      var t = e.target;
      if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || t.tagName !== 'INPUT' || t.type === 'file') return;   // Enter on the photo picker opens it
      e.preventDefault();
      if (ticks(t)) return;
      var stops = [].filter.call(form.querySelectorAll('input,select,textarea,button'), function (n) {
        return !n.disabled && n.name !== 'website' && n.type !== 'file' && !n.closest('[hidden]') && !n.closest('.field-note') && (more.open || !moreBody.contains(n));
      });
      var next = stops[stops.indexOf(t) + 1];
      if (next) next.focus();
    }

    function onPrivacy(e) {
      var a = e.target.closest && e.target.closest('[data-privacy]');
      if (!a || !askPrivacy) return;
      e.preventDefault();
      opts.onPrivacy(a.getAttribute('data-privacy') || '');
    }

    /* The standalone page only: its own links keep the mode, event, referral and the answers so far.
       The answers come back only if privacy.html says the person came back from it: its Back and logo links stamp "back",
       and leaving it any other way stamps "left", which counts only for the browser's own Back button. Every load clears what was kept. */
    function session(fn) { try { return fn(global.sessionStorage); } catch (e) { return null; } }
    function drop() { session(function (s) { s.removeItem(HANDOFF_KEY); }); }
    function minor() { return !$('#gnf-minor').hidden; }
    function stash() {
      if (form.hidden || minor()) return drop();                            // under 18: keep nothing, not even here
      var a = answers();
      PROMISES.forEach(function (id) { delete a[id]; });
      session(function (s) { s.setItem(HANDOFF_KEY, JSON.stringify({ at: Date.now(), page: search, answers: a })); });
    }
    function byBackButton() { try { return global.performance.getEntriesByType('navigation')[0].type === 'back_forward'; } catch (e) { return false; } }
    function recent(t, ms) { return typeof t === 'number' && Date.now() - t >= 0 && Date.now() - t < ms; }
    function unstash() {
      var d = session(function (s) { return JSON.parse(s.getItem(HANDOFF_KEY) || 'null'); });
      drop();
      if (!d || d.page !== search || !recent(d.at, HANDOFF_MS)) return null;
      return recent(d.back, RETURN_MS) || (recent(d.left, RETURN_MS) && byBackButton()) ? d.answers : null;
    }
    function keepPlace() {
      [].forEach.call(root.querySelectorAll('[data-keep]'), function (a) {
        var bits = a.getAttribute('href').split('#'), section = a.getAttribute('data-privacy'), here = bits[0].split('?')[0] === 'index.html';
        a.setAttribute('href', bits[0].split('?')[0] + search + (bits[1] ? '#' + bits[1] : ''));
        if (here) on(a, 'click', function (e) { e.preventDefault(); global.scrollTo(0, 0); });   // already on this page: stay, and keep what is typed
        else if (section !== 'privacy-under-18') on(a, 'click', stash);
        else on(a, 'click', drop);
      });
      PROMISES.forEach(function (id) { inputs(id)[0].setAttribute('autocomplete', 'off'); });     // the browser must not bring these back either
      on(global, 'pageshow', function (e) {                                                      // the same page, as it was left
        if (!e.persisted) return;
        drop();
        PROMISES.forEach(function (id) { inputs(id)[0].checked = false; });
      });
    }

    function destroy() {
      if (dead) return;
      dead = true;
      if (tick && global.clearInterval) global.clearInterval(tick);
      listeners.forEach(function (l) { l[0].removeEventListener(l[1], l[2], l[3]); });
      moveables.forEach(function (m) { m.mark.parentNode.insertBefore(m.el, m.mark.nextSibling); m.mark.parentNode.removeChild(m.mark); });
      clearMarks(); unnoteAll(); drawSent(null); say(''); clearPhoto();
      each('[data-chips]', empty); each('select[data-options]', empty); empty(rolesBox);
      if (photoBox_) empty(photoBox_);
      if (photoSet) photoSet.hidden = false;
      form.reset(); form.hidden = false; done.hidden = true; submitBtn.disabled = false; more.hidden = true;
      main.removeAttribute('data-form-mode');
      if (addedRoot) main.classList.remove('gn-root');
      delete form.gnForm;
    }

    /* Outside a full page, make sure the brand background and type come along. */
    var addedRoot = root.nodeType !== 9 && !main.closest('.gn-root');
    if (addedRoot) main.classList.add('gn-root');

    rememberPlaces();
    drawStatic(); drawRoles(); drawPhoto();
    on(form, 'submit', onSubmit);
    on(form, 'change', onAnswer);
    on(form, 'input', onAnswer);
    on(form, 'keydown', onKey);
    on(main, 'click', onPrivacy);
    on(doc, 'mousedown', function () { pressing = true; }, true);
    on(doc, 'mouseup', function () { global.setTimeout(function () { pressing = false; runWaiting(); }, 0); }, true);
    if ($('#gnf-retry')) on($('#gnf-retry'), 'click', function () { if (capture.ready) capture.flush(); });
    on($('#gnf-again'), 'click', function () { fresh(true); inputs('name')[0].focus(); });
    setMode(mode);
    fill(opts.draft);
    if (opts.handoff) { keepPlace(); fill(unstash()); }
    if (capture.ready) capture.flush();
    /* A row held after a failed send goes out while the page is still open: when the connection comes back,
       when the person returns to the tab, and every 20 seconds. Not only on the next visit. */
    var tick = null;
    if (capture.ready) {
      var retry = function () { if (!dead && capture.queued() && doc.visibilityState !== 'hidden') capture.flush(); };
      on(global, 'online', retry);
      on(doc, 'visibilitychange', retry);
      on(global, 'pagehide', function () { if (!dead && capture.queued()) capture.flush(); });   // keepalive lets it finish after the tab closes
      if (global.setInterval) tick = global.setInterval(retry, opts.retryMs > 0 ? opts.retryMs : 20000);
    }

    var api = { setMode: setMode, destroy: destroy, answers: function () { return dead || minor() ? {} : answers(); }, clear: capture.clear, settle: settleRow };
    form.gnForm = api;
    return api;
  }

  var api = { mount: mount, sandboxSink: sandboxSink, makePhoto: makePhoto, photoBox: photoBox, PHOTO_CONSENT: PHOTO_CONSENT, PHOTO_SIZE: PHOTO_SIZE, PHOTO_QUALITY: PHOTO_QUALITY };
  global.GNForm = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
