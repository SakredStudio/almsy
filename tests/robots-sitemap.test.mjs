// G1-3: robots.txt and sitemap.xml tell a search engine which pages this site has. GitHub Pages publishes this
// folder as it is (.github/workflows/deploy.yml, path "."), so a file is served at its exact name and the two files
// sit beside index.html. They are not part of the app: the service worker must not list them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { APP, listOf } from './stamp-sw.mjs';

const read = (rel) => fs.readFileSync(path.join(APP, rel), 'utf8');
const HOST = 'almsy.sakredstudio.ca'; // README section 7: the custom domain on GitHub Pages
const ORIGIN = `https://${HOST}`;
const locs = () => [...read('sitemap.xml').matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
/** The file GitHub Pages sends for a path: "/" is index.html, anything else is the file of that exact name. */
const fileFor = (pathname) => (pathname === '/' ? 'index.html' : pathname.slice(1));

test('robots.txt and sitemap.xml are in the published folder', () => {
  for (const f of ['robots.txt', 'sitemap.xml']) {
    assert.ok(fs.statSync(path.join(APP, f)).isFile(), `${f} is missing`);
    assert.ok(!read(f).includes('\r'), `${f} has Windows line endings`);
  }
});

test('robots.txt lets every crawler read the whole site and names this host\'s own sitemap', () => {
  const lines = read('robots.txt').split('\n').map((l) => l.trim()).filter(Boolean);
  assert.deepEqual(lines, ['User-agent: *', 'Allow: /', `Sitemap: ${ORIGIN}/sitemap.xml`]);
});

test('every address in sitemap.xml is on this host and is a file the site serves', () => {
  const list = locs();
  assert.ok(list.length >= 1, 'sitemap.xml lists the home page');
  assert.equal(new Set(list).size, list.length, 'an address is listed twice');
  for (const loc of list) {
    assert.ok(loc.startsWith(`${ORIGIN}/`), `${loc} is not on ${HOST}`);
    const u = new URL(loc);
    assert.equal(u.search + u.hash, '', `${loc} carries a query or a hash route`);
    const rel = fileFor(u.pathname);
    assert.ok(fs.existsSync(path.join(APP, rel)) && fs.statSync(path.join(APP, rel)).isFile(), `${loc}: no file ${rel}`);
  }
});

test('sitemap.xml holds the home page at its canonical address and every public page', () => {
  const list = locs();
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(read('index.html'))[1];
  assert.equal(canonical, `${ORIGIN}/`);
  assert.ok(list.includes(canonical), 'the home page is listed at its canonical address');
  const pages = fs.readdirSync(APP).filter((f) => f.endsWith('.html') && f !== 'index.html');
  for (const p of pages) assert.ok(list.includes(`${ORIGIN}/${p}`), `${p} is not in sitemap.xml`);
});

test('the service worker lists neither file', () => {
  const assets = listOf(read('sw.js'));
  for (const f of ['robots.txt', 'sitemap.xml']) {
    assert.ok(!assets.some((a) => a.replace(/^\.?\//, '').split('?')[0] === f), `${f} is on the offline list`);
  }
});
