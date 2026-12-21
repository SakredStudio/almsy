// D17 item 1b (Almsy B2): before a run the gifts are compared with the register. A gift that already
// has an ISSUED receipt is left out unless the treasurer confirmed that it is a different gift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlmsyDb, createMemoryBacking } from '../lib/db.js';
import { SAMPLE_OFFICIAL_CHARITY_PROFILE } from '../lib/org-profile.js';
import { executeGenerationRun } from '../lib/generate-run.js';
import { voidReceipt } from '../lib/numbering.js';
import { validateRows } from '../lib/validate.js';

const gift = (n, extra = {}) => ({
  id: `row-${n}`,
  fullName: `Donor${n} Made Up`,
  addressLine1: `${n} Example St`,
  city: 'Toronto',
  province: 'ON',
  postalCode: 'M4W 1B7',
  amount: `$${20 + n}.00`,
  date: `2026-02-0${(n % 9) + 1}`,
  method: 'Cheque',
  ...extra,
});

async function freshDb(profile = {}, backing = createMemoryBacking()) {
  const db = createAlmsyDb({ backing });
  await db.saveOrgProfile({ ...SAMPLE_OFFICIAL_CHARITY_PROFILE, receiptPrefix: 'TST-2026-', nextSequence: 1, ...profile });
  return { db, backing };
}
const serialsOf = async (db) => (await db.getAllRegisterEntries()).map((e) => e.serialNumber).sort();
const check = async () => import('../lib/issued-check.js');

test('1b: the same spreadsheet cannot be receipted twice: the second run is refused and says which receipts exist', async () => {
  const { db } = await freshDb();
  const rows = [gift(1), gift(2), gift(3)];
  await executeGenerationRun({ db, rows, runId: 'RUN-1' });

  await assert.rejects(
    () => executeGenerationRun({ db, rows, runId: 'RUN-2' }),
    (err) => {
      assert.equal(err.code, 'ALREADY_RECEIPTED');
      assert.match(err.message, /3 of these gifts already have a receipt/);
      assert.match(err.message, /TST-2026-00001/);
      assert.match(err.message, /Nothing was generated/);
      return true;
    }
  );
  assert.deepEqual(await serialsOf(db), ['TST-2026-00001', 'TST-2026-00002', 'TST-2026-00003']);
  assert.equal((await db.getOrgProfile()).nextSequence, 4);
});

test('1b: it holds after a reload (a new database object on the same storage) and for a re-import with new row ids', async () => {
  const { db, backing } = await freshDb();
  await executeGenerationRun({ db, rows: [gift(1), gift(2)], runId: 'RUN-1' });

  const afterReload = createAlmsyDb({ backing });
  const reimported = [gift(1, { id: 'row-901' }), gift(2, { id: 'row-902' })];
  await assert.rejects(() => executeGenerationRun({ db: afterReload, rows: reimported }), { code: 'ALREADY_RECEIPTED' });
  assert.equal((await afterReload.getAllRegisterEntries()).length, 2);
});

test('1b: gifts that have a receipt are left out, new gifts in the same file get theirs', async () => {
  const { db } = await freshDb();
  await executeGenerationRun({ db, rows: [gift(1), gift(2)], runId: 'RUN-1' });

  const secondFile = [gift(1), gift(2), gift(3), gift(4)];
  const run = await executeGenerationRun({
    db,
    rows: secondFile,
    runId: 'RUN-2',
    alreadyReceipted: { leaveOut: ['row-1', 'row-2'], include: [] },
  });
  assert.equal(run.receiptCount, 2);
  assert.deepEqual(run.assignedReceipts.map((r) => r.donorFullName), ['Donor3 Made Up', 'Donor4 Made Up']);
  assert.deepEqual(run.assignedReceipts.map((r) => r.serialNumber), ['TST-2026-00003', 'TST-2026-00004']);
  assert.equal(run.leftOut.length, 2);
  assert.equal((await db.getAllRegisterEntries()).length, 4);
});

test('1b: case, periods and extra spaces in the donor name do not hide a receipt; another date or amount is another gift', async () => {
  const { compareRowsWithRegister } = await check();
  const { db } = await freshDb();
  await executeGenerationRun({ db, rows: [gift(1, { fullName: 'Priya K. Sharma' })], runId: 'RUN-1' });
  const register = await db.getAllRegisterEntries();

  const rows = validateRows(
    [
      gift(1, { id: 'a', fullName: '  PRIYA   k. sharma ' }),
      gift(1, { id: 'b', fullName: 'Priya K. Sharma', date: '2026-02-09' }),
      gift(1, { id: 'c', fullName: 'Priya K. Sharma', amount: '$99.00' }),
      gift(1, { id: 'd', fullName: 'Priya K Sharma' }), // the annual merge takes these two for one donor, so this list must too
      gift(1, { id: 'e', fullName: 'Priya L. Sharma' }),
    ],
    { taxYear: 2026 }
  ).validRows;
  const result = compareRowsWithRegister(rows, register);
  assert.deepEqual(result.flagged.map((f) => f.rowId), ['a', 'd']);
  assert.deepEqual(result.flagged[0].serials, ['TST-2026-00001']);
});

test('1b: a VOID receipt does not count, so the gift can be receipted again', async () => {
  const { db } = await freshDb();
  const rows = [gift(1)];
  await executeGenerationRun({ db, rows, runId: 'RUN-1' });
  await voidReceipt(db, 'TST-2026-00001', 'wrong address');

  const run = await executeGenerationRun({ db, rows, runId: 'RUN-2' });
  assert.equal(run.assignedReceipts[0].serialNumber, 'TST-2026-00002');
});

test('1b: two real gifts that look the same can be included, but only when the caller says so for that row', async () => {
  const { db } = await freshDb();
  await executeGenerationRun({ db, rows: [gift(1)], runId: 'RUN-1' });

  const run = await executeGenerationRun({
    db,
    rows: [gift(1), gift(2)],
    runId: 'RUN-2',
    alreadyReceipted: { leaveOut: [], include: ['row-1'] },
  });
  assert.equal(run.receiptCount, 2);
  assert.equal(run.includedAgain.length, 1);
  const register = await db.getAllRegisterEntries();
  assert.equal(register.filter((e) => e.donorName === 'Donor1 Made Up').length, 2, 'the confirmed second gift has its own receipt');
});

test('1b: what the screen showed must still be true: a run is refused when the register changed since', async () => {
  const backing = createMemoryBacking();
  const { db: windowA } = await freshDb({}, backing);
  const windowB = createAlmsyDb({ backing });
  const rows = [gift(1), gift(2)];

  // Window B drew its Generate screen while the register was empty: it knows of no receipt.
  await executeGenerationRun({ db: windowA, rows, runId: 'RUN-A' });
  await assert.rejects(
    () => executeGenerationRun({ db: windowB, rows, runId: 'RUN-B', alreadyReceipted: { leaveOut: [], include: [] } }),
    { code: 'ALREADY_RECEIPTED' }
  );
  assert.equal((await windowA.getAllRegisterEntries()).length, 2, 'two gifts, two receipts');

  // The other way round: the screen said "left out", but the receipt was voided in the meantime.
  await voidReceipt(windowA, 'TST-2026-00001', 'made in error');
  await assert.rejects(
    () =>
      executeGenerationRun({
        db: windowB,
        rows: [...rows, gift(3)],
        alreadyReceipted: { leaveOut: ['row-1', 'row-2'], include: [] },
      }),
    (err) => {
      assert.equal(err.code, 'REGISTER_CHANGED');
      assert.match(err.message, /Nothing was generated/);
      return true;
    }
  );
  assert.equal((await windowA.getAllRegisterEntries()).length, 2);
});

test('1b: when every gift already has a receipt the run says so and makes nothing', async () => {
  const { db } = await freshDb();
  const rows = [gift(1)];
  await executeGenerationRun({ db, rows });
  await assert.rejects(
    () => executeGenerationRun({ db, rows, alreadyReceipted: { leaveOut: ['row-1'], include: [] } }),
    /Every gift in this file already has a receipt/
  );
  assert.equal((await db.getAllRegisterEntries()).length, 1);
});

test('1b annual: a gift added to a year that was already receipted is not receipted again with the old gifts', async () => {
  const { db } = await freshDb({ aggregationMode: 'annual' });
  const anna = (n, date, amount) => gift(n, { fullName: 'Anna Made Up', date, amount });
  const january = [anna(1, '2026-01-05', '$100.00'), anna(2, '2026-01-20', '$50.00'), gift(3)];
  const first = await executeGenerationRun({ db, rows: january, runId: 'RUN-JAN' });
  assert.equal(first.receiptCount, 2);
  const annaReceipt = first.assignedReceipts.find((r) => r.donorFullName === 'Anna Made Up');
  assert.equal(annaReceipt.amountCents, 15000);

  // In December the sheet has one more gift from Anna.
  const december = [...january, anna(4, '2026-12-01', '$25.00')];
  await assert.rejects(() => executeGenerationRun({ db, rows: december }), { code: 'ALREADY_RECEIPTED' });

  const { compareRowsWithRegister } = await check();
  const valid = validateRows(december, { taxYear: 2026 }).validRows;
  const result = compareRowsWithRegister(valid, await db.getAllRegisterEntries());
  assert.deepEqual(result.flagged.map((f) => f.rowId).sort(), ['row-1', 'row-2', 'row-3']);
  assert.deepEqual(result.flagged.find((f) => f.rowId === 'row-1').serials, [annaReceipt.serialNumber]);

  const second = await executeGenerationRun({
    db,
    rows: december,
    runId: 'RUN-DEC',
    alreadyReceipted: { leaveOut: ['row-1', 'row-2', 'row-3'], include: [] },
  });
  assert.equal(second.receiptCount, 1);
  assert.equal(second.assignedReceipts[0].donorFullName, 'Anna Made Up');
  assert.equal(second.assignedReceipts[0].amountCents, 2500, 'only the new gift, not the year total again');
  assert.equal(second.assignedReceipts[0].giftCount, 1);

  const annaTotal = (await db.getAllRegisterEntries())
    .filter((e) => e.donorName === 'Anna Made Up' && e.status === 'ISSUED')
    .reduce((sum, e) => sum + e.amountCents, 0);
  assert.equal(annaTotal, 17500, 'receipted total equals the gifts: 100 + 50 + 25');
});

test('1b: a gift on a year receipt is found from a one-receipt-per-gift file too', async () => {
  const { db } = await freshDb({ aggregationMode: 'annual' });
  const rows = [
    gift(1, { fullName: 'Anna Made Up', date: '2026-01-05', amount: '$100.00' }),
    gift(2, { fullName: 'Anna Made Up', date: '2026-01-20', amount: '$50.00' }),
  ];
  await executeGenerationRun({ db, rows });
  await db.saveOrgProfile({ aggregationMode: 'per-gift' });
  await assert.rejects(() => executeGenerationRun({ db, rows: [rows[1]] }), { code: 'ALREADY_RECEIPTED' });
});

test('1b: register rows of older shapes are compared as far as they can be, and the rest is named', async () => {
  const { compareRowsWithRegister } = await check();
  const register = [
    // one receipt per gift, written without a snapshot
    { serialNumber: 'OLD-00001', sequenceNumber: 1, donorName: 'Bela Made Up', amountCents: 4000, giftDateOrYear: '2026-03-03', status: 'ISSUED' },
    // one receipt for the whole year, its gift list was not saved
    { serialNumber: 'OLD-00002', sequenceNumber: 2, donorName: 'Cara Made Up', amountCents: 30000, giftDateOrYear: '2026', status: 'ISSUED' },
    // nothing to compare with
    { serialNumber: 'OLD-00003', sequenceNumber: 3, donorName: 'Dev Made Up', status: 'ISSUED' },
    { serialNumber: 'OLD-00004', sequenceNumber: 4, donorName: '', amountCents: 500, giftDateOrYear: '2026-01-01', status: 'ISSUED' },
    // void: never counts
    { serialNumber: 'OLD-00005', sequenceNumber: 5, donorName: 'Eli Made Up', amountCents: 700, giftDateOrYear: '2026-04-04', status: 'VOID' },
  ];
  const rows = validateRows(
    [
      gift(1, { id: 'bela', fullName: 'bela made up', date: '2026-03-03', amount: '$40.00' }),
      gift(2, { id: 'cara', fullName: 'Cara Made Up', date: '2026-06-06', amount: '$10.00' }),
      gift(3, { id: 'dev', fullName: 'Dev Made Up', date: '2026-05-05', amount: '$5.00' }),
      gift(4, { id: 'eli', fullName: 'Eli Made Up', date: '2026-04-04', amount: '$7.00' }),
    ],
    { taxYear: 2026 }
  ).validRows;

  const result = compareRowsWithRegister(rows, register);
  assert.deepEqual(result.flagged.map((f) => [f.rowId, f.how, f.serials.join()]), [
    ['bela', 'gift', 'OLD-00001'],
    ['cara', 'year', 'OLD-00002'],
  ]);
  assert.deepEqual(result.yearOnlySerials, ['OLD-00002']);
  assert.deepEqual(result.notComparedSerials, ['OLD-00003', 'OLD-00004']);
});
