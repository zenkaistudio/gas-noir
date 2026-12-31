/* /list/ and /rsvp/: who gets the confirm email, and what the page says after it. Run: node --test tests/*.cjs
   The whole trip, from the form to the contact list, is in supabase/functions/_shared/signup.test.ts. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const { signUp, words, firstAnswer } = require('../js/list-page.js');
const S = require('../js/signup.js');

const ID = '11111111-1111-4111-8111-111111111111', SHOWN = 1000;
const list = { full_name: 'Ama Mensah', email: 'Ama@Example.com', consent_email: true };
const rsvp = { ...list, event_code: 'birthday-2027' };
const no = () => false;
/* What the two senders were asked, with the answers they give. An answer of 'never' doesn't come. */
function senders(saved = { ok: true }, confirm = { ok: true, confirm: 'sent' }) {
  const seen = { saved: [], confirm: [] };
  return { seen,
    cap: { submit: async (...a) => { seen.saved.push(a); return saved; } },
    conf: { submit: (...a) => { seen.confirm.push(a); return confirm === 'never' ? new Promise(() => {}) : Promise.resolve(confirm); } } };
}
const go = (kind, f, s, asking = no, ms = 20) => signUp({ kind, fields: f, meta: { src: 'qr', ref: '' }, id: ID, shownAt: SHOWN, cap: s.cap, conf: s.conf, asking, ms });

test('F33: "Email me" on the list asks for the confirm email, with the id of the sign-up itself', async () => {
  const s = senders();
  assert.deepEqual(await go('list', list, s), { ok: true, confirm: 'sent' });
  assert.deepEqual(s.seen.saved, [['list', list, { src: 'qr', ref: '' }, { client_id: ID }]]);
  assert.deepEqual(s.seen.confirm, [[{ email: 'Ama@Example.com', first_name: 'Ama', consent: true },
    { site: 'gasnoir.digital', client_id: ID, consentVersion: 'gnd-join-2027-01-v1-draft', source: 'list-page', page: '/list/', src: 'qr', started_at: SHOWN }]]);
  assert.equal(S.buildPayload(...s.seen.confirm[0]).error, undefined);
});

test('F33: an RSVP asks only when "future events" by email is ticked', async () => {
  const s = senders();
  assert.deepEqual(await go('rsvp', rsvp, s), { ok: true, confirm: '' });
  assert.deepEqual(s.seen.confirm, []);
  assert.deepEqual(await go('rsvp', { ...rsvp, join_email: true }, s), { ok: true, confirm: 'sent' });
  const [, meta] = s.seen.confirm[0];
  assert.deepEqual([meta.consentVersion, meta.source, meta.page], ['gnd-rsvp-2027-01-v1-draft', 'rsvp-page', '/rsvp/']);
});

test('nobody else gets one: texts only, a robot, a form with a mistake, or a page without the script', async () => {
  const s = senders();
  await go('list', { full_name: 'Ama', phone: '416 555 0123', consent_sms: true }, s);
  await go('list', { ...list, website: 'spam.biz' }, s);
  await go('list', { ...list, full_name: '' }, s);
  await go('list', { ...list, email: 'nope' }, s);
  assert.deepEqual(s.seen.confirm, []);
  assert.deepEqual(await go('list', list, { ...s, conf: null }), { ok: true, confirm: '' });
});

test('a sign-up that did not save says so, whatever the confirm email did', async () => {
  for (const bad of [{ ok: false, queued: true }, { ok: false, error: 'email' }, { ok: false, queued: false }]) {
    assert.deepEqual(await go('list', list, senders(bad, 'never')), bad);
  }
});

test('a slow answer holds the page up only for a moment, and the real answer still comes', async () => {
  let answer;
  const s = senders();
  s.conf.submit = () => new Promise((r) => { answer = r; });
  const r = await go('list', list, s);
  assert.deepEqual([r.ok, r.confirm], [true, 'waiting']);
  answer({ ok: true, confirm: 'tomorrow' });
  assert.equal(await r.later, 'tomorrow');
});

test('while Cloudflare asks them something, the form stays, because the question is in it', async () => {
  let asking = true, done = false;
  const wait = firstAnswer(new Promise(() => {}), () => asking, 5).then((x) => { done = true; return x; });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(done, false);
  asking = false;
  assert.equal(await wait, 'waiting');
});

test('what the server or the device said, in one word', async () => {
  const said = async (r) => (await go('list', list, senders({ ok: true }, r))).confirm;
  assert.equal(await said({ ok: true, confirm: 'tomorrow' }), 'tomorrow');
  assert.equal(await said({ ok: true }), '');                                  // Jerome's switch is off: no email
  assert.equal(await said({ ok: false, queued: true, offerMailto: true }), 'failed');   // it's tried again on the next visit, but only in the background
  assert.equal(await said({ ok: false, queued: false, offerMailto: true }), 'failed');
  assert.equal(await said({ ok: false, rejected: true }), 'failed');
});

test('the page never says "we\'ll email you" as if it were settled while a button is waiting', () => {
  const sent = words('list', list, 'sent');
  assert.equal(sent.title, 'One more step');
  assert.match(sent.text, /^Check your email and press the button in it\. After that, we'll email you when something's on\./);
  assert.match(words('list', list, 'tomorrow').text, /comes tomorrow\. Press the button in it/);
  for (const c of ['waiting', 'failed']) {
    assert.equal(words('list', list, c).title, 'You\'re saved');
    assert.doesNotMatch(words('list', list, c).text, /we'll email you when/i, c);
  }
  assert.match(words('list', list, 'failed').text, /Sign up again later, or write to hello@gasnoir\.digital/);      // signing up again shows Cloudflare's box, opening the page doesn't
  assert.match(words('rsvp', { ...rsvp, join_email: true }, 'failed').text, /RSVP again later, or write to hello@gasnoir\.digital/);
  assert.match(words('list', { ...list, consent_sms: true }, 'sent').text, /spam folder\..*hello@.*text you too once our texts start.*reply STOP/);   // the email first, then the texts
});

test('someone who left before and gets no email is told to write to us, as on the other forms', () => {
  for (const [kind, f] of [['list', list], ['rsvp', { ...rsvp, join_email: true }]]) {
    assert.match(words(kind, f, 'sent').text, /Unsubscribed before and nothing arrived\? Write to hello@gasnoir\.digital\./, kind);
  }
});

test('with no confirm email, the page says what it says today', () => {
  assert.deepEqual(words('list', list, ''), { title: 'You\'re on the list', text: 'You\'re saved. We\'ll email you when something\'s on. Every email has an unsubscribe link.' });
  assert.deepEqual(words('rsvp', rsvp, ''), { title: 'You\'re in', text: 'You\'re on the guest list. We\'ll email you the details. Every email has an unsubscribe link.' });
});

test('an RSVP is settled either way: the button is only about future events', () => {
  const f = { ...rsvp, join_email: true }, settled = words('rsvp', rsvp, '');
  for (const c of ['sent', 'tomorrow', 'waiting', 'failed']) {
    const w = words('rsvp', f, c);
    assert.equal(w.title, settled.title);
    assert.ok(w.text.startsWith(settled.text + ' ') && /future events/.test(w.text), c);
  }
});

test('the privacy page says the same: a button first, then the list and the monthly email', () => {
  const part = read('privacy-policy.html').split('id="the-list"')[1].split('<h2')[0];
  assert.match(part, /first send you one email with a button[^]*once that button is pressed[^]*events email once a month/);
  assert.doesNotMatch(part, /only to tell you about Gas Noir events/);                       // that email has other people's events too
  assert.doesNotMatch(read('list/index.html'), /one email when something/i);
});

test('both pages: the wording we record is the one they ticked, and everything the script needs is there', () => {
  const box = (html, id) => new RegExp('id="' + id + '"[^>]*/><span>([^<]+)<small>([^<]+)</small>').exec(html).slice(1).join('. ') + ' ';
  assert.equal(box(read('list/index.html'), 'gn-consent_email'), S.CONSENT['gnd-join-2027-01-v1-draft']);
  assert.equal(box(read('rsvp/index.html'), 'gn-join_email'), S.CONSENT['gnd-rsvp-2027-01-v1-draft']);
  for (const page of ['list/index.html', 'rsvp/index.html']) {
    const html = read(page);
    assert.match(html, /<div id="gn-person"><\/div>\s*<button type="submit"/, page + ': the place for "are you a person" is right above the button');
    assert.match(html, /id="gn-done-title"[\s\S]*id="gn-done-text" role="status"/, page);
    const scripts = [...html.matchAll(/<script src="\/js\/([a-z-]+)\.js\?v=\d{8}"/g)].map((m) => m[1]);
    assert.deepEqual(scripts, ['list-capture', 'signup', 'list-page'], page);
    assert.match(html, /css\/list\.css\?v=\d{8}"/, page);
  }
});
