// D17 item 1a (Almsy B1): the PDFs and the ZIP are built first, with the numbers they will get.
// The register is written only when that worked, and a file is handed out only after the register was written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from '../vendor/fflate.esm.js';
import { createAlmsyDb, createMemoryBacking } from '../lib/db.js';
import { SAMPLE_OFFICIAL_CHARITY_PROFILE } from '../lib/org-profile.js';
import { executeGenerationRun } from '../lib/generate-run.js';
import { renderReceiptBatchPdfs } from '../pdf/layout.js';

const donor = (n, extra = {}) => ({
  id: `row-${n}`,
  fullName: `Test Donor${n} Person`,
  addressLine1: `${n} Example St`,
  city: 'Toronto',
  province: 'ON',
  postalCode: 'M4W 1B7',
  amount: `$${10 + n}.00`,
  date: '2026-03-0' + ((n % 9) + 1),
  method: 'Cheque',
  ...extra,
});

async function freshDb(backing = createMemoryBacking()) {
  const db = createAlmsyDb({ backing });
  await db.saveOrgProfile({ ...SAMPLE_OFFICIAL_CHARITY_PROFILE, receiptPrefix: 'TST-2026-', nextSequence: 1 });
  return { db, backing };
}

test('1a: when the PDF step fails nothing is saved, no number is used, and the next run starts at the same number', async () => {
  const { db } = await freshDb();
  const rows = [donor(1), donor(2), donor(3)];

  await assert.rejects(
    () =>
      executeGenerationRun({
        db,
        rows,
        runId: 'RUN-FAIL',
        render: async () => {
          throw new Error('out of memory');
        },
      }),
    (err) => {
      assert.match(err.message, /Nothing was saved/);
      assert.match(err.message, /no receipt numbers were used/i);
      return true;
    }
  );
  assert.equal((await db.getAllRegisterEntries()).length, 0, 'the register is still empty');
  assert.equal((await db.getOrgProfile()).nextSequence, 1, 'the next number did not move');

  const run = await executeGenerationRun({ db, rows, runId: 'RUN-OK' });
  assert.deepEqual(
    run.assignedReceipts.map((r) => r.serialNumber),
    ['TST-2026-00001', 'TST-2026-00002', 'TST-2026-00003']
  );
  const register = await db.getAllRegisterEntries();
  assert.equal(register.length, 3, 'three gifts, three receipts, not six');
});

test('1a: when the ZIP step fails nothing is saved and no number is used', async () => {
  const { db } = await freshDb();
  await assert.rejects(
    () =>
      executeGenerationRun({
        db,
        rows: [donor(1)],
        zip: () => {
          throw new Error('zip failed');
        },
      }),
    /Nothing was saved/
  );
  assert.equal((await db.getAllRegisterEntries()).length, 0);
  assert.equal((await db.getOrgProfile()).nextSequence, 1);
});

test('1a: the files are built before the register is written, and carry the numbers the register then holds', async () => {
  const { db } = await freshDb();
  let registerSizeWhenBuilding = -1;
  let serialsBuilt = [];
  const run = await executeGenerationRun({
    db,
    rows: [donor(1), donor(2)],
    runId: 'RUN-ORDER',
    render: async (models, options) => {
      registerSizeWhenBuilding = (await db.getAllRegisterEntries()).length;
      serialsBuilt = models.map((m) => m.serialNumber);
      return renderReceiptBatchPdfs(models, options);
    },
  });
  assert.equal(registerSizeWhenBuilding, 0, 'nothing was in the register while the PDFs were built');
  const register = (await db.getAllRegisterEntries()).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  assert.deepEqual(serialsBuilt, register.map((e) => e.serialNumber));
  assert.deepEqual(run.individualPdfs.map((p) => p.serialNumber), register.map((e) => e.serialNumber));
  // The register copy inside the ZIP already lists the new receipts.
  const csv = strFromU8(unzipSync(run.zipBytes)['Receipt_Register_2026.csv']);
  assert.ok(csv.includes('TST-2026-00001') && csv.includes('TST-2026-00002'));
  assert.equal(run.nextSequenceAfter, 3);
  assert.equal((await db.getOrgProfile()).nextSequence, 3);
});

test('1a: when the register cannot be written no file is handed out and no number is used', async () => {
  const { db } = await freshDb();
  const broken = {
    ...db,
    appendRegisterEntries: async () => {
      throw new Error('QuotaExceededError');
    },
  };
  let result = null;
  await assert.rejects(
    async () => {
      result = await executeGenerationRun({ db: broken, rows: [donor(1), donor(2)] });
    },
    (err) => {
      assert.match(err.message, /could not be saved/i);
      assert.match(err.message, /No files were handed out/i);
      return true;
    }
  );
  assert.equal(result, null, 'the caller got no ZIP and no PDF');
  assert.equal((await db.getAllRegisterEntries()).length, 0);
  assert.equal((await db.getOrgProfile()).nextSequence, 1);
});

test('1a: a register row that is refused refuses the whole batch (all or nothing)', async () => {
  const { db } = await freshDb();
  await db.appendRegisterEntries([{ serialNumber: 'TST-2026-00002', prefix: 'TST-2026-', sequenceNumber: 2, status: 'ISSUED' }]);
  await assert.rejects(() =>
    db.appendRegisterEntries([
      { serialNumber: 'TST-2026-00001', prefix: 'TST-2026-', sequenceNumber: 1, status: 'ISSUED' },
      { serialNumber: 'TST-2026-00002', prefix: 'TST-2026-', sequenceNumber: 2, status: 'ISSUED' },
    ])
  );
  const serials = (await db.getAllRegisterEntries()).map((e) => e.serialNumber);
  assert.deepEqual(serials, ['TST-2026-00002'], 'the first row of the refused batch was not kept');
});

test('1a: two windows that generate at the same moment never give out the same number', async () => {
  const backing = createMemoryBacking();
  const { db: windowA } = await freshDb(backing);
  const windowB = createAlmsyDb({ backing });

  const settled = await Promise.allSettled([
    executeGenerationRun({ db: windowA, rows: [donor(1), donor(2)], runId: 'RUN-A' }),
    executeGenerationRun({ db: windowB, rows: [donor(3), donor(4)], runId: 'RUN-B' }),
  ]);
  const ok = settled.filter((s) => s.status === 'fulfilled');
  const failed = settled.filter((s) => s.status === 'rejected');
  assert.equal(ok.length, 1, 'one window wins');
  assert.equal(failed.length, 1, 'the other is told and gets no file');
  assert.match(failed[0].reason.message, /another Almsy window/i);
  assert.match(failed[0].reason.message, /Nothing was saved here/i);

  const register = await windowA.getAllRegisterEntries();
  assert.equal(register.length, 2);
  assert.equal(new Set(register.map((e) => e.serialNumber)).size, 2);

  // The window that lost presses Generate again and gets the next free numbers.
  const loser = settled[0].status === 'rejected' ? { db: windowA, rows: [donor(1), donor(2)] } : { db: windowB, rows: [donor(3), donor(4)] };
  const again = await executeGenerationRun({ ...loser, runId: 'RUN-AGAIN' });
  assert.deepEqual(again.assignedReceipts.map((r) => r.serialNumber), ['TST-2026-00003', 'TST-2026-00004']);
  const all = await windowA.getAllRegisterEntries();
  assert.equal(new Set(all.map((e) => e.serialNumber)).size, 4, 'four gifts, four different numbers');
});

test('1a: a second tap on Generate while the first run is going does nothing', async () => {
  const { createRunGate } = await import('../lib/generate-run.js');
  assert.equal(typeof createRunGate, 'function');
  const { db } = await freshDb();
  const gate = createRunGate();
  const rows = [donor(1), donor(2)];
  const [first, second] = await Promise.all([
    gate.run(() => executeGenerationRun({ db, rows, runId: 'RUN-TAP-1' })),
    gate.run(() => executeGenerationRun({ db, rows, runId: 'RUN-TAP-2' })),
  ]);
  assert.equal(first.started, true);
  assert.equal(second.started, false, 'the second tap started nothing');
  assert.equal(second.result, undefined);
  assert.equal((await db.getAllRegisterEntries()).length, 2);
  // After the run is over the gate opens again.
  assert.equal(gate.busy, false);
});

test('1a: register rows written by the version of today stay exactly as they are, and new rows have the same fields', async () => {
  const { db } = await freshDb();
  const rowOfToday = {
    serialNumber: 'TST-2026-00001',
    prefix: 'TST-2026-',
    sequenceNumber: 1,
    donorName: 'Made Up Donor',
    donorAddress: '1 Example St, Toronto, ON M4W 1B7',
    amountCents: 2500,
    amountFormatted: '$25.00',
    giftDateOrYear: '2026-01-15',
    issueDate: '2026-02-01',
    placeOfIssue: 'Toronto, ON',
    receiptType: 'official',
    paymentMethod: 'Cash',
    receiptSnapshot: {
      aggregationMode: 'per-gift',
      giftCount: 1,
      gifts: [{ id: 'row-1', isoDate: '2026-01-15', amountCents: 2500, method: 'Cash' }],
      charityName: 'Sri Ganesha Cultural & Charitable Foundation',
      charityAddress: '2400 Markham Rd, Scarborough, ON M1B 2W6',
      registrationNumber: '842910374RR0001',
      authorizedSignerName: 'Ramesh Subramanian',
      authorizedSignerTitle: 'Honorary Treasurer',
      includeDuplicateStub: false,
    },
    status: 'ISSUED',
    voidReason: '',
    voidedAt: null,
    runId: 'RUN-OLD',
    createdAt: '2026-02-01T10:00:00.000Z',
  };
  await db.appendRegisterEntries([rowOfToday]);
  await db.saveOrgProfile({ nextSequence: 2 });

  const run = await executeGenerationRun({ db, rows: [donor(5)], runId: 'RUN-NEW', issueDate: '2026-02-02' });
  assert.equal(run.assignedReceipts[0].serialNumber, 'TST-2026-00002');
  const register = (await db.getAllRegisterEntries()).sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  assert.deepEqual(register[0], rowOfToday, 'the old row is unchanged');
  assert.deepEqual(Object.keys(register[1]).sort(), Object.keys(rowOfToday).sort(), 'same fields as today');
  assert.deepEqual(Object.keys(register[1].receiptSnapshot).sort(), Object.keys(rowOfToday.receiptSnapshot).sort());
});
