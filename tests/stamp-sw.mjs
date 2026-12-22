// Writes the SHA-256 of every file on the offline list into sw.js. Run it after ANY change to the app's files:
//   node tests/stamp-sw.mjs
// sw-mixed-deploy.test.mjs fails when the fingerprints are out of date: a phone would then refuse the new version.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK = /const SHA256 = \{[\s\S]*?\n\};/;

export const listOf = (sw) => [...sw.match(/const APP_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

/** The bytes the web host sends: Git publishes text files with \n line endings. */
export function servedBytes(asset) {
  const rel = asset === './' ? 'index.html' : asset;
  const raw = fs.readFileSync(path.join(APP, rel));
  if (/\.(png|jpe?g|webp|woff2?|ttf|xlsx)$/.test(rel)) return raw;
  return Buffer.from(raw.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
}
const sha256 = (asset) => crypto.createHash('sha256').update(servedBytes(asset)).digest('hex');

export function stamped(sw) {
  if (!BLOCK.test(sw)) throw new Error('sw.js has no SHA256 block');
  const nl = sw.includes('\r\n') ? '\r\n' : '\n';
  const lines = listOf(sw).map((a) => `  '${a}': '${sha256(a)}'`);
  return sw.replace(BLOCK, () => `const SHA256 = {${nl}${lines.join(`,${nl}`)}${nl}};`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const f = path.join(APP, 'sw.js');
  const before = fs.readFileSync(f, 'utf8');
  const after = stamped(before);
  if (after !== before) fs.writeFileSync(f, after);
  console.log(after === before ? 'sw.js: fingerprints already up to date' : 'sw.js: fingerprints written');
}
