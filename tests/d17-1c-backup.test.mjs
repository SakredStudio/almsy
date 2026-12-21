// D17 item 1c (Almsy B3): one backup file (profile, register, version, date) and a restore that only adds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlmsyDb, createMemoryBacking } from '../lib/db.js';
import {
  SAMPLE_OFFICIAL_CHARITY_PROFILE,
  exportOrgProfileJson,
  importOrgProfileJson,
} from '../lib/org-profile.js';
import { executeGenerationRun } from '../lib/generate-run.js';
import { voidReceipt } from '../lib/numbering.js';

const backupLib = () => import('../lib/backup.js');

const REAL_PROFILE = {
  ...SAMPLE_OFFICIAL_CHARITY_PROFILE,
  legalName: 'Made Up Temple Society',
  receiptPrefix: 'MUT-2026-',
  nextSequence: 1,
};

const gift = (n, extra = {}) => ({
  id: `row-${n}`,
  fullName: `Donor${n} Made Up`,
  addressLine1: `${n} Example St`,
  city: 'Toronto',
  province: 'ON',
  postalCode: 'M4W 1B7',
  amount: `$${20 + n}.00`,
  date: `2026-01-${String((n % 27) + 1).padStart(2, '0')}`,
  method: 'Cheque',
  ...extra,
});

async function computerWith(profile = REAL_PROFILE) {
  const db = createAlmsyDb({ backing: createMemoryBacking() });
  if (profile) await db.saveOrgProfile(profile);
  return db;
}
const snapshot = async (db) => ({
  profile: await db.getOrgProfile(),
  register: (await db.getAllRegisterEntries()).sort((a, b) => a.sequenceNumber - b.sequenceNumber),
});

test('1c: the story of the review: storage is cleared, the backup is restored, and the numbering does not start again', async () => {
  const { buildBackupJson, parseBackupJson, applyRestore } = await backupLib();
  const january = await computerWith();
  const profileFileOfToday = exportOrgProfileJson(await january.getOrgProfile()); // exported before the run: says next = 1
  await executeGenerationRun({ db: january, rows: [gift(1), gift(2), gift(3)], runId: 'RUN-JAN' });
  const before = await snapshot(january);
  const backupText = buildBackupJson({ orgProfile: before.profile, registerEntries: before.register, now: new Date('2026-01-31T12:00:00Z') });

  const file = JSON.parse(backupText);
  assert.equal(file.schema, 'almsy.backup');
  assert.equal(file.version, 1);
  assert.equal(file.exportedAt, '2026-01-31T12:00:00.000Z');
  assert.equal(file.register.length, 3);
  assert.equal(file.orgProfile.legalName, 'Made Up Temple Society');

  // The browser cleared the storage: a new, empty computer.
  const february = await computerWith(null);
  const result = await applyRestore({ db: february, backup: parseBackupJson(backupText) });
  assert.equal(result.added, 3);
  const after = await snapshot(february);
  assert.deepEqual(after.register, before.register, 'every register row came back with every value unchanged');
  assert.equal(after.profile.legalName, 'Made Up Temple Society');
  assert.equal(after.profile.nextSequence, 4);

  const late = await executeGenerationRun({ db: february, rows: [gift(4)], runId: 'RUN-FEB' });
  assert.equal(late.assignedReceipts[0].serialNumber, 'MUT-2026-00004', 'not MUT-2026-00001 again');

  // The profile file of today still imports, with its values as they are.
  const imported = importOrgProfileJson(profileFileOfToday);
  assert.equal(imported.legalName, 'Made Up Temple Society');
  assert.equal(imported.receiptPrefix, 'MUT-2026-');
  assert.equal(imported.nextSequence, 1);
  assert.equal(imported.registrationNumber, '842910374RR0001');
});

test('1c: a restore never removes or changes a register row, and never lowers the next number', async () => {
  const { buildBackupJson, parseBackupJson, applyRestore, planRestore } = await backupLib();
  const source = await computerWith();
  await executeGenerationRun({ db: source, rows: [gift(1), gift(2), gift(3), gift(4), gift(5)], runId: 'RUN-1' });
  const full = await snapshot(source);
  const backup = parseBackupJson(buildBackupJson({ orgProfile: { ...full.profile, nextSequence: 6 }, registerEntries: full.register }));

  // This computer has the first three receipts, has voided the second, and its next number is far ahead.
  const here = await computerWith({ ...REAL_PROFILE, legalName: 'Made Up Temple Society (typed again)' });
  await here.appendRegisterEntries(full.register.slice(0, 3));
  await voidReceipt(here, 'MUT-2026-00002', 'wrong amount');
  await here.saveOrgProfile({ nextSequence: 500 });
  const before = await snapshot(here);

  const plan = planRestore({ currentProfile: before.profile, currentEntries: before.register, backup });
  assert.equal(plan.ok, true);
  assert.equal(plan.toAdd.length, 2);
  assert.equal(plan.alreadyHere, 3);
  assert.deepEqual(plan.statusDiffers, ['MUT-2026-00002']);
  assert.equal(plan.onThisComputer.receiptCount, 3);
  assert.equal(plan.inFile.receiptCount, 5);
  assert.equal(plan.nextSequenceAfter, 500);

  await applyRestore({ db: here, backup });
  const after = await snapshot(here);
  assert.equal(after.register.length, 5);
  assert.deepEqual(after.register.slice(0, 3), before.register, 'the three rows that were here are untouched');
  assert.equal(after.register[1].status, 'VOID', 'a receipt voided here stays void');
  assert.deepEqual(after.register.slice(3), full.register.slice(3));
  assert.equal(after.profile.nextSequence, 500, 'the next number was not lowered');
  assert.equal(after.profile.legalName, 'Made Up Temple Society (typed again)', 'the profile here was kept');

  // Restoring the same file again adds nothing and changes nothing.
  const again = await applyRestore({ db: here, backup });
  assert.equal(again.added, 0);
  assert.deepEqual(await snapshot(here), after);
});

test('1c: a serial number that exists here with different details refuses the whole file', async () => {
  const { buildBackupJson, parseBackupJson, applyRestore, planRestore } = await backupLib();
  const source = await computerWith();
  await executeGenerationRun({ db: source, rows: [gift(1), gift(2), gift(3)], runId: 'RUN-A' });
  const a = await snapshot(source);
  const backup = parseBackupJson(buildBackupJson({ orgProfile: a.profile, registerEntries: a.register }));

  // On this computer the same numbers were given to other gifts (the numbering had started again).
  const here = await computerWith();
  await executeGenerationRun({ db: here, rows: [gift(7), gift(8)], runId: 'RUN-B' });
  const before = await snapshot(here);

  const plan = planRestore({ currentProfile: before.profile, currentEntries: before.register, backup });
  assert.equal(plan.ok, false);
  assert.deepEqual(plan.conflicts.map((c) => c.serialNumber), ['MUT-2026-00001', 'MUT-2026-00002']);
  assert.ok(plan.conflicts[0].fields.includes('donorName'));

  await assert.rejects(() => applyRestore({ db: here, backup }), /different details[\s\S]*Nothing was changed/);
  assert.deepEqual(await snapshot(here), before, 'not even the third, free number was added');
});

test('1c: files that are not a backup of this or an older version are refused with a plain reason', async () => {
  const { buildBackupJson, parseBackupJson, BACKUP_VERSION } = await backupLib();
  const good = JSON.parse(buildBackupJson({ orgProfile: REAL_PROFILE, registerEntries: [] }));

  assert.throws(() => parseBackupJson(JSON.stringify({ ...good, version: BACKUP_VERSION + 1 })), /newer version of Almsy Desk[\s\S]*Nothing was restored/);
  assert.throws(() => parseBackupJson(''), /empty/);
  assert.throws(() => parseBackupJson('{not json'), /cannot be read/);
  assert.throws(() => parseBackupJson('[]'), /not an Almsy backup/);
  assert.throws(() => parseBackupJson(JSON.stringify({ hello: 1 })), /not an Almsy backup/);
  assert.throws(() => parseBackupJson(exportOrgProfileJson(REAL_PROFILE)), /profile file, not a backup/);
  assert.throws(() => parseBackupJson(JSON.stringify({ ...good, register: 'x' })), /no receipt register/);
  assert.throws(
    () => parseBackupJson(JSON.stringify({ ...good, register: [{ donorName: 'No Serial' }] })),
    /no serial number, donor or amount that can be read/
  );
  const row = { serialNumber: 'MUT-2026-00001', sequenceNumber: 1, donorName: 'Made Up', amountCents: 5000, status: 'ISSUED' };
  assert.throws(() => parseBackupJson(JSON.stringify({ ...good, register: [row, row] })), /more than once/);

  // A backup file is not taken as a profile file either: the register would be left behind.
  assert.throws(() => importOrgProfileJson(JSON.stringify(good)), /Restore from a backup file/);
});

test('1c: register rows in the shape of today, also older rows without a snapshot, come back unchanged', async () => {
  const { buildBackupJson, parseBackupJson, applyRestore } = await backupLib();
  const rowsOfToday = [
    { serialNumber: 'MUT-2026-00001', prefix: 'MUT-2026-', sequenceNumber: 1, donorName: 'Old Row Made Up', amountCents: 10100, status: 'ISSUED', runId: 'run-1', createdAt: '2026-10-23T00:00:00Z' },
    {
      serialNumber: 'MUT-2026-00002', prefix: 'MUT-2026-', sequenceNumber: 2, donorName: 'Newer Row Made Up', donorAddress: '1 Example St, Toronto, ON M4W 1B7',
      amountCents: 2500, amountFormatted: '$25.00', giftDateOrYear: '2026', issueDate: '2026-12-01', placeOfIssue: 'Toronto, ON', receiptType: 'official',
      paymentMethod: 'Cash, Cheque',
      receiptSnapshot: { aggregationMode: 'annual', giftCount: 2, gifts: [{ id: 'row-1', rowIndex: 1, isoDate: '2026-01-15', amountCents: 1000, amountFormatted: '$10.00', method: 'Cash' }, { id: 'row-2', rowIndex: 2, isoDate: '2026-02-15', amountCents: 1500, amountFormatted: '$15.00', method: 'Cheque' }], charityName: 'Made Up Temple Society', charityAddress: '1 Temple Rd', registrationNumber: '842910374RR0001', authorizedSignerName: 'Signer Made Up', authorizedSignerTitle: '', includeDuplicateStub: true },
      status: 'VOID', voidReason: 'Voided in register by treasurer', voidedAt: '2026-12-02T10:00:00.000Z', runId: 'RUN-2', createdAt: '2026-12-01T10:00:00.000Z',
    },
  ];
  const source = await computerWith();
  await source.appendRegisterEntries(rowsOfToday);
  const text = buildBackupJson({ orgProfile: await source.getOrgProfile(), registerEntries: await source.getAllRegisterEntries() });

  const target = await computerWith(null);
  await applyRestore({ db: target, backup: parseBackupJson(text) });
  assert.deepEqual((await snapshot(target)).register, rowsOfToday);
  assert.equal((await target.getOrgProfile()).nextSequence, 3);
});

test('1c: with an imported profile and an empty register the last serial number is asked for, and it only ever raises the next number', async () => {
  const { markProfileImported, getLastSerialQuestion, lastSerialQuestionIsOpen, parseLastSerialAnswer, answerLastSerialQuestion } = await backupLib();
  const db = await computerWith(null);
  await db.saveOrgProfile(importOrgProfileJson(exportOrgProfileJson(REAL_PROFILE))); // file says next = 1
  await markProfileImported(db);
  assert.equal(lastSerialQuestionIsOpen(await getLastSerialQuestion(db), await db.getAllRegisterEntries()), true);

  const profile = await db.getOrgProfile();
  assert.deepEqual(parseLastSerialAnswer('140', profile), { ok: true, sequence: 140 });
  assert.deepEqual(parseLastSerialAnswer(' MUT-2026-00140 ', profile), { ok: true, sequence: 140 });
  assert.deepEqual(parseLastSerialAnswer('mut-2026-00140', profile), { ok: true, sequence: 140 });
  assert.equal(parseLastSerialAnswer('SGT-2026-00140', profile).ok, false);
  assert.equal(parseLastSerialAnswer('', profile).ok, false);
  assert.equal(parseLastSerialAnswer('0', profile).ok, false);
  assert.equal(parseLastSerialAnswer('about 140', profile).ok, false);

  await answerLastSerialQuestion(db, 140);
  assert.equal((await db.getOrgProfile()).nextSequence, 141);
  assert.equal(lastSerialQuestionIsOpen(await getLastSerialQuestion(db), []), false);
  const run = await executeGenerationRun({ db, rows: [gift(1)] });
  assert.equal(run.assignedReceipts[0].serialNumber, 'MUT-2026-00141');

  // A smaller answer never lowers the number; "none" leaves it alone.
  const other = await computerWith({ ...REAL_PROFILE, nextSequence: 300 });
  await answerLastSerialQuestion(other, 20);
  assert.equal((await other.getOrgProfile()).nextSequence, 300);
  await answerLastSerialQuestion(other, null);
  assert.equal((await other.getOrgProfile()).nextSequence, 300);

  // With receipts in the register the question is not asked: the register is counted instead.
  const used = await computerWith();
  await executeGenerationRun({ db: used, rows: [gift(1)] });
  assert.equal(await markProfileImported(used), null);
});

test('1c: a backup with a profile and no receipts restored on an empty computer also leads to the question', async () => {
  const { buildBackupJson, parseBackupJson, applyRestore, getLastSerialQuestion, lastSerialQuestionIsOpen } = await backupLib();
  const text = buildBackupJson({ orgProfile: REAL_PROFILE, registerEntries: [] });
  const db = await computerWith(null);
  const result = await applyRestore({ db, backup: parseBackupJson(text) });
  assert.equal(result.profileFromFile, true);
  assert.equal(lastSerialQuestionIsOpen(await getLastSerialQuestion(db), await db.getAllRegisterEntries()), true);
});

test('1c: the browser is asked once to keep the storage, after a real run, not for a sample profile', async () => {
  const { askToKeepStorageOnce, getStorageAnswer } = await backupLib();
  let calls = 0;
  const storage = { persist: async () => { calls += 1; return true; } };

  const sample = await computerWith(SAMPLE_OFFICIAL_CHARITY_PROFILE);
  assert.equal(await askToKeepStorageOnce({ db: sample, storage, profile: await sample.getOrgProfile() }), null);
  assert.equal(calls, 0, 'a try-out with the sample charity does not use up the question');

  const real = await computerWith();
  const first = await askToKeepStorageOnce({ db: real, storage, profile: await real.getOrgProfile(), now: new Date('2026-01-31T12:00:00Z') });
  assert.deepEqual(first, { askedAt: '2026-01-31T12:00:00.000Z', granted: true });
  const second = await askToKeepStorageOnce({ db: real, storage, profile: await real.getOrgProfile() });
  assert.deepEqual(second, first);
  assert.equal(calls, 1, 'asked once');
  assert.deepEqual(await getStorageAnswer(real), first);

  // A browser that says no, one that throws, and one without the feature.
  const no = await computerWith();
  assert.equal((await askToKeepStorageOnce({ db: no, storage: { persist: async () => false }, profile: REAL_PROFILE })).granted, false);
  const throwing = await computerWith();
  assert.equal((await askToKeepStorageOnce({ db: throwing, storage: { persist: async () => { throw new Error('x'); } }, profile: REAL_PROFILE })).granted, false);
  const none = await computerWith();
  assert.equal(await askToKeepStorageOnce({ db: none, storage: undefined, profile: REAL_PROFILE }), null);
});
