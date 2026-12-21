// D17 item 1a (Almsy B1) on the real screens: what the treasurer sees and can press when a run fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, donorCsv } from './helpers/page.mjs';

const gifts = [
  { name: 'Asha Made Up', date: '2026-01-05', amount: '$50.00' },
  { name: 'Bram Made Up', date: '2026-01-06', amount: '$60.00' },
  { name: 'Chen Made Up', date: '2026-01-07', amount: '$70.00' },
];

async function readyToGenerate(options) {
  const page = await openPage(options);
  await page.click('#btn-load-sample-charity');
  await page.goto('import');
  await page.pickFile('#file-spreadsheet', { name: 'gifts.csv', text: donorCsv(gifts) });
  await page.goto('generate');
  assert.equal(page.find('#btn-run-generate').disabled, false, 'Generate can be pressed');
  return page;
}

const registerRows = (page) => (page.idb.dump().register || []).map(([, row]) => row);

test('1a page: a run whose files cannot be built saves nothing, and pressing Generate again uses the same numbers', async () => {
  const page = await readyToGenerate();
  page.failFetchOnce = /fonts\//; // the PDF step cannot load its fonts this once

  await page.click('#btn-run-generate');
  assert.match(page.text(), /could not be built/);
  assert.match(page.text(), /Nothing was saved to the register and no receipt numbers were used/);
  assert.equal(registerRows(page).length, 0);
  assert.equal(page.find('#btn-dl-zip'), null, 'no download is offered');
  assert.equal(page.downloads.length, 0);
  assert.equal(page.find('#btn-run-generate').disabled, false, 'the treasurer can try again');

  await page.click('#btn-run-generate');
  assert.deepEqual(
    registerRows(page).map((r) => r.serialNumber).sort(),
    ['SGT-2026-00001', 'SGT-2026-00002', 'SGT-2026-00003'],
    'three gifts, three receipts, numbered from 1'
  );
  assert.ok(page.find('#btn-dl-zip'), 'the download is offered now');
});

test('1a page: when the register cannot be written no download is offered and no number is used', async () => {
  const page = await readyToGenerate();
  page.idb.control.failNextCommitOf = 'register'; // as a full disk does: the write is undone

  await page.click('#btn-run-generate');
  assert.match(page.text(), /could not be saved to the register/);
  assert.match(page.text(), /No files were handed out and no receipt numbers were used/);
  assert.equal(page.find('#btn-dl-zip'), null);
  assert.equal(page.find('#btn-dl-combined-pdf'), null);
  assert.equal(registerRows(page).length, 0);
  assert.doesNotMatch(page.text(), /Generation Run Complete/);

  await page.click('#btn-run-generate');
  assert.match(page.text(), /Generation Run Complete/);
  assert.deepEqual(registerRows(page).map((r) => r.serialNumber).sort(), [
    'SGT-2026-00001',
    'SGT-2026-00002',
    'SGT-2026-00003',
  ]);
});

test('1a page: two taps on Generate make one set of receipts', async () => {
  const page = await readyToGenerate();
  const button = page.find('#btn-run-generate');
  // Both taps reach the same button before the screen is drawn again.
  await Promise.all([button.dispatch('click'), button.dispatch('click')]);
  assert.equal(registerRows(page).length, 3, 'three gifts, three receipts');
  assert.match(page.text(), /Generation Run Complete/);
  assert.equal(page.idb.control.commits.register, 1, 'the register was written once');
});

test('1a page: the ZIP that is handed out after the save holds the numbers that are in the register', async () => {
  const page = await readyToGenerate();
  await page.click('#btn-run-generate');
  await page.click('#btn-dl-run-csv');
  const csv = await page.downloadText(-1);
  for (const row of registerRows(page)) assert.ok(csv.includes(row.serialNumber));
  assert.equal(registerRows(page).length, 3);
});
