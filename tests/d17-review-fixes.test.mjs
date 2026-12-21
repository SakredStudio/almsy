// Found in the review of D17 (2026-12-21), on the real screens: what could still give a donor a second receipt,
// give out a number twice, or keep the files of issued receipts from the treasurer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openPage, donorCsv } from './helpers/page.mjs';
import { exportOrgProfileJson, SAMPLE_OFFICIAL_CHARITY_PROFILE } from '../lib/org-profile.js';
import { parseBackupJson, planRestore } from '../lib/backup.js';

const OWN = { ...SAMPLE_OFFICIAL_CHARITY_PROFILE, legalName: 'Own Made Up Temple', receiptPrefix: 'OWN-2026-', nextSequence: 1 };
const asha = { name: 'Asha Made Up', date: '2026-01-05', amount: '$50.00' };
const bram = { name: 'Bram Made Up', date: '2026-01-06', amount: '$60.00' };
const rows = (page) => (page.idb.dump().register || []).map(([, r]) => r).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
const backupOf = (register, profile = OWN) => JSON.stringify({ schema: 'almsy.backup', version: 1, exportedAt: '2026-12-01T10:00:00.000Z', orgProfile: profile, register });

async function importSheet(page, gifts) {
  await page.goto('import');
  await page.pickFile('#file-spreadsheet', { name: 'gifts.csv', text: donorCsv(gifts) });
}
async function ownPage(options) {
  const page = await openPage(options);
  await page.click('#btn-load-sample-charity');
  await page.setValue('#inp-legalName', OWN.legalName);
  await page.setValue('#inp-prefix', OWN.receiptPrefix);
  await page.click('#btn-save-profile');
  return page;
}
async function run(page, gifts) {
  await importSheet(page, gifts);
  await page.goto('generate');
  await page.click('#btn-run-generate');
}

test('annual mode: a donor written with and without a period gets no second receipt when the file is imported again', async () => {
  const gifts = [{ ...asha, name: 'Asha K. Made Up' }, { ...asha, name: 'Asha K Made Up', date: '2026-02-05', amount: '$25.00' }];
  const page = await openPage();
  await page.goto('profile');
  await page.pickFile('#file-import-profile', { name: 'p.json', text: exportOrgProfileJson({ ...OWN, aggregationMode: 'annual' }) });
  await importSheet(page, gifts);
  await page.goto('validate');
  await page.setChecked('#chk-confirm-annual-merge', true);
  await page.goto('generate');
  await page.click('#btn-last-serial-none');
  await page.click('#btn-run-generate');
  assert.deepEqual(rows(page).map((r) => r.amountCents), [7500]);

  const again = await openPage({ idb: page.idb });
  await importSheet(again, gifts);
  await again.goto('generate');
  assert.match(again.text(), /2 gifts in this file already have a receipt/);
  assert.equal(again.find('#btn-run-generate').disabled, true);
});

test('a try-out with the sample charity does not hide the question for the last serial number', async () => {
  const page = await openPage();
  await page.click('#btn-load-sample-charity');
  await run(page, [asha]);
  await page.goto('profile');
  await page.pickFile('#file-import-profile', { name: 'p.json', text: exportOrgProfileJson(OWN) });
  await importSheet(page, [bram]);
  await page.goto('generate');
  assert.ok(page.find('#last-serial-question'));
  assert.equal(page.find('#btn-run-generate').disabled, true);
  await page.setValue('#inp-last-serial', '140');
  await page.click('#btn-last-serial-save');
  await page.click('#btn-run-generate');
  assert.ok(rows(page).some((r) => r.serialNumber === 'OWN-2026-00141'));
});

test('a storage prompt that nobody answers does not keep the files from the treasurer', async () => {
  const page = await ownPage({ persist: () => new Promise(() => {}) });
  await run(page, [asha]);
  assert.equal(page.persistCalls, 1);
  assert.equal(rows(page).length, 1);
  assert.ok(page.find('#btn-dl-zip'), 'the ZIP is offered while the prompt is open');
});

test('a full disk right after the register was written does not hang the run', async () => {
  const page = await ownPage();
  await importSheet(page, [asha]);
  await page.goto('generate');
  page.idb.control.failNextCommitOf = 'settings';
  await page.click('#btn-run-generate');
  assert.equal(rows(page).length, 1);
  assert.ok(page.find('#btn-dl-zip'));
});

test('a backup row that could never be shown is refused with the whole file', () => {
  const good = { serialNumber: 'OWN-2026-00001', sequenceNumber: 1, donorName: 'Asha Made Up', amountCents: 5000, status: 'ISSUED' };
  assert.equal(parseBackupJson(backupOf([good])).register.length, 1);
  for (const bad of [{ amountCents: undefined }, { amountCents: 10.5 }, { amountCents: '5000' }, { donorName: ' ' }, { status: 'LOST' }]) {
    assert.throws(() => parseBackupJson(backupOf([{ ...good, ...bad }])), /the file is damaged. Nothing was restored/);
  }
});

test('a damaged next number in the file never lowers the one on this computer', () => {
  const backup = parseBackupJson(backupOf([], { ...OWN, nextSequence: 500.5 }));
  assert.equal(planRestore({ currentProfile: { ...OWN, nextSequence: 141 }, currentEntries: [], backup }).nextSequenceAfter, 141);
});

test('after restoring an old backup, numbers issued since then are asked for and not given out again', async () => {
  const page = await ownPage();
  await run(page, [asha]);
  await page.click('#btn-dl-backup');
  const text = await page.downloadText(-1);
  await run(page, [bram]); // OWN-2026-00002, not in the backup
  assert.equal(rows(page).length, 2);

  const fresh = await openPage();
  await fresh.goto('generate');
  await fresh.pickFile('#file-restore-backup', { name: 'b.json', text });
  await fresh.click('#btn-restore-apply');
  await importSheet(fresh, [{ name: 'Chen Made Up', date: '2026-01-07', amount: '$70.00' }]);
  await fresh.goto('generate');
  assert.match(fresh.text(), /Were receipts issued after this backup was saved\?/);
  assert.equal(fresh.find('#btn-run-generate').disabled, true);
  await fresh.setValue('#inp-last-serial', '2');
  await fresh.click('#btn-last-serial-save');
  await fresh.click('#btn-run-generate');
  assert.deepEqual(rows(fresh).map((r) => r.serialNumber), ['OWN-2026-00001', 'OWN-2026-00003']);
});

test("another organization's backup is named, and Cancel adds nothing", async () => {
  let answer = false;
  const page = await ownPage({ confirm: () => answer });
  await run(page, [asha]);
  const other = { ...OWN, legalName: 'Other Made Up Church', registrationNumber: '123456789RR0001', receiptPrefix: 'OTH-' };
  const text = backupOf([{ ...rows(page)[0], serialNumber: 'OTH-00009', prefix: 'OTH-', sequenceNumber: 9 }], other);
  await page.pickFile('#file-restore-backup', { name: 'f.json', text });
  assert.match(page.text(), /This backup belongs to another organization \(Other Made Up Church; this computer is set up for Own Made Up Temple\)/);
  await page.click('#btn-restore-apply');
  assert.match(page.confirms.at(-1), /Other Made Up Church/);
  assert.equal(rows(page).length, 1);
  answer = true;
  await page.click('#btn-restore-apply');
  assert.equal(rows(page).length, 2);
});

test('the offline copy is filled from the server, never from the browser\'s own short-term cache', () => {
  const sw = fs.readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.match(sw, /new Request\(url, \{ cache: 'reload' \}\)/);
});
