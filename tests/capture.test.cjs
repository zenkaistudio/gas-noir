// Tests for js/capture.js — the lead capture used by the booking, contact and opt-in forms.
// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { create } = require(path.join(__dirname, '..', 'js', 'capture.js'));

function memStore() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) };
}
function fakeFetch(...replies) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    const r = replies.length > 1 ? replies.shift() : replies[0];
    if (r === 'network') throw new TypeError('Failed to fetch');
    return { status: r, ok: r >= 200 && r < 300 };
  };
  fn.calls = calls;
  return fn;
}
const base = (fetch, storage = memStore()) =>
  create({ url: 'https://x.supabase.co', key: 'pub_123', table: 'site_requests', fetch, storage, page: '/book' });

test('posts the request to the Supabase REST table with the publishable key', async () => {
  const f = fakeFetch(201);
  await base(f).submit('booking', { name: 'Ada', email: 'ada@example.com', message: 'hi' });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, 'https://x.supabase.co/rest/v1/site_requests');
  assert.equal(f.calls[0].opts.method, 'POST');
  assert.equal(f.calls[0].opts.headers.apikey, 'pub_123');
  assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer pub_123');
  assert.deepEqual(
    { kind: f.calls[0].body.kind, name: f.calls[0].body.name, email: f.calls[0].body.email, page: f.calls[0].body.page },
    { kind: 'booking', name: 'Ada', email: 'ada@example.com', page: '/book' });
  assert.match(f.calls[0].body.id, /^[0-9a-f-]{36}$/);
});

test('a saved request reports ok and leaves nothing queued', async () => {
  const c = base(fakeFetch(201));
  assert.deepEqual(await c.submit('booking', { email: 'a@b.co' }), { ok: true });
  assert.equal(c.queued(), 0);
});

test('a network failure keeps the request on the device instead of losing it', async () => {
  const c = base(fakeFetch('network'));
  assert.deepEqual(await c.submit('booking', { email: 'a@b.co' }), { ok: false, queued: true });
  assert.equal(c.queued(), 1);
});

test('a server error keeps the request queued', async () => {
  const c = base(fakeFetch(503));
  assert.deepEqual(await c.submit('contact', { email: 'a@b.co' }), { ok: false, queued: true });
  assert.equal(c.queued(), 1);
});

test('a duplicate (409) counts as saved, so a retry can never double-book', async () => {
  const c = base(fakeFetch(409));
  assert.deepEqual(await c.submit('booking', { email: 'a@b.co' }), { ok: true });
  assert.equal(c.queued(), 0);
});

test('a request the server rejects as invalid is not retried forever', async () => {
  const c = base(fakeFetch(400));
  assert.deepEqual(await c.submit('booking', { email: 'nope' }), { ok: false, queued: false });
  assert.equal(c.queued(), 0);
});

test('flush resends what was queued and clears what got through', async () => {
  const store = memStore();
  await base(fakeFetch('network'), store).submit('booking', { email: 'a@b.co' });
  await base(fakeFetch('network'), store).submit('contact', { email: 'c@d.co' });
  const f = fakeFetch(201, 503);
  const c = base(f, store);
  assert.equal(c.queued(), 2);
  assert.equal(await c.flush(), 1);
  assert.equal(c.queued(), 1);
  assert.equal(f.calls[0].body.email, 'a@b.co');
});

test('a retry reuses the same id, so the server can spot the duplicate', async () => {
  const store = memStore();
  const f1 = fakeFetch('network');
  await base(f1, store).submit('booking', { email: 'a@b.co' });
  const f2 = fakeFetch(201);
  await base(f2, store).flush();
  assert.equal(f2.calls[0].body.id, f1.calls[0].body.id);
});

test('a filled honeypot is dropped without contacting the server', async () => {
  const f = fakeFetch(201);
  assert.deepEqual(await base(f).submit('booking', { email: 'bot@x.co', website: 'http://spam' }), { ok: true });
  assert.equal(f.calls.length, 0);
});

test('blocked storage (private mode) does not stop the request being sent', async () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  const f = fakeFetch(201);
  assert.deepEqual(await base(f, broken).submit('booking', { email: 'a@b.co' }), { ok: true });
  assert.equal(f.calls.length, 1);
});

test('unconfigured capture says so instead of pretending to send', async () => {
  const c = create({ url: '', key: '', table: 'site_requests', fetch: fakeFetch(201), storage: memStore() });
  assert.equal(c.ready, false);
  assert.deepEqual(await c.submit('booking', { email: 'a@b.co' }), { ok: false, queued: false });
});

/* ─── Email forms: guide waitlist, home page, blog (2026-12-22) ─── */
const fs = require('node:fs');
const { sourceOf, wireForm } = require(path.join(__dirname, '..', 'js', 'capture.js'));
const site = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

function fakeForm(values, attrs = {}) {
  const node = (tag) => ({
    tag, children: [], attrs: {}, style: {}, textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
    appendChild(n) { this.children.push(n); return n; }
  });
  const inputs = Object.entries(values).map(([name, value]) => Object.assign(node('input'), { name, value, focus() { form.focused = name; } }));
  const button = Object.assign(node('button'), { textContent: 'Save my spot', disabled: false });
  const form = Object.assign(node('form'), {
    ownerDocument: { createElement: node, createTextNode: t => Object.assign(node('#text'), { textContent: t }), referrer: 'https://l.instagram.com/', defaultView: { location: { search: '?src=ig-bio' } } },
    querySelector(sel) {
      if (sel === '[type="submit"]') return button;
      const m = sel.match(/name="(\w+)"/);
      return (m && inputs.find(i => i.name === m[1])) || null;
    },
    hasAttribute: k => k in attrs, resets: 0, reset() { this.resets++; },
    addEventListener(type, fn) { this.handler = fn; }
  });
  form.button = button;
  form.submit = async () => { let stopped = false; const r = form.handler({ preventDefault() { stopped = true; } }); await r; return stopped; };
  form.status = () => form.children.find(c => c.attrs.role === 'status');
  return form;
}
const opts = { kind: 'optin', success: "You're on the list.", mailTo: 'team@example.com', mailSubject: 'Guide list' };

test('source: keeps ?src= and the referrer, drops junk, never passes the 600 the database allows', () => {
  assert.equal(sourceOf('?src=ig-bio', 'https://l.instagram.com/'), 'src=ig-bio | https://l.instagram.com/');
  assert.equal(sourceOf('?src=IG-Bio', ''), 'src=ig-bio');
  assert.equal(sourceOf('?src=<script>', 'https://a.co/'), 'https://a.co/');
  assert.equal(sourceOf('', ''), '');
  assert.equal(sourceOf('?src=ig-bio', 'https://a.co/' + 'x'.repeat(900)).length, 600);
});

test('guide form: one tap saves one optin row with the name, email and source', async () => {
  const f = fakeFetch(201), form = fakeForm({ name: 'Dana', email: 'dana@example.com', website: '' });
  wireForm(form, base(f), opts);
  assert.equal(await form.submit(), true);
  assert.equal(f.calls.length, 1);
  const b = f.calls[0].body;
  assert.deepEqual([b.kind, b.name, b.email, b.referrer], ['optin', 'Dana', 'dana@example.com', 'src=ig-bio | https://l.instagram.com/']);
  assert.equal(form.status().textContent, "You're on the list.");
  assert.equal('message' in b, false);
  assert.equal(form.resets, 1);
});

test('email form: a note tells Jerome what the page promised', async () => {
  const f = fakeFetch(201), form = fakeForm({ email: 'dana@example.com' });
  wireForm(form, base(f), Object.assign({}, opts, { note: 'They expect a reply.' }));
  await form.submit();
  assert.equal(f.calls[0].body.message, 'They expect a reply.');
});

test('email form: success is never shown unless the row was saved', async () => {
  for (const reply of ['network', 503, 400]) {
    const form = fakeForm({ email: 'dana@example.com' });
    wireForm(form, base(fakeFetch(reply)), opts);
    await form.submit();
    assert.ok(!form.status().textContent.includes("You're on the list"), 'reply ' + reply);
    const link = form.status().children.find(c => c.tag === 'a');
    assert.match(link.attrs.href, /^mailto:team@example\.com\?/);
    assert.equal(form.resets, 0, 'what they typed stays');
    assert.equal(form.button.disabled, false);
  }
});

test('email form: a bad email or empty name sends nothing and says which field', async () => {
  const f = fakeFetch(201);
  const bad = fakeForm({ name: 'Dana', email: 'nope' });
  wireForm(bad, base(f), opts);
  await bad.submit();
  assert.match(bad.status().textContent, /email/i);
  assert.equal(bad.focused, 'email');
  const noName = fakeForm({ name: '  ', email: 'dana@example.com' });
  wireForm(noName, base(f), opts);
  await noName.submit();
  assert.match(noName.status().textContent, /first name/i);
  assert.equal(f.calls.length, 0);
});

test('email form: a second tap while sending does not make a second row', async () => {
  let release; const calls = [];
  const slow = (u, o) => { calls.push(o); return new Promise(r => { release = () => r({ ok: true, status: 201 }); }); };
  const form = fakeForm({ email: 'dana@example.com' });
  wireForm(form, base(slow), opts);
  const first = form.submit();
  await form.submit();
  await new Promise(r => setTimeout(r, 5));
  release();
  await first;
  assert.equal(calls.length, 1);
});

test('email form: steps aside when js/signup.js has taken the form over', async () => {
  const f = fakeFetch(201), form = fakeForm({ email: 'dana@example.com' }, { 'data-signup-active': '' });
  wireForm(form, base(f), opts);
  assert.equal(await form.submit(), false);
  assert.equal(f.calls.length, 0);
});

test('email form: with no capture configured it offers email instead of pretending', async () => {
  const form = fakeForm({ email: 'dana@example.com' });
  wireForm(form, null, opts);
  await form.submit();
  assert.ok(form.status().children.some(c => c.tag === 'a'));
});

test('home page and inner pages point at the same table with the same public key', () => {
  const grab = (src, re) => (src.match(re) || [])[0];
  for (const re of [/https:\/\/[a-z]+\.supabase\.co/, /sb_publishable_[\w-]+/, /gnd_site_requests/]) {
    assert.ok(grab(site('js/pages.js'), re));
    assert.equal(grab(site('js/main.js'), re), grab(site('js/pages.js'), re));
  }
});

test('pages with an email form load capture.js before the script that uses it', () => {
  for (const [page, script] of [['free/index.html', 'pages.js'], ['blog/index.html', 'pages.js'], ['index.html', 'main.js']]) {
    const html = site(page);
    const a = html.indexOf('js/capture.js'), b = html.indexOf('js/' + script);
    assert.ok(a > 0 && a < b, page);
  }
});

test('no page promises the old playbook, and every email fallback goes to hello@', () => {
  for (const p of ['free/index.html', 'free/thank-you.html', 'resources/index.html', 'link-in-bio.html']) {
    assert.doesNotMatch(site(p), /Brand\s*(<br>)?\s*Content Playbook|32[- ]page/i, p);
  }
  // 2026-12-26: hello@ is a Zoho alias that forwards to Jerome's Gmail (tested with a real reply),
  // so the public pages show it and never the raw Gmail address. The guide consent wording
  // (js/signup.js + the capture function) keeps its own versioned copy and is not checked here.
  for (const p of ['js/pages.js', 'js/main.js', 'book.html', 'contact.html', 'free/index.html', 'index.html',
                   'shoot/index.html', 'shoot/shoot.js', 'creators/form-config.js', 'creators/privacy.html',
                   'events/index.html', 'events/submit/index.html', 'events/confirm/index.html', 'js/events.js', 'js/events-submit.js', 'js/events-confirm.js']) {
    assert.match(site(p), /hello@gasnoir\.digital/, p);
    assert.doesNotMatch(site(p), /gasnoirdigital@gmail\.com/, p);
  }
});

test('email form: trying again after "no connection" reuses the same id, so one person is one row', async () => {
  const store = memStore(), f = fakeFetch('network', 201);
  const c = base(f, store), form = fakeForm({ email: 'dana@example.com' });
  wireForm(form, c, opts);
  await form.submit();
  assert.equal(c.queued(), 1);
  await form.submit();
  assert.equal(f.calls[0].body.id, f.calls[1].body.id);
  assert.equal(c.queued(), 0);
});
