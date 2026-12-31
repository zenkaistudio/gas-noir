// The events pages: what they say, and the rules every page keeps. Run: node --test tests/*.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const site = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(site, f), 'utf8');
const C = require('../js/events-confirm.js');
const CODE = '22222222-2222-4222-8222-222222222222';

test('F16 confirm page: each kind of link gets its own words, and nobody who left or is blocked is told they are in', () => {
  const now = Date.parse('2027-01-31T17:00:00Z');
  const said = ['confirmed', 'already', 'old', 'blocked', 'unknown'].map((s) => C.words(s, now));
  assert.equal(new Set(said.map((w) => w.title)).size, 5);
  assert.match(said[0].text, /first events email comes around Thursday, February 25/);
  assert.match(said[1].text, /next events email comes around Thursday, February 25/);
  for (const w of said.slice(2)) assert.doesNotMatch(w.title + w.text, /you.re (already )?in/i);
  assert.match(said[3].link[0], /^mailto:/);                           // signing up again wouldn't help them
});

test('B3 confirm page: the code is read from after the #, and only the button sends it', async () => {
  assert.equal(C.codeIn('#t=' + CODE), CODE);
  for (const bad of ['', '#', '#t=', '#t=abc', '#x=' + CODE, '#t=' + CODE + '&more']) assert.equal(C.codeIn(bad), null, bad);
  const js = read('js/events-confirm.js');
  assert.equal(js.split('ask(').length - 1, 2);                       // where it's made, and inside the button's click
  assert.match(js, /addEventListener\('click', async \(\) => \{[\s\S]*await ask\(/);
});

test('F16 confirm page: the answer from our server becomes the right words, and no answer asks to try again', async () => {
  const seen = [];
  const server = (status, body) => async (url, init) => { seen.push([url, init.method, JSON.parse(init.body)]); return { ok: status === 200, status, json: async () => body }; };
  assert.equal(await C.ask(CODE, server(200, { state: 'confirmed' })), 'confirmed');
  assert.equal(await C.ask(CODE, server(200, { state: 'already' })), 'already');
  assert.equal(await C.ask(CODE, server(200, { state: 'old' })), 'old');
  assert.equal(await C.ask(CODE, server(404, { error: 'link' })), 'unknown');
  assert.equal(await C.ask(CODE, server(500, {})), 'failed');
  assert.equal(await C.ask(CODE, async () => { throw new TypeError('Failed to fetch'); }), 'failed');
  assert.deepEqual(seen[0], ['https://zvwriojpfjbcyszovggk.supabase.co/functions/v1/guide/open', 'POST', { token: CODE }]);
});

const PAGES = fs.readdirSync(path.join(site, 'events'), { recursive: true }).filter((f) => f.endsWith('.html')).map((f) => 'events/' + f);
test('events pages: one h1, one main, the site menu and footer, versioned files that exist, no inline script', () => {
  const block = (html, tag) => html.slice(html.indexOf('<' + tag), html.indexOf('</' + tag + '>')).replace(/\s+/g, ' ');
  for (const page of PAGES) {
    const html = read(page);
    for (const tag of ['h1', 'main']) assert.equal(html.match(new RegExp('<' + tag + '[ >]', 'g')).length, 1, page + ' ' + tag);
    for (const tag of ['nav', 'footer']) assert.equal(block(html, tag), block(read('contact.html'), tag), page + ' ' + tag);
    assert.match(html, /<html lang="en">[\s\S]*<title>[^<]+<\/title>/);
    assert.doesNotMatch(html, /<script(?![^>]* src=)/, page + ': the site only allows script files');
    for (const [, file] of html.matchAll(/(?:src|href)="\/((?:js|css)\/[^"?]+)\?v=\d{8}"/g)) assert.ok(fs.existsSync(path.join(site, file)), file);
    assert.doesNotMatch(html, /(?:src|href)="\/(?:js|css)\/[^"?]+"/, page + ': every script and style needs ?v=');
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), [], page + ': an id used twice takes the name off a field');
    for (const [, id] of html.matchAll(/ for="([^"]+)"/g)) assert.ok(new RegExp(`<(input|textarea|select)[^>]* id="${id}"`).test(html), page + ' ' + id);
  }
});

test('confirm page: kept out of search and the sitemap, and out of visitor counts, because its address holds a code', () => {
  const html = read('events/confirm/index.html');
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.doesNotMatch(read('sitemap.xml'), /events\/confirm/);
  assert.doesNotMatch(html, /cloudflareinsights/);
  assert.match(html, /<button[^>]*id="yes"[^>]*>Yes, send me events<\/button>/);
});

// ---- the site menu
test('every page with the site menu links to the calendar, in both menus', () => {
  const pages = fs.readdirSync(site, { recursive: true }).filter((f) => f.endsWith('.html') && !f.startsWith('supabase') && read(f).includes('class="nav-links"'));
  assert.ok(pages.length >= 22, String(pages.length));
  for (const f of pages) assert.equal(read(f).split('<li><a href="/events/">Events</a></li>').length - 1, 2, f);
});

// ---- the calendar page
const E = require('../js/events.js');
const one = { id: 'x', slug: 'first-cut-2027-02-25-ab12', title: 'First Cut' };

test('B4 calendar page: asks for this month and the next, the night before them, and the event in a share link', () => {
  assert.deepEqual(E.ask(Date.parse('2027-01-31T17:00:00Z'), 'first-cut'), { p_from: '2026-12-31', p_to: '2027-03-01', p_slug: 'first-cut' });
  assert.deepEqual(E.ask(Date.parse('2027-12-31T17:00:00Z'), null), { p_from: '2027-11-30', p_to: '2028-02-01', p_slug: null });
});

test('B4 share: the phone\u2019s own sheet first, nothing when they close it, and the link is copied only when there is no sheet', async () => {
  const seen = [], link = 'https://gasnoir.digital/events/?e=' + one.slug;
  const phone = (err) => ({ share: async (d) => { seen.push(d); if (err) throw Object.assign(new Error(), { name: err }); }, clipboard: { writeText: async (t) => { seen.push(t); } } });
  assert.equal(await E.share(one, phone()), 'shared');
  assert.equal(await E.share(one, phone('AbortError')), 'cancelled');
  assert.deepEqual(seen, [{ title: 'First Cut', url: link }, { title: 'First Cut', url: link }]);
  assert.equal(await E.share(one, phone('NotAllowedError')), 'copied');
  assert.equal(await E.share(one, { clipboard: { writeText: async (t) => { assert.equal(t, link); } } }), 'copied');
  assert.equal(await E.share(one, {}), 'failed');
});

test('U2 what an organizer typed only ever goes onto a page as text', () => {
  for (const f of fs.readdirSync(path.join(site, 'js')).filter((f) => /^(events|photo)/.test(f))) assert.doesNotMatch(read('js/' + f), /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|new Function/, f);
  assert.match(read('js/events.js'), /href: e\.ticket_url[^}]*rel: 'noopener nofollow ugc'/);
});

test('both public pages: search can find them, a shared link has a picture, visits are counted, and they say something without JavaScript', () => {
  for (const page of ['events/', 'events/submit/'].filter((p) => fs.existsSync(path.join(site, p + 'index.html')))) {
    const html = read(page + 'index.html');
    assert.ok(html.includes(`<link rel="canonical" href="https://gasnoir.digital/${page}" />`), page);
    assert.match(html, /property="og:image" content="https:\/\/gasnoir\.digital\/assets\/events\/og-events\.png"/);
    assert.doesNotMatch(html, /noindex/);
    assert.match(html, /cloudflareinsights/);
    assert.match(html, /<noscript>/);
    assert.match(html, /data-signup-source="events-(calendar|organizer)"[^>]*data-signup-consent="gnd-events-2027-01-v1-draft"/);
  }
});

// ---- the flyer
const { makeFlyer } = require('../js/photo.js');

test('U5 flyer: the whole picture at 1080 wide, never made bigger, saved again until it is under 700 KB', async () => {
  const drawn = [], tried = [], camera = (w, h) => ({ decode: async () => ({ width: w, height: h }), canvas: () => ({
    getContext: () => ({ fillRect() {}, drawImage: (...a) => drawn.push(a.slice(1)) }),
    toBlob(done, type, quality) { tried.push(quality); done({ type, size: quality > 0.6 ? 900 * 1024 : 600 * 1024 }); },
  }) });
  const file = (size, type = 'image/png') => ({ size, type });
  assert.equal((await makeFlyer(file(5e6), camera(4000, 5000))).size, 600 * 1024);
  assert.deepEqual(tried, [0.85, 0.75, 0.65, 0.55]);
  await makeFlyer(file(5e6), camera(400, 500));
  await makeFlyer(file(5e6), camera(2160, 3840));
  assert.deepEqual(drawn, [[0, 0, 1080, 1350], [0, 0, 400, 500], [0, 0, 1080, 1920]]);
  for (const bad of [file(0), file(31 * 1024 * 1024), file(5e6, 'application/pdf')]) await assert.rejects(makeFlyer(bad, camera(400, 500)));
  await assert.rejects(makeFlyer(file(5e6), { ...camera(1, 1), decode: async () => { throw new Error('decode'); } }));
});

// ---- the submit page
const S = require('../js/events-submit.js');

test('U1 submit page: says what is missing before anything is sent, and leaves the finer rules to the function', () => {
  const empty = { title: '', date: '', start: '', venue: '', area: '', views: [], price: '', amount: '', name: '', email: '', permission: false };
  assert.deepEqual(Object.keys(S.missing(empty)), ['title', 'date', 'start', 'price', 'name', 'email', 'venue', 'views', 'permission']);
  const full = { title: 'First Cut', date: '2027-02-25', start: '19:00', venue: '', area: 'Parkdale', views: ['creative'], price: 'free', amount: '', name: 'Ada', email: 'ada@example.test', permission: true };
  assert.deepEqual(S.missing(full), {});
  assert.deepEqual(S.missing({ ...full, price: 'from' }), { amount: 'missing' });
});

test('after sending: an organizer whose event is months away reads why it is not on the calendar yet', () => {
  assert.match(read('events/submit/index.html'), /<div id="done" hidden>[^]*The calendar shows this month and next\.[^]*<\/div>/);
});

test('B5 submit: three tries with a wait between them, then it stops. A clear no is not tried again', async () => {
  const run = async (...answers) => {
    const waits = [];
    let n = 0;
    const post = async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a === 'offline') throw new TypeError('Failed to fetch'); return a; };
    const got = await S.send(post, async (ms) => { waits.push(ms); });
    return [got.state, n, waits];
  };
  assert.deepEqual(await run([200, { ok: true, flyer: 'saved' }]), ['done', 1, []]);
  assert.deepEqual(await run('offline', [503, {}], [200, { ok: true }]), ['done', 3, [1500, 4000]]);
  assert.deepEqual(await run('offline'), ['failed', 3, [1500, 4000]]);
  assert.deepEqual(await run([403, { error: 'turnstile' }], [200, { ok: true }]), ['done', 2, [1500]]);
  for (const [status, error] of [[409, 'closed'], [429, 'day_limit'], [429, 'full'], [400, 'fields']]) assert.deepEqual(await run([status, { error }]), [error, 1, []]);
  for (const [status, error] of [[403, 'origin'], [413, 'too_large'], [422, 'rejected']]) assert.deepEqual(await run([status, { error }]), ['failed', 1, []]);
});

test('B5 submit: the same answers keep their id, so a retry adds nothing. Changed answers get a new one, or the change would be lost', () => {
  const f = { title: 'First Cut', start: '19:00' }, picture = (time) => 'A'.repeat(300) + time + 'B'.repeat(200);
  let n = 0;
  const next = (last, ...now) => S.idFor(last, ...now, () => 'new-' + ++n), first = next({ id: 'one' }, f, null);
  assert.equal(first.id, 'one');
  assert.equal(next(JSON.parse(JSON.stringify(first)), { ...f }, null).id, 'one');       // the same after a reload
  assert.equal(next(first, { ...f, start: '20:00' }, null).id, 'new-1');
  const flyer = next(first, f, picture('7 PM'));
  assert.equal(flyer.id, 'new-2');
  assert.equal(next(flyer, f, picture('7 PM')).id, 'new-2');
  assert.equal(next(flyer, f, picture('10 PM')).id, 'new-3');
});

test('section 4: the permission an organizer reads is word for word the one we store', () => {
  const version = /PERMISSION = '([^']+)'/.exec(read('js/events-submit.js'))[1];
  const [, , stored] = new RegExp(`'${version}':\\s*(['"])(.+)\\1,`).exec(read('supabase/functions/calendar/fields.ts'));
  assert.equal(/name="permission" \/><span>([^<]+)<\/span>/.exec(read('events/submit/index.html'))[1], stored);
});

test('B5 submit: the email link holds everything they typed', () => {
  const body = decodeURIComponent(S.mailLink({ title: 'First Cut & more', date: '2027-02-25', start: '19:00', end: '', venue: 'Room 2', area: 'Parkdale', views: ['creative', 'culture'], price: 'from', amount: '10', blurb: 'Six films.', age: '19+', ticket_url: '', handle: '@first', name: 'Ada', email: 'ada@example.test', help: ['promo'] }));
  for (const want of ['mailto:hello@gasnoir.digital', 'First Cut & more', '2027-02-25', '19:00', 'Room 2', 'Parkdale', 'Creatives + business owners, Black + Caribbean Toronto', 'From $10', 'Six films.', '19+', '@first', 'ada@example.test', 'promo']) assert.ok(body.includes(want), want);
});

// ---- the review page
const R = require('../js/events-review.js');
const CODE32 = 'abcdefghijklmnopqrstuvwxyz_-0123';

test('B3 review page: the link opens one event or one month, and nothing else', () => {
  assert.deepEqual(R.linkIn(`#e=${CODE}&t=${CODE32}`), { kind: 'event', id: CODE, code: CODE32 });
  assert.deepEqual(R.linkIn(`#m=2027-02&t=${CODE32}`), { kind: 'issue', month: '2027-02', code: CODE32 });
  for (const bad of ['', '#e=' + CODE, `#e=abc&t=${CODE32}`, `#m=2027-2&t=${CODE32}`, `#e=${CODE}&t=short`]) assert.equal(R.linkIn(bad), null, bad);
});

test('B3 review page: opening it only looks. Deciding and sending happen inside a click', () => {
  const js = read('js/events-review.js'), click = js.slice(js.indexOf("addEventListener('click'"), js.indexOf('// ---- opening the link'));
  assert.equal(js.split("'decide'").length - 1, 1);
  assert.equal(js.split("'issue', {").length - 1, 1);
  for (const route of ['decide', 'issue']) assert.ok(click.includes(`await call('${route}', {`), route);
  assert.doesNotMatch(js, /requestSubmit|\.submit\(|\.click\(/);
});

test('review page: an event fills its form with what it has, in Toronto time', () => {
  const e = { title: 'First Cut', starts_at: '2027-02-26T00:00:00+00:00', ends_at: null, venue: null, area: 'Parkdale', creative: true, culture: false, free: false, price: 10, price_exact: false, blurb: null, age: '19+', ticket_url: null, handle: 'first', ours: true };
  assert.deepEqual(R.pairs(e), [['title', 'First Cut'], ['date', '2027-02-25'], ['start', '19:00'], ['end', ''], ['venue', null], ['area', 'Parkdale'], ['views', 'creative'], ['price', 'from'], ['amount', 10], ['blurb', null], ['age', '19+'],
    ['ticket_url', null], ['handle', 'first'], ['ours', 'on']]);
  assert.deepEqual(R.pairs({ ...e, free: true, price: null, culture: true, ours: false }).filter(([k]) => ['views', 'price', 'ours'].includes(k)), [['views', 'creative'], ['views', 'culture'], ['price', 'free']]);
});

test('review page: every answer has its own words, a second tap on Approve included', () => {
  assert.equal(R.said('approve', 'already'), 'Already approved.');
  assert.match(R.said('approve', 'ok'), /^Approved\./);
  assert.match(R.said('decline_quiet', 'ok'), /don\u2019t get an email/);
  for (const action of ['approve', 'edit', 'cancel', 'remove', 'decline', 'decline_quiet', 'resend']) for (const result of ['ok', 'already', 'changed', 'refused', 'fields']) assert.ok(R.said(action, result), action + ' ' + result);
});

test('review page: the monthly email says what happens next, and why it waits in the same words as the phone alert', () => {
  const month = { month: '2027-03', status: 'previewed', has_campaign: false, first: false, send_at: '2027-02-25T15:00:00Z', hold_reason: null, events: Array(8).fill({}), numbers: { state: { email_on: true } } };
  const before = Date.parse('2027-02-23T16:00:00Z'), after = Date.parse('2027-02-25T18:00:00Z'), say = (more, now = before) => R.monthWords({ ...month, ...more }, now);
  assert.match(say({}), /goes out Thursday, February 25 at 10 AM/);
  assert.match(say({ first: true }), /needs your Send.*opens the calendar Thursday, February 25 at 10 AM/);
  assert.match(say({}, after), /goes out within 15 minutes/);                                              // the switch was off at 10, or a run was missed
  assert.match(say({ first: true }, after), /opens the calendar within 15 minutes/);
  const open = { first: true, numbers: { state: { email_on: true, is_open: true } } };                     // opened by hand before the first email
  assert.equal(say(open), 'The first one ever needs your Send. Press it and it goes out Thursday, February 25 at 10 AM.');
  assert.equal(say(open, after), 'The first one ever needs your Send. Press it and it goes out within 15 minutes.');
  assert.match(say({ events: Array(7).fill({}) }), /7 events.*waits for your Send/);
  assert.match(say({ events: [] }), /one approved event/);
  assert.match(say({ numbers: { state: { email_on: false } } }), /switch is off/);
  assert.match(say({ status: 'approved' }), /goes out Thursday, February 25 at 10 AM/);
  assert.match(say({ status: 'approved' }, after), /within 15 minutes/);
  assert.doesNotMatch(say({ people: 240, brevo_people: 240 }), /paid plan/);
  for (const status of ['previewed', 'approved']) assert.match(say({ status, people: 238, brevo_people: 241 }), /without the paid plan it gets held/, status);
  assert.match(say({ status: 'sending' }), /Nothing to press/);
  assert.match(say({ status: 'sending', numbers: { state: { email_on: false } } }), /switch is off, so it only goes out if Brevo has it already/);
  for (const status of ['planned', 'sent', 'skipped']) assert.ok(say({ status, sent_at: '2027-02-25T15:03:00Z' }), status);
  assert.equal(say({ status: 'stopped' }), 'You stopped it. It only goes out if you press Send.');
  assert.equal(say({ status: 'approved', events: [] }), 'You said yes, but there isn\u2019t one approved event. Approve some before it goes, or it gets held.');
  // It's in Brevo already, so his Send may find that it went out, or that it's gone
  assert.equal(say({ status: 'stopped', has_campaign: true }), 'You stopped it on our side. If Brevo already has it, only Brevo can stop it. Press Send and we ask Brevo first what became of it.');
  assert.equal(say({ status: 'approved', has_campaign: true }, after), 'You said yes. We ask Brevo first what became of it.');
  assert.match(say({ status: 'approved', has_campaign: true, numbers: { state: { email_on: false } } }, after), /switch is off, so it only goes out if Brevo has it already/);
  assert.deepEqual([[118, 117], [1, 1], [1, null]].map(([people, brevo_people]) => R.peopleWords({ people, brevo_people })),
    ['118 people on our side, 117 in Brevo.', '1 person on our side, 1 in Brevo.', '1 person on our side. Brevo\u2019s count couldn\u2019t be read.']);
  const letters = read('supabase/functions/calendar/letters.ts').replaceAll('\\"', '"');
  for (const [reason, words] of Object.entries(R.WHY)) { assert.ok(letters.includes(reason + ': ') && letters.includes(words), reason); assert.equal(say({ status: 'held', hold_reason: reason }), words.replace('MONTH', '2027-03')); }
});

test('review page: kept out of search, the sitemap, the menu and visitor counts, because its address holds a code', () => {
  const html = read('events/review/index.html');
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.doesNotMatch(read('sitemap.xml'), /events\/review/);
  assert.doesNotMatch(html, /cloudflareinsights/);
  assert.match(html, /<iframe[^>]* sandbox=""/);
});

// ---- the rest of the site
test('sitemap: the calendar and the submit page are in it, once', () => {
  for (const page of ['events/', 'events/submit/']) assert.equal(read('sitemap.xml').split(`<loc>https://gasnoir.digital/${page}</loc>`).length - 1, 1, page);
});

test('section 9: the privacy page says what we keep from an organizer, and for how long', () => {
  const text = read('privacy-policy.html').replace(/<[^>]+>/g, '');
  for (const want of ['Last updated: January 2027', 'Submit an event to our calendar', 'after 90 days', 'from any help you asked for, 12 months later', 'stay on our contact list until you ask us to take them off', 'nothing about who']) assert.ok(text.includes(want), want);
});

test('share picture: its source is in the repo, and the security rules let flyers load', () => {
  assert.match(read('assets/events/og-events.svg'), /viewBox="0 0 1200 630"/);
  const png = fs.readFileSync(path.join(__dirname, '..', 'assets/events/og-events.png'));   // what phones show: they don't take an SVG
  assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 1200, 630]);
  assert.match(read('_headers'), /img-src [^;]*https:\/\/zvwriojpfjbcyszovggk\.supabase\.co/);
});
