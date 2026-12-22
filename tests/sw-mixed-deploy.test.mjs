// While a deploy spreads (seen on Green List, 2026-12-21), the host can still answer with old files. The offline
// helper kept that mix until the next release. Now every file is checked against its fingerprint in sw.js before any
// is saved, and nothing is saved while browsing. sw.js runs here with stand-ins; no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { APP, listOf, servedBytes, stamped } from './stamp-sw.mjs';

const SW = fs.readFileSync(path.join(APP, 'sw.js'), 'utf8');
const NAME = /const CACHE_NAME = '([^']+)'/.exec(SW)[1];
const ORIGIN = 'https://app.example.com';
const ASSETS = listOf(SW);
const PROBE = './lib/numbering.js';
const at = (asset) => asset.slice(1);
const keyOf = (r, plain = false) => { const u = new URL(typeof r === 'string' ? r : r.url, `${ORIGIN}/sw.js`); return u.pathname + (plain ? '' : u.search); };
const answer = (body, status = 200) => { const r = new Response(body, { status }); Object.defineProperty(r, 'type', { value: 'basic' }); return r; };
const host = (k) => (ASSETS.includes(`.${k}`) ? answer(servedBytes(`.${k}`)) : answer('not found', 404));
const offline = () => { throw new TypeError('offline'); };
const text = (asset) => servedBytes(asset).toString('utf8');

function worker(network, boxes = new Map()) {
  const on = {}; const state = { waited: 0, skipped: false };
  class Req { constructor(url, init = {}) { this.url = new URL(url, `${ORIGIN}/sw.js`).href; this.cache = init.cache; } }
  const cacheOf = (n) => {
    if (!boxes.has(n)) boxes.set(n, new Map());
    const put = async (r, res) => { boxes.get(n).set(keyOf(r), res); };
    return { put, addAll: async (l) => { for (const r of l) { const res = await network(keyOf(r)); if (!res.ok) throw new TypeError('bad'); await put(r, res); } } };
  };
  const place = new URL(`${ORIGIN}/sw.js`);
  vm.runInNewContext(SW, {
    URL, Response, Uint8Array, Request: Req, crypto: webcrypto, location: place, console,
    setTimeout: (fn, ms) => { state.waited += ms; queueMicrotask(fn); },
    self: { location: place, addEventListener: (t, f) => { on[t] = f; }, skipWaiting: async () => { state.skipped = true; }, clients: { claim() {} } },
    caches: {
      open: async (n) => cacheOf(n), keys: async () => [...boxes.keys()], delete: async (n) => boxes.delete(n),
      match: async (r, o = {}) => {
        for (const [n, m] of boxes) {
          if (o.cacheName && o.cacheName !== n) continue;
          for (const [k, v] of m) if (keyOf(k, o.ignoreSearch) === keyOf(r, o.ignoreSearch)) return v.clone();
        }
        return undefined;
      }
    },
    fetch: async (r) => network(keyOf(r))
  });
  return {
    boxes, state,
    async install() { let p; on.install({ waitUntil: (x) => { p = x; } }); await p; },
    async get(k, mode = 'cors') {
      let a; on.fetch({ request: { method: 'GET', url: ORIGIN + k, mode }, respondWith: (p) => { a = p; }, waitUntil() {} });
      const body = await (await a).text(); await new Promise((r) => setImmediate(r)); return body;
    }
  };
}

test('the fingerprints in sw.js fit the files (if not: node tests/stamp-sw.mjs)', () => {
  assert.equal(stamped(SW), SW, 'run: node tests/stamp-sw.mjs');
});

test('every script the app loads is on the list, so nothing depends on being saved while browsing', () => {
  const need = (rel, from) => assert.ok(ASSETS.includes(rel), `${from} needs ${rel}`);
  for (const m of text('./').matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\.?\/?[^":?#]+\.(?:m?js|css|webmanifest))[?"]/g)) need(`./${m[1].replace(/^\.?\//, '')}`, 'index.html');
  for (const a of ASSETS.filter((x) => /\.m?js$/.test(x) && !x.startsWith('./vendor/'))) {
    for (const m of text(a).matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"?]+\.m?js)['"?]/g)) need(`./${path.posix.join(path.posix.dirname(a.slice(2)), m[1])}`, a);
  }
});

test('a clean install saves the whole app, byte for byte', async () => {
  const w = worker(host); await w.install();
  const box = w.boxes.get(NAME);
  assert.equal(box.size, ASSETS.length);
  for (const [k, r] of box) assert.deepEqual(Buffer.from(await r.clone().arrayBuffer()), servedBytes(`.${k}`), k);
  assert.equal(w.state.skipped, true);
});

test('an old file is asked for again, and only the right one is saved', async () => {
  let n = 0;
  const w = worker((k) => (k === at(PROBE) && ++n < 3 ? answer('export const OLD = 1;') : host(k))); await w.install();
  assert.equal(n, 3);
  assert.equal(await w.boxes.get(NAME).get(at(PROBE)).text(), text(PROBE));
});

test('files that stay old, or come back as the home page, stop the install and leave the version in use alone', async () => {
  for (const wrong of ['export const OLD = 1;', text('./')]) {
    const w = worker((k) => (k === at(PROBE) ? answer(wrong) : host(k)), new Map([['almsy-desk-before', new Map([['/', answer('in use')]])]]));
    await assert.rejects(w.install());
    assert.deepEqual([...w.boxes.keys()], ['almsy-desk-before']);
    assert.equal(w.state.skipped, false);
    assert.ok(w.state.waited >= 60000 && w.state.waited <= 180000, String(w.state.waited));
  }
});

test('nothing is saved while browsing, and offline opens one matching version from any start address', async () => {
  const w = worker(host); await w.install();
  const next = worker(() => answer('from the next version'), w.boxes);
  assert.equal(await next.get('/lib/next.js'), 'from the next version');
  await next.get('/', 'navigate'); await next.get(at(PROBE));
  const off = worker(offline, w.boxes);
  for (const start of ['/', '/?utm_source=x', '/index.html', '/index.html?source=pwa', '/some/other/page']) assert.equal(await off.get(start, 'navigate'), text('./'), start);
  assert.equal(await off.get(at(PROBE)), text(PROBE));
  assert.equal(w.boxes.get(NAME).size, ASSETS.length);
});

test('a script is never taken from another version', async () => {
  const w = worker(host, new Map([['almsy-desk-before', new Map([[at(PROBE), answer('old')]])]]));
  assert.equal(await w.get(at(PROBE)), text(PROBE));
});
