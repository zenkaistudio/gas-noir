// Tests for js/guide.js — scoring and the guide's public files. Run: node --test tests/*.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const { P, weakest } = require('../js/guide.js');

test('the earliest lowest score is the leak, and "not checked" never is', () => {
  assert.deepEqual(P.map(p => p.n), ['Seen', 'Understood', 'Captured', 'Asked', 'Followed up']);
  assert.deepEqual(weakest([2, 1, 0, 1, 0]), { lo: 0, k: 2, none: false, clean: false, tie: true, left: false });
  assert.deepEqual(weakest([3, 1, 2, 2, 2]), { lo: 1, k: 1, none: false, clean: false, tie: false, left: true });
  assert.equal(weakest([2, 2, 2, 2, 2]).clean, true);
  assert.equal(weakest([2, 3, 2, 2, 2]).clean, true);
  assert.equal(weakest([3, 3, 3, 3, 3]).none, true);
});

test('the guide page is kept out of search, and every picture it names exists', () => {
  assert.match(read('free/guide.html'), /name="robots" content="noindex"/);
  assert.doesNotMatch(read('sitemap.xml'), /free\/guide/);
  const named = new Set([...(read('free/index.html') + read('free/guide.html')).matchAll(/\/assets\/guide\/([\w.-]+)/g)].map(m => m[1]));
  P.forEach(p => named.add(p.i + '.jpg'));
  assert.deepEqual([...named].filter(f => !fs.existsSync(path.join(root, 'assets/guide', f))), []);
});
