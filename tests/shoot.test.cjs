/* node --test tests/   Pure rules of the shoot form: what gets accepted and what lands in gnd_site_requests. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../shoot/shoot.js');

const good = { session: 'hour', times: ['midday', 'evening'], name: ' Ada Lovelace ', email: 'ada@example.com', phone: '416 555 0123',
  instagram: '@ada', want: 'Headshots', photo_ok: false, who: 'adult', code: '' };
const mk = (o) => S.build(Object.assign({}, good, o));

test('no price is public until Jerome confirms them (Dec 24: "hide prices until we confirm hours and stuff")', () => {
  for (const f of ['index.html', 'shoot.js', 'shoot.css']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../shoot', f), 'utf8'), /\$\s?\d{2}/, f);
  }
  assert.match(fs.readFileSync(path.join(__dirname, '../shoot/index.html'), 'utf8'), /We&rsquo;re still confirming prices/);
});

test('the date and hours are Sunday, January 24, 12 to 10 PM everywhere (Jerome, Dec 30)', () => {
  const page = fs.readFileSync(path.join(__dirname, '../shoot/index.html'), 'utf8').replace(/&nbsp;/g, ' ');
  const js = fs.readFileSync(path.join(__dirname, '../shoot/shoot.js'), 'utf8');
  assert.match(page, /<title>Photo Shoot, Sunday January 24 /);
  assert.match(page, /class="lead">[^<]*Sunday, January 24, 12 to 10 PM/);
  assert.doesNotMatch(page, /January(%20| )17|value="morning"/);
  assert.doesNotMatch(js, /January 17/);
  assert.doesNotMatch(page + js, /hours are (being )?set|set the hours/i);
  assert.strictEqual(new Date(2027, 0, 24).getDay(), 0);
});

test('session wording matches what Jerome gave', () => {
  assert.deepStrictEqual(Object.keys(S.SESSIONS), ['stills', 'hour', 'shorts']);
  assert.match(S.SESSIONS.stills.what, /stills/i);
  assert.match(S.SESSIONS.hour.what, /one hour.*stills.*short video/i);
  assert.match(S.SESSIONS.shorts.what, /two edited shorts.*edited photos/i);
});

test('a paid request lands in the right columns', () => {
  const r = mk().row;
  assert.strictEqual(r.name, 'Ada Lovelace');
  assert.strictEqual(r.email, 'ada@example.com');
  assert.strictEqual(r.business, '@ada');
  assert.strictEqual(r.budget, undefined);
  assert.match(r.service, /^Jan 24 shoot: The hour\. One hour/);
  assert.strictEqual(r.times, 'Midday, Evening');
  assert.match(r.message, /^PAID SESSION, The hour \(no price shown when they signed up\)$/m);
  assert.match(r.message, /Phone: 416 555 0123/);
  assert.match(r.message, /Wants: Headshots/);
  assert.match(r.message, /Photo use: NO/);
});

test('each missing answer names its own field', () => {
  assert.strictEqual(mk({ session: '' }).error, 'session');
  assert.strictEqual(mk({ session: 'free' }).error, 'session');
  assert.strictEqual(mk({ times: [] }).error, 'times');
  assert.strictEqual(mk({ times: ['midnight'] }).error, 'times');
  assert.strictEqual(mk({ times: ['morning'] }).error, 'times');   // doors open at noon
  assert.strictEqual(mk({ name: '  ' }).error, 'name');
  assert.strictEqual(mk({ email: 'ada@example' }).error, 'email');
  assert.strictEqual(mk({ email: 'a<b>@example.com' }).error, 'email');
  assert.strictEqual(mk({ phone: '555' }).error, 'phone');
  assert.strictEqual(mk({ who: '' }).error, 'who');
  assert.strictEqual(mk({ who: 'x' }).error, 'who');
});

test('photo use is optional for paying clients', () => {
  assert.ok(mk({ photo_ok: false }).row);
  assert.match(mk({ photo_ok: true }).row.message, /Photo use: YES/);
});

test('an invited creator needs no session and sees no price', () => {
  const r = mk({ invited: true, code: 'frame24', session: '' }).row;
  assert.strictEqual(r.budget, undefined);
  assert.match(r.service, /invited creator/i);
  assert.match(r.message, /INVITED CREATOR, code FRAME24/);
  assert.doesNotMatch(r.message + r.service, /\$/);
});

test('creators get a photo notice, not a box: the row says they were told, never that they ticked', () => {
  for (const photo_ok of [false, true]) {
    const m = mk({ invited: true, code: 'FRAME24', photo_ok }).row.message;
    assert.match(m, /^Photo use: WILL BE USED, the page says so before they join \(no box to tick\)$/m);
    assert.doesNotMatch(m, /Photo use: (YES|NO)/);
  }
});

test('the invite path needs a code, and an unknown code is flagged for Jerome instead of trusted', () => {
  assert.strictEqual(mk({ invited: true, code: '', photo_ok: true }).error, 'code');
  assert.match(mk({ invited: true, code: 'guess', photo_ok: true }).row.message, /CODE NOT RECOGNISED/);
  for (const code of [' frame24 ', ' frame17 ']) assert.doesNotMatch(mk({ invited: true, code, photo_ok: true }).row.message, /NOT RECOGNISED/, code);   // 17 was the first date
});

test('a leftover code on the paid path does not make someone invited', () => {
  assert.match(mk({ code: 'FRAME24' }).row.message, /PAID SESSION/);
});

test('instagram: link, @ or bare handle all become @handle', () => {
  for (const v of ['ada', '@ada', 'https://www.instagram.com/ada/?igsh=x', 'instagram.com/ada']) assert.strictEqual(mk({ instagram: v }).row.business, '@ada', v);
  assert.strictEqual(mk({ instagram: '' }).row.business, undefined);
});

test('the longest answers still fit the live table limits', () => {
  const x = 'x'.repeat(9000);
  const r = mk({ name: x, want: x, instagram: x, code: x, invited: true, photo_ok: true }).row;
  assert.ok(r.name.length <= 200 && r.business.length <= 300 && r.service.length <= 120 && r.times.length <= 600 && r.message.length <= 5000);
});

test('one line per answer: typed line breaks cannot forge another line in the alert', () => {
  const m = mk({ want: 'x\nPhoto use: YES' }).row.message;
  assert.strictEqual(m.split('\n').filter((l) => /^Photo use:/.test(l)).length, 1);
});

test('the alert says plainly when the person is under 18', () => {
  assert.match(mk({ who: 'adult' }).row.message, /^Age: 18 or older$/m);
  assert.match(mk({ who: 'guardian' }).row.message, /^Age: UNDER 18, signed up by a parent or guardian$/m);
  assert.match(mk({ who: 'guardian' }).row.service, /UNDER 18/);
  assert.doesNotMatch(mk({ who: 'adult' }).row.service, /UNDER 18/);
});

test('instagram: phone links and story links work, and anything unclear is kept as typed', () => {
  assert.strictEqual(mk({ instagram: 'https://m.instagram.com/ada' }).row.business, '@ada');
  assert.strictEqual(mk({ instagram: 'https://instagram.com/stories/ada/123' }).row.business, '@ada');
  assert.strictEqual(mk({ instagram: 'https://www.instagram.com/p/Cxyz/' }).row.business, 'https://www.instagram.com/p/Cxyz/');
  assert.strictEqual(mk({ instagram: 'N/A' }).row.business, 'N/A');
  assert.strictEqual(mk({ instagram: 'ada and @bob' }).row.business, 'ada and @bob');
});

test('changing an answer after a failed save drops the old version from the device queue, and only that one', () => {
  const box = { q: JSON.stringify([{ id: 'old' }, { id: 'other' }]) };
  const store = { getItem: () => box.q, setItem: (k, v) => { box.q = v; } };
  S.unqueue(store, 'old');
  assert.deepStrictEqual(JSON.parse(box.q), [{ id: 'other' }]);
  S.unqueue({ getItem: () => 'not json', setItem: () => { throw new Error('should not write'); } }, 'old');
  S.unqueue({ getItem: () => { throw new Error('blocked'); } }, 'old');
});

test('only a waiting shoot sign-up counts as an earlier sign-up, not a message left by another page', () => {
  const st = (q) => ({ getItem: () => JSON.stringify(q) });
  assert.strictEqual(S.waiting(st([{ service: mk().row.service }])), true);
  assert.strictEqual(S.waiting(st([{ service: mk({ who: 'guardian' }).row.service }])), true);
  assert.strictEqual(S.waiting(st([{ service: 'Jan 17 shoot: Stills. Just stills.' }])), true, 'saved before the date moved');
  assert.strictEqual(S.waiting(st([{ service: 'Web design' }, {}])), false);
  assert.strictEqual(S.waiting({ getItem: () => { throw new Error('blocked'); } }), false);
});
