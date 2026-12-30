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

test('sideways: on a short screen the menu starts below the bar, and turning the phone while it is open keeps the button', () => {
  const css = read('css/style.css'), short = css.slice(css.indexOf('@media (max-height: 480px)')).split('\n}')[0];
  assert.match(short, /\.mobile-nav \{ padding: 6rem 1\.5rem 0;/);
  assert.match(short, /\.mobile-nav-links \{ flex-flow: row wrap;/);
  assert.match(css, /\n\.nav-hamburger\[aria-expanded="true"\] \{ display: flex; \}/);
});
