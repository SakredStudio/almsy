const CACHE_NAME = 'almsy-desk-v16'; // v16 = 2026-12-21 a version is saved offline only when every file matches its fingerprint (SHA256 below); pulse.js and ios-hint.js joined the list. v15 = 2026-12-21 D17: build before save, register check, backup and restore (new lib/issued-check.js, lib/backup.js). v13 = 2026-11-26 SheetJS 0.18.5 -> 0.20.3 (security advisories)

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './pulse.js',
  './ios-hint.js',
  './manifest.webmanifest',
  './fonts/fonts.css',
  './fonts/IBMPlexSerif-Regular.ttf',
  './fonts/IBMPlexSerif-SemiBold.ttf',
  './fonts/IBMPlexSerif-Bold.ttf',
  './fonts/IBMPlexSans-Regular.ttf',
  './fonts/IBMPlexSans-Medium.ttf',
  './fonts/IBMPlexSans-SemiBold.ttf',
  './fonts/IBMPlexSans-Bold.ttf',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './lib/cra-text.js',
  './lib/money.js',
  './lib/validate.js',
  './lib/db.js',
  './lib/org-profile.js',
  './lib/parse.js',
  './lib/mapping.js',
  './lib/aggregate.js',
  './lib/numbering.js',
  './lib/receipt-model.js',
  './lib/generate-run.js',
  './lib/issued-check.js',
  './lib/backup.js',
  './lib/supported-plan.js',
  './lib/find.js',
  './pdf/layout.js',
  './fixtures/sample-140.csv',
  './fixtures/messy.csv',
  './fixtures/sample.xlsx',
  './vendor/pdf-lib.esm.js',
  './vendor/fontkit.esm.js',
  './vendor/fflate.esm.js',
  './vendor/xlsx.mjs',
];

// Written by tests/stamp-sw.mjs. Run `node tests/stamp-sw.mjs` after any change to the app's files.
const SHA256 = {
  './': '027a5237de3df8900f897e64e5819028775e8c66a6b90ecbfaf41e32add027c7',
  './index.html': '027a5237de3df8900f897e64e5819028775e8c66a6b90ecbfaf41e32add027c7',
  './styles.css': '30df8930f180aab982499c70d91d0c067752c2e8f51f9bd8810852d45e878a16',
  './app.js': '39427cc9f4624b541e268077247de9327f3e033e7b27508f275f1fd8928bc1c1',
  './pulse.js': '375c0ddab0c8baf30042822cf7f0205bf67bc4a0055ed51dcc0f3ecf933a98db',
  './ios-hint.js': '592498f323dc43b593927504cf613b802f9eee28e294443c725db93607188127',
  './manifest.webmanifest': 'e23de788587f8b3ca9c3ccd948b3c0c789314a42d457cfb6d2e9569630666f41',
  './fonts/fonts.css': 'a992314c6911fc35f384c0e85b60a211ebb3e62114e4035ee87d96bbcf43d515',
  './fonts/IBMPlexSerif-Regular.ttf': 'f465fe7b08b7668e2255d26bb85fdd56cfdd5fc86e1f8fd73f48254e3c287a49',
  './fonts/IBMPlexSerif-SemiBold.ttf': '78c5faaa994ab0510157dc69d1683d05af4918af1b310e2abe9743eafd8d5836',
  './fonts/IBMPlexSerif-Bold.ttf': 'dd85783f5591eec5a12f3ead6c2a4885099b53f43f2533bc1d71d8450cd01b41',
  './fonts/IBMPlexSans-Regular.ttf': '6dbe082463cf749cfa057d45c3048c90f4df031496498e5b5bdfd0b6babb9d16',
  './fonts/IBMPlexSans-Medium.ttf': '6f7a8c4219e021ff7c9131bc5f1f7af97bcd1436a59578d444a8cb92e9791742',
  './fonts/IBMPlexSans-SemiBold.ttf': '5311c66fd6d04ae45671236f7eae667b671c06c1dc7e88d52c206e5fadd0fb21',
  './fonts/IBMPlexSans-Bold.ttf': 'e129a20e8ff7c907ffd07124b573e88c323b7b18afc934d4aa539a3e0f2fe100',
  './icons/icon-192.png': 'b5ff5a3aacb63aef94b6bf3fa8835e6412da503a124b04f23178c2ca6c579e85',
  './icons/icon-512.png': 'fa0670cfde366a073d789ca6ebc342198287913ffe296336b82e24758cfc1cb5',
  './icons/icon-maskable-512.png': '209c54f7f6ee74de4d68c539ef9cb172e517d2487c87a63ff2dcb7fc42aa5b86',
  './lib/cra-text.js': '82dc818ab6be5d841ee81586ce9018b4bf5aa6743c2a137aa4bd2efc726ca43b',
  './lib/money.js': '8302d52af4b48654ac971300e8390dc97488424085d4ae30f9f47128d25a3942',
  './lib/validate.js': '0eae2c7a14166d5f2c837d60dfdbb1c2b4a27b7fae812b1e7c1b6508d08e2cd7',
  './lib/db.js': '8c6dd372659e9f3cceb075d384d007ff9641a2b5de4e8a0628c380734e55e042',
  './lib/org-profile.js': 'c7864e8e43ffa3698e7ef1a7692076c815dd7e6b55f1d4e390c9637371d9cff5',
  './lib/parse.js': '9b5166e7124fd2b5679f00a5a071826dc5166436362a1286fa230fa8094c63c2',
  './lib/mapping.js': '7725cd1c3ba89af8ebb8557db162188ab2f3ed3adf08c5241fd0614eaa43981c',
  './lib/aggregate.js': '55fd3bf99d54204dadb31e99656ee4bc1d2731b3a24b613ada3d421da282ca7c',
  './lib/numbering.js': 'dc88f9eb258dbf67039d124ebe285669d21c5a81d637476afc810979f8f6f015',
  './lib/receipt-model.js': '88f969eda8296d7beb1ff92fd1418011598cc3e21b9edaba68f73a629d1725b1',
  './lib/generate-run.js': '6ebed10e8b728b6f52baee711138e4d9444a490f5176f04af0f89574b5d974cf',
  './lib/issued-check.js': '4d85217efebab6f404511cb3e2a0564b6dd5ce576b14a39af4b115cc0569d3d6',
  './lib/backup.js': '0f0a52a991c54130bbe560f7e0b8d901a18e6333ecf87e4a5462c3d0d5c31519',
  './lib/supported-plan.js': '197135b340969d7f4b4a18c926a69c000cbed97b7b645d4af8ceaeaa8e926257',
  './lib/find.js': '501a7c5ec9df6e49fb9b52b833e6e23a71ca529206e9d6afeb1fbd39f201a5f9',
  './pdf/layout.js': '7a76fd3e1328c1ad07197a994b3ba525fff708d34576bf6ec60ae7bbbb83bb8a',
  './fixtures/sample-140.csv': '163ea1bc3eca2c99a2fa8252200b8b6ab44295c31deffbe49db36634f2db2fba',
  './fixtures/messy.csv': '75c5ee25cc845aaf845fa44cfca9fda00cdc1dc9e6df1168221d74ee3ebca69c',
  './fixtures/sample.xlsx': '197d3debabed991836bede2db975113a97637176ad555b54cc0097ab86f26973',
  './vendor/pdf-lib.esm.js': 'b620eba9372ffafa4f38ddbc4413c004e51e129de13e2ca6552a1ded5e85ae66',
  './vendor/fontkit.esm.js': '2d0a0da12480f248b42265ec2ea0fca80904ea3d8f29da5cae5b1ed6fc8bf2ec',
  './vendor/fflate.esm.js': '8cc1f687e0159e977addb6b85e274dbd11e622cf151f4fcb7b85d49622ea43e7',
  './vendor/xlsx.mjs': '1a0fb062ee9781b13f6687371b202aaefc53b6ce55b530c027e01f9c087b77db'
};

// While a deploy spreads, the host can still answer with old files (seen on another app, 2026-12-21), and an old
// file next to a new one can stop the app from starting. So every file is checked before any is saved, and
// nothing else is ever saved: this store holds one complete, matching version, or does not exist.
const RETRY_AFTER_MS = [2000, 5000, 10000, 20000, 30000];

async function isThisBuild(res, sha256) {
  if (!res || !res.ok || res.redirected) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await res.clone().arrayBuffer()));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('') === sha256;
}

async function saveThisBuild() {
  const checked = new Map();
  let left = APP_SHELL_ASSETS;
  for (let round = 0; ; round += 1) {
    await Promise.all(left.map(async (url) => {
      try {
        // cache: 'reload' = straight from the host, never from the browser's own short-term cache.
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (await isThisBuild(res, SHA256[url])) checked.set(url, res);
      } catch { /* asked again in the next round */ }
    }));
    left = left.filter((url) => !checked.has(url));
    if (left.length === 0) break;
    // Not installed: the version in use stays, and the browser tries again on a later visit.
    if (round >= RETRY_AFTER_MS.length) throw new Error(`not this build yet: ${left.join(', ')}`);
    await new Promise((r) => { setTimeout(r, RETRY_AFTER_MS[round]); });
  }
  const cache = await caches.open(CACHE_NAME);
  await Promise.all([...checked].map(([url, res]) => cache.put(url, res)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(saveThisBuild().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

const saved = (request, ignoreSearch = false) => caches.match(request, { cacheName: CACHE_NAME, ignoreSearch });

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  // Only handle same-origin requests; let the browser deal with anything else.
  if (new URL(request.url).origin !== self.location.origin) return;
  const isNavigation = request.mode === 'navigate';

  event.respondWith(
    saved(request, isNavigation)
      .then((hit) => hit || fetch(request))
      .catch(async () => {
        // Network failed (offline, TLS, DNS) and nothing saved for this exact URL:
        // navigations fall back to the saved app shell so the app never hangs on the splash.
        const shell = isNavigation ? await saved('./index.html') : null;
        return shell || new Response('Almsy Desk is offline and this file is not saved.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
  );
});
