/* The phone menu. Run: node --test tests/*.cjs   (browser check: open and close it at phone size) */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the phone menu opens under the bar, so its button can close it, and while it is closed the Tab key skips it', () => {
  const css = read('css/style.css'), rule = (name) => css.slice(css.indexOf('\n' + name + ' {')).split('}')[0], layer = (name) => Number(/z-index: (\d+)/.exec(rule(name))[1]);
  assert.ok(layer('.mobile-nav') < layer('nav'));
  assert.match(rule('.mobile-nav'), /visibility: hidden/);
  assert.match(rule('.mobile-nav.open'), /visibility: visible/);
  assert.equal(css.split('.nav-hamburger[aria-expanded="true"] span').length - 1, 3);   // the X
  for (const f of ['js/main.js', 'js/pages.js']) assert.match(read(f), /setAttribute\('aria-expanded'/, f);
});

test('on a short screen the menu starts below the bar, so the bar covers no link, and held sideways the links sit in rows', () => {
  const css = read('css/style.css'), at = (query) => { const i = css.indexOf('@media ' + query + ' {'); assert.ok(i > 0, query); return css.slice(i).split('\n}')[0]; };
  const short = '(max-height: 700px), (max-height: 800px) and (min-width: 431px)', sideways = '(max-height: 480px)';
  assert.match(at(short), /\.mobile-nav \{ padding: 6rem 1\.5rem 0;/);
  assert.match(at(sideways), /\.mobile-nav-links \{ flex-flow: row wrap;/);
  assert.ok(css.indexOf('@media ' + short) < css.indexOf('@media ' + sideways));   // the later one wins
});

test('the button that closes the menu stays when the phone is turned, and both scripts say when the menu is open', () => {
  assert.match(read('css/style.css'), /\n\.nav-hamburger\[aria-expanded="true"\] \{ display: flex; \}/);
  assert.match(read('js/main.js'), /setAttribute\('aria-expanded', isOpen\)/);
  assert.match(read('js/pages.js'), /setAttribute\('aria-expanded', String\(open\)\)/);
});
