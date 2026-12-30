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

const PAGES = ['events/confirm/index.html'];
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
