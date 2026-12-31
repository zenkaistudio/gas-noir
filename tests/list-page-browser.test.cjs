/* /list/ and /rsvp/ in a pretend browser: the real page and scripts, with a clock, a network and a Cloudflare that do what the test says.
   Run: node --test tests/*.cjs */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

/* person(n): what Cloudflare does on try n. {} = lets them through, { askAfter, solveAfter } = shows its box, and maybe they solve it.
   save(n): the status the sign-up gets on try n. */
function open(kind = 'list', { person = () => ({}), scriptMs = 300, save = () => 201, html = read(kind + '/index.html'), scripts = ['list-capture', 'signup', 'list-page'] } = {}) {
  let now = Date.parse('2027-01-12T15:00:00Z'), ids = 0;
  const timers = new Map(), byId = {}, heard = {}, store = {}, page = { online: true, hanging: false, sent: [], boxes: [], scriptTags: 0 };
  const listen = (to) => (type, f) => (to[type] = to[type] || []).push(f);
  const element = (more) => {
    const attrs = {}, names = new Set(), on = {};
    return { on, value: '', checked: false, hidden: false, disabled: false, className: '', textContent: '',
      classList: { add: (c) => names.add(c), remove: (c) => names.delete(c), contains: (c) => names.has(c) },
      getAttribute: (k) => attrs[k] ?? null, setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, hasAttribute: (k) => k in attrs,
      addEventListener: (type, f, o) => listen(on)(type, o && o.once ? (e) => { on[type] = on[type].filter((x) => x.once !== f); f(e); } : f),
      focus() {}, scrollIntoView() {}, remove() {}, ...more };
  };
  for (const [, id] of html.matchAll(/ id="([\w-]+)"/g)) byId[id] = element();
  const btn = element(), form = byId['gn-list'], done = byId['gn-done'];
  done.hidden = true;
  btn.setAttribute('data-label', 'Go');
  form.querySelector = () => btn;
  form.querySelectorAll = () => [];
  form.setAttribute('data-kind', kind);
  if (kind === 'rsvp') form.setAttribute('data-event', 'birthday-2027');
  const setTimer = (f, ms = 0) => { timers.set(++ids, { f, at: now + ms }); return ids; };
  let cf, round = 0, tries = 0;
  const turnstile = {
    render: (slot, c) => { cf = c; return 'w'; },
    reset: () => { round++; },
    execute() {
      const mine = round, { askAfter, solveAfter } = person(++tries), still = (f) => () => { if (mine === round) f(); };
      if (askAfter === undefined) return setTimer(still(() => cf.callback('tok')), 400);
      setTimer(still(() => {
        page.boxes.push({ onScreen: !form.hidden, afterSaved: !done.hidden, prompt: null, classes: [] });
        for (let i = 0; i < 2; i++) still(() => cf['before-interactive-callback']())();   // Cloudflare may say it twice, but not after a reset
        page.boxes.at(-1).prompt = byId['gn-status'].textContent;
        page.boxes.at(-1).classes = ['saved', 'asking'].filter((c) => form.classList.contains(c));
        if (solveAfter !== undefined) setTimer(still(() => { cf['after-interactive-callback'](); cf.callback('tok'); }), solveAfter);
      }), askAfter);
    },
  };
  const document = { readyState: 'complete', visibilityState: 'visible', getElementById: (id) => byId[id] ?? null, querySelectorAll: () => [], addEventListener() {},
    querySelector: () => (page.scriptTags ? {} : null), createElement: () => element(),
    head: { appendChild: () => { page.scriptTags++; setTimer(() => { win.turnstile = turnstile; }, scriptMs); } } };
  const win = { document, console, URLSearchParams, AbortController, location: { search: '?src=qr', pathname: '/' + kind + '/' }, navigator: { userAgent: 'x' },
    crypto: { randomUUID: () => require('node:crypto').randomUUID() }, setTimeout: setTimer, clearTimeout: (i) => timers.delete(i), setInterval() {}, addEventListener: listen(heard),
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
    Date: class extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } },
    fetch: (url, init) => new Promise((yes, no) => page.hanging || setTimer(() => {     // hanging: no answer, ever
      if (!page.online) return no(new TypeError('offline'));
      const to = url.includes('/capture') ? 'confirm' : 'save';
      page.sent.push(to);
      const status = to === 'confirm' ? 200 : save(page.sent.filter((x) => x === 'save').length);
      yes({ ok: status < 300, status, json: async () => ({ ok: true, confirm: 'sent' }), text: async () => '' });
    }, 200)) };
  win.window = win;
  vm.createContext(win);
  for (const f of scripts) vm.runInContext(read('js/' + f + '.js'), win, { filename: f });
  const settle = () => new Promise((r) => setImmediate(r));
  return Object.assign(page, {
    form, done, btn, says: (id) => byId['gn-' + id].textContent,
    fill(more = {}) {
      const f = { full_name: 'Ada Osei', email: 'ada@example.test', consent_email: true, join_email: true, ...more };
      for (const [k, v] of Object.entries(f)) if (byId['gn-' + k]) byId['gn-' + k][typeof v === 'boolean' ? 'checked' : 'value'] = v;
    },
    type() { for (const f of form.on.input) f({ target: { name: 'full_name' } }); },
    tap() { for (const f of form.on.submit) f({ preventDefault() {} }); },
    back() { page.online = true; for (const f of heard.online) f(); },
    async after(seconds) {
      const end = now + seconds * 1000;
      await settle();
      for (let next; (next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]);) {
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].f();
        await settle();
      }
      now = end;
    },
  });
}

test('F33: a question from Cloudflare that comes late, or that they need two tries for, stays on the screen, and the email still goes out', async () => {
  const late = { scriptMs: 9000, person: () => ({ askAfter: 500, solveAfter: 4000 }) }, slow = { person: (n) => (n === 1 ? { askAfter: 500 } : { askAfter: 500, solveAfter: 4000 }) };
  for (const kind of ['list', 'rsvp']) for (const how of [late, slow]) {
    const p = open(kind, how);
    p.fill();
    await p.after(3);
    p.tap();
    await p.after(60);
    const last = p.boxes.at(-1);
    assert.deepEqual([last.afterSaved, last.onScreen], [true, true], kind);
    assert.match(last.prompt, /^One quick check that you're a person/);
    assert.deepEqual(last.classes, ['saved', 'asking'], kind);                   // list.css goes by these two
    assert.deepEqual([p.sent, p.done.hidden, p.says('status')], [['save', 'confirm'], false, ''], kind);
    assert.match(p.says('done-title') + p.says('done-text'), /One more step/, kind);
  }
  const css = read('css/list.css');
  assert.match(css, /\.saved>:not\(#gn-person\):not\(#gn-status\)\{display:none\}/);   // the rest of the form goes
  assert.match(css, /\.saved:not\(\.asking\)>#gn-person\{height:0/);                  // the box only when there's no question in it
});

test('Cloudflare\'s script comes with the first thing they type, not before and not only when they send', () => {
  const p = open();
  assert.equal(p.scriptTags, 0);
  p.type(); p.type();
  assert.equal(p.scriptTags, 1);
});

test('the question never wipes out what the page had to say', async () => {
  const p = open('list', { save: (n) => (n < 3 ? 503 : 201), person: () => ({ askAfter: 6000, solveAfter: 40000 }) });   // the save works while the box is open
  p.fill();
  await p.after(3);
  p.tap();
  await p.after(25);                                                          // tries at 0, 5 and 20 seconds
  assert.ok(p.form.classList.contains('asking'));
  assert.equal(p.says('status'), 'Sent. You\'re saved. If an email from us asks you to press a button, press it.');
  await p.after(200);                                                         // nobody answers: it asks three times, then stops
  assert.deepEqual([p.boxes.filter((b) => b.prompt.startsWith('One quick check')).length, p.form.classList.contains('asking')], [3, false]);
  assert.equal(p.says('status'), 'Sent. You\'re saved. But the email with the button didn\'t go out. Tap the button above to try again.');

  const q = open('list', { save: () => 503, person: () => ({ askAfter: 6000, solveAfter: 3000 }) });
  q.fill();
  await q.after(3);
  q.tap();
  await q.after(8);
  assert.match(q.says('status'), /^One quick check/);
  await q.after(5);
  assert.match(q.says('status'), /^No connection right now/);
});

test('back online: a guest is in, whatever still comes by email', async () => {
  const ends = async (kind, more) => {
    const p = open(kind);
    p.fill(more);
    p.online = false;
    await p.after(3);
    p.tap();
    await p.after(4);
    assert.match(p.says('status'), /^No connection right now/);
    p.back();
    await p.after(10);
    return p.says('status');
  };
  assert.equal(await ends('rsvp'), 'Sent. You\'re in. If an email from us asks you to press a button, press it.');
  assert.equal(await ends('rsvp', { join_email: false }), 'Sent. You\'re in.');
  assert.equal(await ends('list', { consent_email: false, consent_sms: true, phone: '416 555 0123' }), 'Sent. You\'re in.');
});

test('back online, but nobody could ask for the button in time: the page says so once every try is over, and tapping again sends it', async () => {
  for (const [kind, start] of [['list', 'Sent. You\'re saved.'], ['rsvp', 'Sent. You\'re in.']]) for (const away of [12, 30]) {
    const p = open(kind, { person: () => ({ askAfter: 500, solveAfter: 4000 }) });
    p.fill();
    p.online = false;
    await p.after(3);
    p.tap();
    await p.after(0.1);
    p.type();                                                                  // they change something while it's still saving
    await p.after(away);
    p.back();
    await p.after(90);
    if (away === 12) {                                                         // the last try was still going, and they answered it
      assert.deepEqual([p.sent, p.says('status')], [['save', 'confirm'], start + ' If an email from us asks you to press a button, press it.'], kind);
      continue;
    }
    assert.deepEqual([p.sent, p.says('status')], [['save'], start + ' But the email with the button didn\'t go out. Tap the button above to try again.'], kind);
    p.tap();
    await p.after(20);
    assert.deepEqual([p.sent.filter((x) => x === 'confirm').length, p.done.hidden], [1, false], kind);
    assert.match(p.says('done-title') + p.says('done-text'), /One more step/, kind);
  }
});

test('back online after a while, and nobody has to answer anything: the email goes out, so the page doesn\'t say it didn\'t', async () => {
  for (const kind of ['list', 'rsvp']) {
    const p = open(kind);
    p.fill();
    p.online = false;
    await p.after(3);
    p.tap();
    await p.after(30);
    p.back();
    await p.after(90);
    assert.ok(p.sent.includes('confirm'), kind);
    assert.match(p.says('status'), /^Sent\. .*If an email from us asks you to press a button, press it\.$/, kind);
  }
});

test('a tap that hangs while a second try gets through: they see that they\'re in, not that there\'s no connection', async () => {
  for (const kind of ['list', 'rsvp']) for (const status of [201, 400]) {
    const p = open(kind, { save: () => status });
    p.fill();
    await p.after(3);
    p.hanging = true;
    p.tap();
    await p.after(5);
    p.hanging = false;
    p.back();                                                                  // the first request is still waiting for its answer
    await p.after(60);
    assert.equal(p.sent.filter((x) => x === 'save').length, 1, kind);
    if (status === 201) {
      assert.deepEqual([p.done.hidden, p.says('status')], [false, ''], kind);
      assert.match(p.says('done-title') + p.says('done-text'), /One more step/, kind);
    } else {                                                                   // refused for good: never "you're in"
      assert.equal(p.done.hidden, true, kind);
      assert.doesNotMatch(p.says('status'), /Sent|in\./, kind);
    }
  }
});

test('two sign-ups waiting on one phone: "Sent" only once the last one is saved too', async () => {
  for (const kind of ['list', 'rsvp']) {
    const p = open(kind, { save: (n) => { if (n === 1) p.online = false; return 201; } });   // the first gets through, then the signal drops
    p.fill();
    p.online = false;
    await p.after(3);
    p.tap();
    await p.after(1);
    p.fill({ email: 'ada.osei@example.test' });                                // the same person with another address, or a friend
    p.type();
    p.tap();
    await p.after(25);
    p.back();
    await p.after(20);
    assert.equal(p.sent.filter((x) => x === 'save').length, 1, kind);
    assert.match(p.says('status'), /^No connection right now\. Your details are saved on this device/, kind);
    p.back();
    await p.after(20);
    assert.equal(p.sent.filter((x) => x === 'save').length, 2, kind);
    assert.match(p.says('status'), /^Sent\. .*If an email from us asks you to press a button, press it\.$/, kind);
  }
});

test('a phone that still has the old page and gets the new script: one sign-up, and it says so', async () => {
  for (const kind of ['list', 'rsvp']) {
    const p = open(kind, { html: read(kind + '/index.html').replace(' id="gn-done-title"', '').replace('<div id="gn-person"></div>', ''), scripts: ['list-capture', 'list-page'] });
    p.fill();
    await p.after(3);
    p.tap();
    await p.after(20);
    assert.deepEqual([p.sent, p.done.hidden, p.form.hidden], [['save'], false, true], kind);
    assert.notEqual(p.says('done-text'), '');
  }
});
