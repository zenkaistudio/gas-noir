// Tests for js/signup.js — email list signup → edge function `capture` → cap_signups.
// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require(path.join(__dirname, '..', 'js', 'signup.js'));

function memStore() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m };
}
function blockedStore() {
  return { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded'); }, removeItem: () => {} };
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
let tokenN = 0;
const tokenOptsSeen = [];
const getToken = async (opts) => { tokenOptsSeen.push(opts || {}); return 'tok-' + (++tokenN); };
const EP = 'https://x.supabase.co/functions/v1/capture';
const client = (fetch, storage = memStore(), extra = {}) =>
  S.create(Object.assign({ endpoint: EP, fetch, storage, getToken, sleep: async () => {} }, extra));
const fields = { email: 'Ada@Example.com ', consent: true, website: '' };
const meta = { site: 'gasnoir.digital', consentVersion: 'v1', source: 'blog-newsletter', location: 'inline', page: '/blog/', started_at: 1 };

test('posts JSON to the edge function with a fresh Turnstile token and no keys', async () => {
  const f = fakeFetch(200);
  const r = await client(f).submit(fields, meta);
  assert.deepEqual(r, { ok: true });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, EP);
  assert.equal(f.calls[0].opts.method, 'POST');
  assert.deepEqual(Object.keys(f.calls[0].opts.headers), ['Content-Type']);
  const b = f.calls[0].body;
  assert.equal(b.email, 'ada@example.com');
  assert.equal(b.consent, true);
  assert.equal(b.source, 'blog-newsletter');
  assert.equal(b.page, '/blog/');
  assert.match(b.turnstile_token, /^tok-\d+$/);
  assert.match(b.client_id, /^[0-9a-f-]{36}$/);
});

test('banks the signup before the network call', async () => {
  const store = memStore();
  let seenInQueue = false;
  const f = async () => { seenInQueue = JSON.parse(store.getItem(S.QUEUE_KEY)).length === 1; return { status: 201 }; };
  await client(f, store).submit(fields, meta);
  assert.equal(seenInQueue, true);
});

test('a 2xx clears the queue', async () => {
  const store = memStore();
  await client(fakeFetch(201), store).submit(fields, meta);
  assert.equal(store.getItem(S.QUEUE_KEY), null);
});

test('no consent or a bad email never reaches the network', async () => {
  const f = fakeFetch(200);
  assert.equal((await client(f).submit({ email: 'ada@example.com', consent: false }, meta)).error, 'consent');
  // the server's rule (isEmail in supabase/functions/_shared/guide.ts), so a wrong address is named here and not sent in vain
  for (const email of ['nope', 'ada,bo@example.com', 'ada@example.com;', '<ada@example.com>', 'ad\u00e9@example.com']) {
    assert.equal((await client(f).submit({ email, consent: true }, meta)).error, 'email', email);
  }
  assert.equal(f.calls.length, 0);
});

test('3 failed tries → queued + mailto offered, never ok', async () => {
  const store = memStore();
  const f = fakeFetch('network');
  const r = await client(f, store).submit(fields, meta);
  assert.deepEqual(r, { ok: false, queued: true, offerMailto: true });
  assert.equal(f.calls.length, 3);
  assert.equal(new Set(f.calls.map(c => c.body.turnstile_token)).size, 3, 'fresh token per try');
  assert.equal(new Set(f.calls.map(c => c.body.client_id)).size, 1, 'same client_id every try');
  assert.equal(JSON.parse(store.getItem(S.QUEUE_KEY)).length, 1);
});

test('404 / 403 / 5xx keep the signup (function missing or Turnstile hiccup)', async () => {
  for (const code of [401, 403, 404, 429, 500, 503]) {
    const store = memStore();
    const r = await client(fakeFetch(code), store).submit(fields, meta);
    assert.equal(r.ok, false);
    assert.equal(r.queued, true, 'status ' + code);
  }
});

test('400 / 422 drop the signup and report rejected', async () => {
  for (const code of [400, 422]) {
    const store = memStore();
    const r = await client(fakeFetch(code), store).submit(fields, meta);
    assert.deepEqual(r, { ok: false, rejected: true });
    assert.equal(store.getItem(S.QUEUE_KEY), null);
  }
});

test('blocked storage + failed send → not queued, mailto offered (no fake success)', async () => {
  const r = await client(fakeFetch('network'), blockedStore()).submit(fields, meta);
  assert.deepEqual(r, { ok: false, queued: false, offerMailto: true });
});

test('blocked storage + good send → ok', async () => {
  const r = await client(fakeFetch(200), blockedStore()).submit(fields, meta);
  assert.deepEqual(r, { ok: true });
});

test('flush resends the queue and clears only what landed', async () => {
  const store = memStore();
  await client(fakeFetch('network'), store).submit(fields, meta);
  await client(fakeFetch('network'), store).submit(Object.assign({}, fields, { email: 'bo@example.com' }), meta);
  assert.equal(JSON.parse(store.getItem(S.QUEUE_KEY)).length, 2);
  const f = fakeFetch(200, 503);
  const sent = await client(f, store).flush();
  assert.equal(sent, 1);
  const q = JSON.parse(store.getItem(S.QUEUE_KEY));
  assert.equal(q.length, 1);
  assert.equal(q[0].payload.email, 'bo@example.com');
  assert.equal(q[0].attempts, 2);
});

test('queue is capped (oldest dropped)', async () => {
  const store = memStore();
  const c = client(fakeFetch('network'), store);
  for (let i = 0; i < S.MAX_QUEUE + 5; i++) await c.submit(Object.assign({}, fields, { email: `u${i}@example.com` }), meta);
  const q = JSON.parse(store.getItem(S.QUEUE_KEY));
  assert.equal(q.length, S.MAX_QUEUE);
  assert.equal(q[0].payload.email, 'u5@example.com');
});

test('items past MAX_ATTEMPTS or 30 days are given up on flush', async () => {
  const store = memStore();
  const t0 = 1e12;
  store.setItem(S.QUEUE_KEY, JSON.stringify([
    { payload: Object.assign(S.buildPayload(fields, meta), { client_id: '11111111-1111-4111-8111-111111111111' }), attempts: S.MAX_ATTEMPTS, first_at: t0 },
    { payload: Object.assign(S.buildPayload(fields, meta), { client_id: '22222222-2222-4222-8222-222222222222' }), attempts: 0, first_at: t0 - 31 * 864e5 }
  ]));
  const f = fakeFetch(200);
  await client(f, store, { now: () => t0 }).flush();
  assert.equal(f.calls.length, 0);
  assert.equal(store.getItem(S.QUEUE_KEY), null);
});

test('placeholder endpoint or missing token source → not ready, nothing sent', async () => {
  const f = fakeFetch(200);
  const a = S.create({ endpoint: 'CAPTURE_ENDPOINT_GND', fetch: f, storage: memStore(), getToken });
  assert.equal(a.ready, false);
  assert.deepEqual(await a.submit(fields, meta), { ok: false, error: 'not-ready' });
  const b = S.create({ endpoint: EP, fetch: f, storage: memStore() });
  assert.equal(b.ready, false);
  assert.equal(f.calls.length, 0);
});

test('Turnstile failure counts as a retry, not a loss', async () => {
  const store = memStore();
  const f = fakeFetch(200);
  const r = await client(f, store, { getToken: async () => { throw new Error('turnstile-error'); } }).submit(fields, meta);
  assert.equal(r.queued, true);
  assert.equal(f.calls.length, 0);
});

test('isPlaceholder spots unswapped values', () => {
  assert.equal(S.isPlaceholder('TURNSTILE_SITE_KEY_GND'), true);
  assert.equal(S.isPlaceholder('{{GND_MAILING_ADDRESS}}'), true);
  assert.equal(S.isPlaceholder(''), true);
  assert.equal(S.isPlaceholder('0x4AAAAAAAexample'), false);
  assert.equal(S.isPlaceholder(S.CONFIG.endpoint), false);
});

test('elapsed_ms is measured at send time and started_at is not sent', async () => {
  const f = fakeFetch(200);
  let t = 10000;
  await client(f, memStore(), { now: () => t }).submit(fields, Object.assign({}, meta, { started_at: 5000 }));
  assert.equal(f.calls[0].body.elapsed_ms, 5000);
  assert.equal('started_at' in f.calls[0].body, false);
});

test('a too-fast human waits out the 2 s floor before the first send', async () => {
  const slept = [];
  let t = 1000;
  const f = fakeFetch(200);
  const c = client(f, memStore(), { now: () => t, sleep: async ms => { slept.push(ms); t += ms; } });
  const r = await c.submit(fields, Object.assign({}, meta, { started_at: 500 }));
  assert.deepEqual(r, { ok: true });
  assert.equal(slept[0], S.MIN_ELAPSED_MS - 500);
  assert.ok(f.calls[0].body.elapsed_ms >= 2000);
});

test('429 too_fast keeps the signup queued (never deleted, never success) and a later retry carries a bigger elapsed_ms', async () => {
  const store = memStore();
  let t = 3000;
  const r = await client(fakeFetch(429), store, { now: () => t }).submit(fields, Object.assign({}, meta, { started_at: 2000 }));
  assert.deepEqual(r, { ok: false, queued: true, offerMailto: true });
  assert.equal(JSON.parse(store.getItem(S.QUEUE_KEY)).length, 1);
  t = 600000;
  const f = fakeFetch(200);
  assert.equal(await client(f, store, { now: () => t }).flush(), 1);
  assert.ok(f.calls[0].body.elapsed_ms > 500000);
  assert.equal(store.getItem(S.QUEUE_KEY), null);
});

test('background flush asks the token source for background mode (no visible challenge)', async () => {
  const store = memStore();
  await client(fakeFetch('network'), store).submit(fields, meta);
  tokenOptsSeen.length = 0;
  await client(fakeFetch(200), store).flush();
  assert.deepEqual(tokenOptsSeen, [{ background: true }]);
});

test('a token source that refuses in background (needs interaction) keeps the item queued', async () => {
  const store = memStore();
  await client(fakeFetch('network'), store).submit(fields, meta);
  const f = fakeFetch(200);
  const sent = await client(f, store, { getToken: async (o) => { if (o.background) throw new Error('needs-interaction'); return 't'; } }).flush();
  assert.equal(sent, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(JSON.parse(store.getItem(S.QUEUE_KEY)).length, 1);
});

test('isConfigured needs endpoint, Turnstile site key AND mailing address', () => {
  const ok = { endpoint: 'https://x.supabase.co/functions/v1/capture', siteKey: '0x4AAAAexample', mailingAddress: '1 Test St, Toronto ON' };
  assert.equal(S.isConfigured(ok), true);
  assert.equal(S.isConfigured(Object.assign({}, ok, { siteKey: 'TURNSTILE_SITE_KEY_GND' })), false);
  assert.equal(S.isConfigured(Object.assign({}, ok, { mailingAddress: '{{GND_MAILING_ADDRESS}}' })), false);
});

test('browser consent wording equals the server copy, for every wording', () => {

  const ts = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'functions', 'capture', 'handler.ts'), 'utf8');
  const copy = version => {
    const block = ts.slice(ts.indexOf("  '" + version + "':\n"));
    return block.slice(0, block.indexOf("',\n") + 1).match(/'((?:[^'\\]|\\.)*)'/g).slice(1).map(q => q.slice(1, -1)).join('');
  };
  assert.deepEqual(Object.keys(S.CONSENT), ts.match(/^  'gnd-[a-z0-9-]+(?=':$)/gm).map(k => k.slice(3)));
  for (const version of Object.keys(S.CONSENT)) {
    assert.equal(copy(version), S.consentText(S.CONFIG, version));
    // The December wordings are what people agreed to, so they keep the address they had. New ones name hello@.
    assert.ok(copy(version).includes(version.includes('2026-12') ? 'jerome.gasnoirdigital@gmail.com' : 'hello@gasnoir.digital'), version);
  }
  // January changed the address and nothing else.
  for (const form of ['list', 'guide']) {
    assert.equal(copy('gnd-' + form + '-2027-01-v1-draft'),
      copy('gnd-' + form + '-2026-12-v1-draft').replace('jerome.gasnoirdigital@gmail.com', 'hello@gasnoir.digital'));
  }
  assert.match(copy('gnd-guide-2027-01-v1-draft'), /the guide, two follow-ups and news/);
  assert.equal(S.CONFIG.consentVersion, 'gnd-list-2027-01-v1-draft');
  assert.equal(S.consentText(S.CONFIG), copy(S.CONFIG.consentVersion));
  const free = fs.readFileSync(path.join(__dirname, '..', 'free', 'index.html'), 'utf8');
  assert.match(free, /data-signup-consent="gnd-guide-2026-12-v1-draft"/);
});

test('passes on where they came from, and hands back the PDF link', async () => {
  const f = async (url, opts) => { f.body = JSON.parse(opts.body); return { status: 200, json: async () => ({ ok: true, pdfUrl: 'https://x/pdf' }) }; };
  const r = await client(f).submit(fields, Object.assign({}, meta, { src: 'ig-bio' }));
  assert.deepEqual(r, { ok: true, pdfUrl: 'https://x/pdf' });
  assert.equal(f.body.src, 'ig-bio');
  const g = fakeFetch(200);
  await client(g).submit(fields, Object.assign({}, meta, { src: 'NOT ok!' }));
  assert.equal('src' in g.calls[0].body, false);
});

test('has() is true only while a sign-up is waiting on the device', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const m = Object.assign({}, meta, { client_id: id });
  const store = memStore();
  const down = client(fakeFetch('network'), store);
  await down.submit(fields, m);
  assert.equal(down.has(id), true);
  const up = client(fakeFetch(200), store);
  await up.flush();
  assert.equal(up.has(id), false);
  const blocked = client(fakeFetch('network'), blockedStore());
  await blocked.submit(fields, m);
  assert.equal(blocked.has(id), false);
});

test('the fallback alert uses the same project and public key as the other forms', () => {
  const pages = fs.readFileSync(path.join(__dirname, '..', 'js', 'pages.js'), 'utf8');
  assert.ok(pages.includes(S.CONFIG.leads.url) && pages.includes(S.CONFIG.leads.key));
});

test('no secret key in any file the public can open', () => {

  const rootDir = path.join(__dirname, '..');
  const bad = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(html|js|cjs|ts|css|json|sql|sh|xml|txt|yml|md)$/.test(e.name)) continue;
      if (/sb_secret_[A-Za-z0-9]{8}|xkeysib-[a-f0-9]{8}|sk_live_[A-Za-z0-9]{8}|eyJ[\w-]{10,}\.[\w-]{20,}\./.test(fs.readFileSync(p, 'utf8'))) bad.push(path.relative(rootDir, p));
    }
  })(rootDir);
  assert.deepEqual(bad, []);
});

test('no page shows a {{placeholder}} to visitors (comments, scripts and styles excluded)', () => {

  const rootDir = path.join(__dirname, '..');
  const bad = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.html')) {
        const visible = fs.readFileSync(p, 'utf8')
          .replace(/<!--[\s\S]*?-->/g, '')
          .replace(/<script\b[\s\S]*?<\/script>/gi, '')
          .replace(/<style\b[\s\S]*?<\/style>/gi, '');
        if (visible.includes('{{')) bad.push(path.relative(rootDir, p));
      }
    }
  })(rootDir);
  assert.deepEqual(bad, []);
});

test('the page says what is true: a confirm email went out, goes out tomorrow, or there is none', async () => {
  assert.deepEqual(S.done(undefined, 'ada@example.com'), { text: "You're signed up with ada@example.com.", again: false, help: '' });
  assert.equal(S.done(undefined, 'ada@example.com', { success: 'Got it.', next: 'Never shown.' }).text, 'Got it.');
  assert.equal(S.done('sent', 'ada@example.com').text, 'Almost done. Check your email and press the button in it.');
  assert.equal(S.done('sent', 'a@b.co', { success: 'Got it.', next: 'Your first email comes Thursday, February 25.' }).text,
    'Almost done. Check your email and press the button in it. Your first email comes Thursday, February 25.');
  assert.equal(S.done('tomorrow', 'ada@example.com').text, "We've already sent a few today. The next one goes out tomorrow.");
  assert.equal(S.done('sent', 'a@b.co').help, 'Unsubscribed before and nothing arrived?');
  for (const c of ['sent', 'tomorrow']) assert.equal(S.done(c, 'a@b.co').again, true, 'a lost email can be sent again');
  for (const confirm of ['sent', 'tomorrow']) {
    const f = async () => ({ status: 200, json: async () => ({ ok: true, confirm }) });
    assert.deepEqual(await client(f).submit(fields, meta), { ok: true, confirm });
  }
});
