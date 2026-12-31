// Tests for js/list-capture.js — the Gas Noir list + RSVP sign-up sender (writes to Supabase net_signups).
// Run: node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { create, buildRow } = require(path.join(__dirname, '..', 'js', 'list-capture.js'));

function memStore() {
  const m = new Map();
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), m };
}
function fakeFetch(...replies) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    const r = replies.length > 1 ? replies.shift() : replies[0];
    if (r === 'network') throw new TypeError('Failed to fetch');
    if (r === 'hang') return new Promise(() => {});              // connected but never answers
    const status = typeof r === 'object' ? r.status : r, body = typeof r === 'object' ? r.body : '';
    return { status, ok: status >= 200 && status < 300, text: async () => body };
  };
  fn.calls = calls;
  return fn;
}
const mk = (fetch, storage = memStore()) => create({ url: 'https://x.supabase.co/', key: 'pub_123', fetch, storage, ua: 'test-agent' });
const good = { full_name: ' Ama Mensah ', phone: '(647) 555-0123', email: 'Ama@Example.com', consent_sms: true, consent_email: true, groups: ['friends', 'food'] };

test('posts one row to net_signups with the publishable key, return=minimal, keepalive', async () => {
  const f = fakeFetch(201);
  const r = await mk(f).submit('list', good, { src: 'qr', ref: 'jerome' });
  assert.deepEqual(r, { ok: true });
  assert.equal(f.calls[0].url, 'https://x.supabase.co/rest/v1/net_signups');
  assert.equal(f.calls[0].opts.headers.apikey, 'pub_123');
  assert.equal(f.calls[0].opts.headers.Prefer, 'return=minimal');
  assert.equal(f.calls[0].opts.keepalive, true);
  const b = f.calls[0].body;
  assert.match(b.client_id, /^[0-9a-f-]{36}$/);
  assert.equal(b.kind, 'list'); assert.equal(b.full_name, 'Ama Mensah'); assert.equal(b.email, 'ama@example.com');
  assert.deepEqual(b.groups, ['friends', 'food']); assert.equal(b.src, 'qr'); assert.equal(b.ref, 'jerome'); assert.equal(b.ua, 'test-agent');
  assert.equal(b.status, undefined); assert.equal(b.contact_id, undefined);   // the database owns those
});

test('row shape: unknown groups dropped, address without consent not sent, junk src dropped, event only for RSVP', () => {
  const r = buildRow('list', { ...good, consent_email: false, groups: ['friends', 'vip', 'friends'], event_code: 'x' }, { src: '<b>', ref: 'Jerome Ref' });
  assert.deepEqual(r.groups, ['friends']);
  assert.equal(r.email, undefined);                          // no email consent = we don't take the email
  assert.equal(r.src, undefined); assert.equal(r.ref, undefined); assert.equal(r.event_code, undefined);
  const v = buildRow('rsvp', { ...good, event_code: 'birthday-2027', days: ['sat', 'sun'] }, {});
  assert.equal(v.kind, 'rsvp'); assert.equal(v.event_code, 'birthday-2027'); assert.deepEqual(v.days, ['sat', 'sun']);
});

test('refuses rows the database would never accept, without a network call', async () => {
  const f = fakeFetch(201);
  const c = mk(f);
  assert.equal((await c.submit('list', { ...good, full_name: '' })).error, 'name');
  assert.equal((await c.submit('list', { ...good, consent_sms: false, consent_email: false })).error, 'consent');
  assert.equal((await c.submit('list', { full_name: 'A', phone: '', consent_sms: true })).error, 'phone');
  assert.equal((await c.submit('list', { full_name: 'A', email: 'nope', consent_email: true })).error, 'email');
  assert.equal((await c.submit('rsvp', { ...good, event_code: '' })).error, 'event');
  assert.equal(f.calls.length, 0);
});

test('honeypot: a filled "website" field looks saved and sends nothing', async () => {
  const f = fakeFetch(201);
  assert.deepEqual(await mk(f).submit('list', { ...good, website: 'spam.biz' }), { ok: true });
  assert.equal(f.calls.length, 0);
});

test('offline: banked on the device, says so honestly, and the next visit sends it once', async () => {
  const store = memStore();
  const r = await mk(fakeFetch('network'), store).submit('list', good);
  assert.deepEqual(r, { ok: false, queued: true });
  const f = fakeFetch(201);
  const later = mk(f, store);
  assert.equal(later.queued(), 1);
  assert.equal(await later.flush(), 1);
  assert.equal(later.queued(), 0);
  assert.equal(f.calls.length, 1);
});

const DUP = { status: 409, body: '{"code":"23505","message":"duplicate key value violates unique constraint \\"net_signups_client_id_key\\""}' };
test('409 = an earlier try already landed (saved); other 4xx = rejected and dropped; 5xx/429 kept', async () => {
  assert.deepEqual(await mk(fakeFetch(DUP)).submit('list', good), { ok: true });
  assert.deepEqual(await mk(fakeFetch({ status: 409, body: '{"code":"23505","message":"other key"}' }), memStore()).submit('list', good), { ok: false, queued: true });
  assert.deepEqual(await mk(fakeFetch({ status: 401, body: '{"code":"42501"}' }), memStore()).submit('list', good), { ok: false, queued: false });
  const store = memStore();
  assert.deepEqual(await mk(fakeFetch(400), store).submit('list', good), { ok: false, queued: false });
  assert.equal(mk(fakeFetch(201), store).queued(), 0);
  assert.deepEqual(await mk(fakeFetch(503), store).submit('list', good), { ok: false, queued: true });
  assert.deepEqual(await mk(fakeFetch(429), memStore()).submit('list', good), { ok: false, queued: true });
});

test('a retry reuses the same client_id (the database dedupes on it)', async () => {
  const store = memStore();
  const f1 = fakeFetch('network');
  await mk(f1, store).submit('list', good);
  const f2 = fakeFetch(201);
  await mk(f2, store).flush();
  assert.equal(f1.calls[0].body.client_id, f2.calls[0].body.client_id);
});

test('not configured (no url/key): never pretends to have saved', async () => {
  const c = create({ url: '', key: '', fetch: fakeFetch(201), storage: memStore() });
  assert.equal(c.ready, false);
  assert.deepEqual(await c.submit('list', good), { ok: false, queued: false, error: 'offline-config' });
});

test('a connection that never answers times out into the queue (button never stuck on Saving…)', async () => {
  const c = create({ url: 'https://x.supabase.co', key: 'k', fetch: fakeFetch('hang'), storage: memStore(), ua: '', timeoutMs: 30 });
  assert.deepEqual(await c.submit('list', good), { ok: false, queued: true });
});

test('one client_id per form fill: tapping again after "no connection" reuses it', async () => {
  const store = memStore(), f = fakeFetch('network');
  const c = mk(f, store);
  await c.submit('list', good, {}, { client_id: '11111111-1111-4111-8111-111111111111' });
  await c.submit('list', good, {}, { client_id: '11111111-1111-4111-8111-111111111111' });
  assert.equal(c.queued(), 1);
  assert.equal(f.calls[0].body.client_id, f.calls[1].body.client_id);
});

test('no storage on this device: never claims it was saved', async () => {
  const broken = { getItem: () => null, setItem: () => { throw new Error('denied'); }, removeItem: () => {} };
  assert.deepEqual(await mk(fakeFetch('network'), broken).submit('list', good), { ok: false, queued: false, error: 'offline' });
});

test('browser checks match the database: NANP area/exchange rules, ASCII email, event code length, future-event boxes for RSVP', () => {
  for (const bad of ['111 555 0123', '911 555 0100', '416 155 0100', '699 555 0100', '+1 411 555 0100', '+0 44 20 7946']) {
    assert.equal(buildRow('list', { full_name: 'A', phone: bad, consent_sms: true }).error, 'phone', bad);
  }
  for (const ok of ['(416) 555-0123', '1-647-555-0123', '+1 647 555 0123', '+44 20 7946 0958', '416 555 0100 ext 22']) {
    assert.equal(buildRow('list', { full_name: 'A', phone: ok, consent_sms: true }).error, undefined, ok);
  }
  for (const bad of ['a@\u0435xample.com', 'a,b@example.com', '"a b"@example.com', '<a@example.com>', 'a;b@example.com', 'a@@example.com']) {
    assert.equal(buildRow('list', { full_name: 'A', email: bad, consent_email: true }).error, 'email', bad);   // the function that sends the confirm email refuses these too
  }
  assert.equal(buildRow('rsvp', { ...good, event_code: 'a'.repeat(29) }).error, 'event');
  const ev = { full_name: 'A', email: 'a@example.com', consent_email: true, event_code: 'birthday-2027' };
  const v = buildRow('rsvp', { ...ev, phone: '416 555 0123', join_sms: true });              // details by email, future events by text
  assert.deepEqual([v.consent_sms, v.consent_email, v.join_sms, v.join_email, v.phone], [false, true, true, false, '416 555 0123']);
  assert.equal(buildRow('rsvp', { ...ev, join_sms: true }).error, 'phone');
  assert.equal(buildRow('rsvp', { ...ev, phone: '416 555 0123' }).phone, undefined);
  assert.equal(buildRow('list', { ...good, join_sms: true }).join_sms, undefined);
});
