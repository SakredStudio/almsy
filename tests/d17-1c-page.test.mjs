// D17 item 1c (Almsy B3) on the real screens: the backup offer after a run, a restore that asks first,
// the one-time request to keep the storage, and the question for the last serial number.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, donorCsv } from './helpers/page.mjs';
import { exportOrgProfileJson, SAMPLE_OFFICIAL_CHARITY_PROFILE } from '../lib/org-profile.js';

const gifts = [
  { name: 'Asha Made Up', date: '2026-01-05', amount: '$50.00' },
  { name: 'Bram Made Up', date: '2026-01-06', amount: '$60.00' },
  { name: 'Chen Made Up', date: '2026-01-07', amount: '$70.00' },
];
const registerRows = (page) =>
  (page.idb.dump().register || []).map(([, row]) => row).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
const storedProfile = (page) => (page.idb.dump().settings || []).find(([key]) => key === 'orgProfile')?.[1];

async function importSheet(page, rows, name = 'gifts.csv') {
  await page.goto('import');
  await page.pickFile('#file-spreadsheet', { name, text: donorCsv(rows) });
}

/** A charity of its own (not the sample), with three receipts issued. */
async function charityWithThreeReceipts(options) {
  const page = await openPage(options);
  await page.click('#btn-load-sample-charity');
  await page.setValue('#inp-legalName', 'Made Up Temple Society');
  await page.setValue('#inp-prefix', 'MUT-2026-');
  await page.click('#btn-save-profile');
  await importSheet(page, gifts);
  await page.goto('generate');
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page).length, 3);
  return page;
}

async function downloadBackup(page, selector = '#btn-dl-backup') {
  await page.click(selector);
  const file = page.downloads.at(-1);
  assert.match(file.fileName, /^almsy-backup-MUT-2026-\d{4}-\d{2}-\d{2}\.json$/);
  return page.downloadText(-1);
}

test('1c page: after a run the backup is offered, and the browser is asked once to keep the storage', async () => {
  const page = await charityWithThreeReceipts({ persist: async () => true });
  assert.match(page.text(), /Now save a backup file/);
  assert.equal(page.persistCalls, 1, 'asked after the first real run');
  await page.goto('generate'); // drawn again: the answer came after the results were on the screen
  assert.match(page.text(), /This browser agreed to keep Almsy's data on this device/);

  const text = await downloadBackup(page, '#btn-dl-backup-after-run');
  const file = JSON.parse(text);
  assert.equal(file.schema, 'almsy.backup');
  assert.equal(file.version, 1);
  assert.match(file.exportedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(file.orgProfile.legalName, 'Made Up Temple Society');
  assert.deepEqual(file.register, registerRows(page));

  // A second run does not ask the browser again.
  await importSheet(page, [{ name: 'Dara Made Up', date: '2026-01-09', amount: '$80.00' }]);
  await page.goto('generate');
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page).length, 4);
  assert.equal(page.persistCalls, 1);
});

test('1c page: a try-out with the sample charity does not use up the one request, and a browser that says no is reported', async () => {
  const sample = await openPage({ persist: async () => true });
  await sample.click('#btn-load-sample-charity');
  await importSheet(sample, gifts);
  await sample.goto('generate');
  await sample.click('#btn-run-generate');
  assert.equal(sample.persistCalls, 0);
  assert.match(sample.text(), /Now save a backup file/);

  const refused = await charityWithThreeReceipts({ persist: async () => false });
  assert.equal(refused.persistCalls, 1);
  await refused.goto('generate');
  assert.match(refused.text(), /did not promise to keep Almsy's data/);
});

test('1c page: the storage is cleared; the restore says what is here and what is in the file, asks, and brings every row back unchanged', async () => {
  const before = await charityWithThreeReceipts();
  const rowsBefore = registerRows(before);
  const backupText = await downloadBackup(before);

  before.idb.wipe(); // the browser cleared the site's storage
  const page = await openPage({ idb: before.idb });
  await page.goto('generate');
  assert.equal(registerRows(page).length, 0);

  await page.pickFile('#file-restore-backup', { name: 'almsy-backup.json', text: backupText });
  assert.match(page.text(), /Restore from almsy-backup\.json\? Nothing has been changed yet/);
  assert.match(page.text(), /On this computer now 0 receipts/);
  assert.match(page.text(), /In the backup file 3 receipts \(MUT-2026-00001 to MUT-2026-00003\)/);
  assert.match(page.text(), /A restore will add 3 receipts/);
  assert.match(page.text(), /No receipt on this computer is removed or changed/);
  assert.match(page.text(), /The next receipt number will be 4/);
  assert.match(page.text(), /no organization profile yet, so the one in the file \(Made Up Temple Society\) will be used/);
  assert.equal(registerRows(page).length, 0, 'choosing the file changed nothing');

  await page.click('#btn-restore-apply');
  assert.deepEqual(registerRows(page), rowsBefore, 'every row is back with every value unchanged');
  assert.equal(storedProfile(page).legalName, 'Made Up Temple Society');
  assert.equal(storedProfile(page).nextSequence, 4);
  assert.match(page.text(), /Restored 3 receipts from almsy-backup\.json/);

  // The late receipts of February continue the numbering, once Almsy knows that none came after the backup.
  await importSheet(page, [{ name: 'Dara Made Up', date: '2026-01-20', amount: '$80.00' }]);
  await page.goto('generate');
  assert.match(page.text(), /Were receipts issued after this backup was saved\?/);
  assert.equal(page.find('#btn-run-generate').disabled, true);
  await page.click('#btn-last-serial-none');
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page)[3].serialNumber, 'MUT-2026-00004');
});

test('1c page: Cancel restores nothing; a profile that is here is kept unless the box is ticked', async () => {
  const source = await charityWithThreeReceipts();
  const backupText = await downloadBackup(source);

  const page = await openPage(); // another computer with its own profile and no receipts
  await page.click('#btn-load-sample-charity');
  await page.setValue('#inp-legalName', 'Typed Again Society');
  await page.setValue('#inp-prefix', 'MUT-2026-');
  await page.setValue('#inp-nextSequence', '250');
  await page.click('#btn-save-profile');
  await page.goto('generate');

  await page.pickFile('#file-restore-backup', { name: 'b.json', text: backupText });
  await page.click('#btn-restore-cancel');
  assert.equal(page.find('#restore-panel'), null);
  assert.equal(registerRows(page).length, 0);

  await page.pickFile('#file-restore-backup', { name: 'b.json', text: backupText });
  assert.match(page.text(), /The next receipt number will be 250\s*, never lower than it is now/);
  await page.click('#btn-restore-apply');
  assert.equal(registerRows(page).length, 3);
  assert.equal(storedProfile(page).legalName, 'Typed Again Society', 'the profile on this computer was kept');
  assert.equal(storedProfile(page).nextSequence, 250, 'the next number was not lowered');

  // Choosing the same file again: nothing left to restore unless the profile is to be replaced.
  await page.pickFile('#file-restore-backup', { name: 'b.json', text: backupText });
  assert.equal(page.find('#btn-restore-apply').disabled, true);
  await page.setChecked('#chk-restore-profile', true);
  assert.equal(page.find('#btn-restore-apply').disabled, false);
  await page.click('#btn-restore-apply');
  assert.equal(storedProfile(page).legalName, 'Made Up Temple Society');
  assert.equal(storedProfile(page).nextSequence, 250, 'still not lowered');
  assert.equal(registerRows(page).length, 3);
});

test('1c page: a file whose serial numbers exist here with other details is refused, and nothing is changed', async () => {
  const source = await charityWithThreeReceipts();
  const backupText = await downloadBackup(source);

  // Here the numbering had started again: the same numbers went to other gifts.
  const page = await openPage();
  await page.click('#btn-load-sample-charity');
  await page.setValue('#inp-legalName', 'Made Up Temple Society');
  await page.setValue('#inp-prefix', 'MUT-2026-');
  await page.click('#btn-save-profile');
  await importSheet(page, [
    { name: 'Other One Made Up', date: '2026-02-01', amount: '$10.00' },
    { name: 'Other Two Made Up', date: '2026-02-02', amount: '$11.00' },
  ]);
  await page.goto('generate');
  await page.click('#btn-run-generate');
  const rowsHere = registerRows(page);
  const profileHere = storedProfile(page);

  await page.pickFile('#file-restore-backup', { name: 'january.json', text: backupText });
  assert.match(page.text(), /This file cannot be restored here/);
  assert.match(page.text(), /2 serial numbers already exist on this computer with different details/);
  assert.match(page.text(), /MUT-2026-00001, MUT-2026-00002/);
  assert.equal(page.find('#btn-restore-apply'), null, 'there is nothing to press but Close');
  assert.deepEqual(registerRows(page), rowsHere);
  assert.deepEqual(storedProfile(page), profileHere);
});

test('1c page: a backup from a newer version, a profile file and a damaged file are refused with a reason', async () => {
  const source = await charityWithThreeReceipts();
  const good = JSON.parse(await downloadBackup(source));
  const page = await openPage();
  await page.goto('generate');

  await page.pickFile('#file-restore-backup', { name: 'newer.json', text: JSON.stringify({ ...good, version: 2 }) });
  assert.match(page.text(), /newer\.json was not restored/);
  assert.match(page.text(), /made by a newer version of Almsy Desk/);
  assert.equal(page.find('#btn-restore-apply'), null);

  await page.pickFile('#file-restore-backup', { name: 'profile.json', text: exportOrgProfileJson(SAMPLE_OFFICIAL_CHARITY_PROFILE) });
  assert.match(page.text(), /profile file, not a backup/);

  await page.pickFile('#file-restore-backup', { name: 'cut.json', text: JSON.stringify(good).slice(0, 200) });
  assert.match(page.text(), /cannot be read as an Almsy backup/);
  assert.equal(registerRows(page).length, 0);
});

test('1c page: with a profile from a file of today and no register, the last serial number is asked for before the first run', async () => {
  const profileFileOfToday = exportOrgProfileJson({
    ...SAMPLE_OFFICIAL_CHARITY_PROFILE,
    legalName: 'Made Up Temple Society',
    receiptPrefix: 'MUT-2026-',
    nextSequence: 1, // exported before January's run
  });
  const page = await openPage();
  await page.pickFile('#file-import-profile', { name: 'almsy-org-profile-2026.json', text: profileFileOfToday });
  assert.match(page.text(), /Organization profile imported and saved locally/);
  assert.equal(storedProfile(page).legalName, 'Made Up Temple Society', 'the profile file of today still imports');
  assert.equal(storedProfile(page).registrationNumber, '842910374RR0001');

  await importSheet(page, [{ name: 'Late Giver Made Up', date: '2026-01-25', amount: '$40.00' }]);
  await page.goto('generate');
  assert.match(page.text(), /Has your organization issued receipts before\?/);
  assert.equal(page.find('#btn-run-generate').disabled, true, 'no run before the question is answered');

  await page.setValue('#inp-last-serial', 'SGT-2026-00140');
  await page.click('#btn-last-serial-save');
  assert.match(page.text(), /does not start with your prefix MUT-2026-/);
  assert.equal(page.find('#btn-run-generate').disabled, true);

  await page.setValue('#inp-last-serial', 'MUT-2026-00140');
  await page.click('#btn-last-serial-save');
  assert.match(page.text(), /Numbering continues at MUT-2026-00141/);
  assert.equal(page.find('#last-serial-question'), null);
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page)[0].serialNumber, 'MUT-2026-00141', 'not MUT-2026-00001 again');
});

test('1c page: "No receipts were issued before" lets the first run start at the number in the profile', async () => {
  const page = await openPage();
  await page.pickFile('#file-import-profile', {
    name: 'p.json',
    text: exportOrgProfileJson({ ...SAMPLE_OFFICIAL_CHARITY_PROFILE, legalName: 'New Club Made Up', receiptPrefix: 'NCM-2026-' }),
  });
  await importSheet(page, gifts.slice(0, 1));
  await page.goto('generate');
  await page.click('#btn-last-serial-none');
  assert.equal(page.find('#btn-run-generate').disabled, false);
  await page.click('#btn-run-generate');
  assert.equal(registerRows(page)[0].serialNumber, 'NCM-2026-00001');
});
