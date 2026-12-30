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
  assert.match(said[0].text, /first events email comes Thursday, February 25/);
  assert.match(said[1].text, /next events email comes Thursday, February 25/);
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

test('the phone menu opens under the bar, so its button can close it, and while it is closed the Tab key skips it', () => {
  const css = read('css/style.css'), rule = (name) => css.slice(css.indexOf('\n' + name + ' {')).split('}')[0], layer = (name) => Number(/z-index: (\d+)/.exec(rule(name))[1]);
  assert.ok(layer('.mobile-nav') < layer('nav'));
  assert.match(rule('.mobile-nav'), /visibility: hidden/);
  assert.match(rule('.mobile-nav.open'), /visibility: visible/);
  assert.equal(css.split('.nav-hamburger[aria-expanded="true"] span').length - 1, 3);   // the X
  for (const f of ['js/main.js', 'js/pages.js']) assert.match(read(f), /setAttribute\('aria-expanded'/, f);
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
