// D17 item 1b (Almsy B2) on the real screens: the same gifts cannot be receipted twice after a reload,
// with a restored session or by importing the spreadsheet again.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, donorCsv } from './helpers/page.mjs';

const january = [
  { name: 'Asha Made Up', date: '2026-01-05', amount: '$50.00' },
  { name: 'Bram Made Up', date: '2026-01-06', amount: '$60.00' },
];
const registerRows = (page) =>
  (page.idb.dump().register || []).map(([, row]) => row).sort((a, b) => a.sequenceNumber - b.sequenceNumber);

async function importSheet(page, rows, name = 'gifts.csv') {
  await page.goto('import');
  await page.pickFile('#file-spreadsheet', { name, text: donorCsv(rows) });
}

async function firstRun(options) {
  const page = await openPage(options);
  await page.click('#btn-load-sample-charity');
  await importSheet(page, january);
  await page.click('#btn-save-session'); // "Save this session", as in the review's story
  await page.goto('generate');
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page).length, 2);
  return page;
}

test('1b page: after a reload the saved session comes back, but its gifts are left out and Generate cannot be pressed', async () => {
  const before = await firstRun();
  const page = await openPage({ idb: before.idb }); // the tab was closed and opened again
  await page.goto('generate');

  assert.match(page.text(), /2 gifts in this file already have a receipt in the register/);
  assert.match(page.text(), /SGT-2026-00001/);
  assert.match(page.text(), /SGT-2026-00002/);
  assert.equal(page.find('#btn-run-generate').disabled, true);
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page).length, 2, 'two gifts, still two receipts');
});

test('1b page: importing the same spreadsheet again does not receipt it again; a new gift in it gets its receipt', async () => {
  const before = await firstRun();
  const page = await openPage({ idb: before.idb });
  await importSheet(page, [...january, { name: 'Chen Made Up', date: '2026-02-01', amount: '$70.00' }], 'gifts-february.csv');
  await page.goto('generate');

  assert.match(page.text(), /2 gifts in this file already have a receipt/);
  assert.equal(page.find('#btn-run-generate').disabled, false);
  assert.match(page.html(), /Generate 1 Numbered PDFs/);
  await page.click('#btn-run-generate');

  const rows = registerRows(page);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].donorName, 'Chen Made Up');
  assert.equal(rows[2].serialNumber, 'SGT-2026-00003');
  assert.equal(rows.filter((r) => r.donorName === 'Asha Made Up').length, 1);
});

test('1b page: a gift is included again only after it is ticked and the second question is answered with OK', async () => {
  const before = await firstRun();
  const asked = [];
  let answer = false;
  const page = await openPage({
    idb: before.idb,
    confirm: (message) => {
      asked.push(message);
      return answer;
    },
  });
  await page.goto('generate');

  // Pressing the button without a tick changes nothing and asks nothing.
  await page.click('#btn-include-ticked');
  assert.equal(asked.length, 0);
  assert.equal(page.find('#btn-run-generate').disabled, true);

  // Ticked, but the treasurer says Cancel.
  page.find('[data-include-row="row-1"]').checked = true;
  await page.click('#btn-include-ticked');
  assert.equal(asked.length, 1);
  assert.match(asked[0], /SECOND receipt/);
  assert.match(asked[0], /Asha Made Up, 2026-01-05, \$50\.00: already has SGT-2026-00001/);
  assert.equal(page.find('#btn-run-generate').disabled, true, 'Cancel leaves it out');

  // Ticked and confirmed.
  answer = true;
  page.find('[data-include-row="row-1"]').checked = true;
  await page.click('#btn-include-ticked');
  assert.match(page.text(), /1 will get a second receipt because you confirmed it is a different gift/);
  assert.equal(page.find('#btn-run-generate').disabled, false);
  await page.click('#btn-run-generate');

  const rows = registerRows(page);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.donorName), ['Asha Made Up', 'Bram Made Up', 'Asha Made Up']);
  // The confirmation is used up: nothing is ticked for the next run.
  assert.equal(page.find('#btn-run-generate').disabled, true);
});

test('1b page: a receipt that was voided does not block a new receipt for that gift', async () => {
  const before = await firstRun();
  const page = await openPage({ idb: before.idb });
  await page.goto('generate');
  await page.click('[data-void-serial="SGT-2026-00001"]');
  assert.match(page.text(), /1 gift in this file already has a receipt/);
  assert.equal(page.find('#btn-run-generate').disabled, false);
  await page.click('#btn-run-generate');
  const rows = registerRows(page);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].donorName, 'Asha Made Up');
  assert.equal(rows.filter((r) => r.status === 'ISSUED' && r.donorName === 'Asha Made Up').length, 1);
});

test('1b page: a second window that still shows the old screen cannot receipt the same gifts', async () => {
  // The second window drew its Generate screen before the first one ran.
  const idbPage = await openPage();
  await idbPage.click('#btn-load-sample-charity');
  await importSheet(idbPage, january);
  await idbPage.goto('generate');
  const staleButton = idbPage.find('#btn-run-generate');
  assert.equal(staleButton.disabled, false);

  // Meanwhile the same gifts are receipted elsewhere on the same storage (another window).
  const { createAlmsyDb } = await import('../lib/db.js');
  const { executeGenerationRun } = await import('../lib/generate-run.js');
  const otherWindowDb = createAlmsyDb();
  const rows = january.map((g, i) => ({
    id: `row-${i + 1}`,
    fullName: g.name,
    addressLine1: '1 Example St',
    city: 'Toronto',
    province: 'ON',
    postalCode: 'M4W 1B7',
    date: g.date,
    amount: g.amount,
    method: 'Cheque',
  }));
  await executeGenerationRun({ db: otherWindowDb, rows, runId: 'RUN-OTHER-WINDOW' });
  assert.equal(registerRows(idbPage).length, 2);

  await staleButton.click();
  assert.equal(registerRows(idbPage).length, 2, 'two gifts, two receipts');
  assert.match(idbPage.text(), /already have a receipt in the register/);
  assert.match(idbPage.text(), /Nothing was generated/);
  assert.equal(idbPage.find('#btn-dl-zip'), null);
  assert.equal(idbPage.find('#btn-run-generate').disabled, true, 'the screen now shows the gifts as left out');
});
