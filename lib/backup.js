/**
 * Almsy Desk — one backup file for the profile and the receipt register, and a careful restore
 * (D17 1c, review finding B3).
 *
 * The register lives only in this browser's storage. A browser can clear it, and a new treasurer may
 * simply be on another computer. Then the numbering would start again and repeat numbers that were
 * already sent to donors. The backup file is the copy outside the browser.
 *
 * A restore only ever ADDS:
 *  - it never removes or changes a register row that is on this computer,
 *  - it never lowers the next receipt number,
 *  - it refuses, as a whole, a file in which a serial number that exists here has different details,
 *  - it refuses a file written by a newer version of Almsy.
 */

import {
  SAMPLE_OFFICIAL_CHARITY_PROFILE,
  SAMPLE_ACKNOWLEDGEMENT_CLUB_PROFILE,
  importOrgProfileJson,
} from './org-profile.js';

export const BACKUP_SCHEMA = 'almsy.backup';
export const BACKUP_VERSION = 1;

const STORAGE_SETTING = 'storagePersist';
const LAST_SERIAL_SETTING = 'lastSerialQuestion';

function clone(val) {
  return val === undefined || val === null ? val : JSON.parse(JSON.stringify(val));
}

function bySequence(a, b) {
  return (Number(a.sequenceNumber) || 0) - (Number(b.sequenceNumber) || 0);
}

/** The backup file's text: profile, register, a version number and the date. Rows are copied as they are. */
export function buildBackupJson({ orgProfile, registerEntries = [], now = new Date() } = {}) {
  return JSON.stringify(
    {
      schema: BACKUP_SCHEMA,
      version: BACKUP_VERSION,
      app: 'Almsy Desk',
      exportedAt: now.toISOString(),
      orgProfile: clone(orgProfile) || null,
      register: clone(registerEntries).sort(bySequence),
    },
    null,
    2
  );
}

export function backupFileName(orgProfile = {}, now = new Date()) {
  const prefix = String(orgProfile.receiptPrefix || 'almsy')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `almsy-backup-${prefix || 'almsy'}-${now.toISOString().slice(0, 10)}.json`;
}

/**
 * Read a backup file. Throws an Error whose message is written for the treasurer.
 * @param {string} text
 * @returns {{ version: number, exportedAt: string, orgProfile: object|null, register: Array<object> }}
 */
export function parseBackupJson(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('This file is empty. Nothing was restored.');
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('This file cannot be read as an Almsy backup. Nothing was restored.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('This file is not an Almsy backup. Nothing was restored.');
  }
  if (parsed.schema === 'almsy.orgProfile.v1') {
    throw new Error(
      'This is a profile file, not a backup: it holds no receipts. Use "Import Profile JSON" on the Organization Profile screen for it. Nothing was restored.'
    );
  }
  if (parsed.schema !== BACKUP_SCHEMA || !Number.isInteger(parsed.version) || parsed.version < 1) {
    throw new Error('This file is not an Almsy backup. Nothing was restored.');
  }
  if (parsed.version > BACKUP_VERSION) {
    throw new Error(
      `This backup was made by a newer version of Almsy Desk (file version ${parsed.version}, this copy reads up to version ${BACKUP_VERSION}). Nothing was restored. Reload Almsy while you are online to get the newest version, then restore again.`
    );
  }
  if (!Array.isArray(parsed.register)) {
    throw new Error('This backup has no receipt register in it. Nothing was restored.');
  }
  const seen = new Set();
  let unreadable = 0;
  let repeated = 0;
  for (const row of parsed.register) {
    const ok =
      row &&
      typeof row === 'object' &&
      !Array.isArray(row) &&
      typeof row.serialNumber === 'string' &&
      row.serialNumber.trim() !== '' &&
      Number.isInteger(row.sequenceNumber) &&
      row.sequenceNumber >= 1 &&
      // The Generate screen, the reprint and the gift check need these. A row without them could never
      // be shown, nor removed again, so the file is refused as a whole.
      Number.isInteger(row.amountCents) &&
      row.amountCents > 0 &&
      String(row.donorName ?? '').trim() !== '' &&
      (row.status === undefined || row.status === 'ISSUED' || row.status === 'VOID');
    if (!ok) {
      unreadable += 1;
      continue;
    }
    if (seen.has(row.serialNumber)) repeated += 1;
    seen.add(row.serialNumber);
  }
  if (unreadable > 0) {
    throw new Error(
      `${unreadable} receipt${unreadable === 1 ? '' : 's'} in this backup ${unreadable === 1 ? 'has' : 'have'} no serial number, donor or amount that can be read, so the file is damaged. Nothing was restored.`
    );
  }
  if (repeated > 0) {
    throw new Error(
      `This backup holds the same serial number more than once (${repeated} time${repeated === 1 ? '' : 's'}), so the file is damaged. Nothing was restored.`
    );
  }
  const orgProfile =
    parsed.orgProfile && typeof parsed.orgProfile === 'object' && !Array.isArray(parsed.orgProfile)
      ? clone(parsed.orgProfile)
      : null;
  return {
    version: parsed.version,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
    orgProfile,
    register: clone(parsed.register),
  };
}

/** The next number a profile says, as a whole number of 1 or more (1 when it is missing or damaged). */
function nextNumberOf(profile) {
  const n = Number(profile && profile.nextSequence);
  return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

function summarize(profile, entries) {
  const sorted = [...entries].sort(bySequence);
  return {
    organization: String((profile && profile.legalName) || '').trim(),
    prefix: String((profile && profile.receiptPrefix) || '').trim(),
    nextSequence: nextNumberOf(profile),
    receiptCount: sorted.length,
    issuedCount: sorted.filter((e) => e.status !== 'VOID').length,
    voidCount: sorted.filter((e) => e.status === 'VOID').length,
    firstSerial: sorted.length ? sorted[0].serialNumber : '',
    lastSerial: sorted.length ? sorted[sorted.length - 1].serialNumber : '',
  };
}

function inSeries(prefix, entry) {
  return !prefix || entry.prefix === prefix || String(entry.serialNumber).startsWith(prefix);
}

function highestSequenceFor(prefix, entries) {
  let max = 0;
  for (const e of entries) {
    if (inSeries(prefix, e)) {
      const seq = Number(e.sequenceNumber || 0);
      if (seq > max) max = seq;
    }
  }
  return max;
}

// What makes a receipt this receipt. A difference in one of these means the two rows are not the same
// receipt, and the file is refused. A value that one side does not have is not a difference.
const IDENTITY_FIELDS = ['donorName', 'amountCents', 'giftDateOrYear', 'issueDate', 'receiptType', 'sequenceNumber'];

function differingFields(here, inFile) {
  const out = [];
  for (const field of IDENTITY_FIELDS) {
    const a = here[field];
    const b = inFile[field];
    if (a === undefined || a === null || a === '' || b === undefined || b === null || b === '') continue;
    if (String(a) !== String(b)) out.push(field);
  }
  return out;
}

/** True when this computer has no organization profile of its own yet. */
export function isBlankProfile(profile) {
  return !profile || !String(profile.legalName || '').trim();
}

/** True when both profiles name an organization and they are not the same one: the CRA numbers differ, or,
 *  when one side has no CRA number, the names differ. The receipts of another organization could never be
 *  taken out of this register again, so the screen asks first. */
export function isOtherOrganization(here, inFile) {
  if (isBlankProfile(here) || isBlankProfile(inFile)) return false;
  const cra = (p) => String(p.registrationNumber || '').replace(/\s+/g, '').toUpperCase();
  if (cra(here) && cra(inFile)) return cra(here) !== cra(inFile);
  const name = (p) => String(p.legalName).toLowerCase().replace(/\s+/g, ' ').trim();
  return name(here) !== name(inFile);
}

/** The two sample profiles that the "Load Sample" buttons write. A run with one of them is a try-out. */
export function isSampleProfile(profile) {
  const name = String((profile && profile.legalName) || '').trim();
  return (
    name === SAMPLE_OFFICIAL_CHARITY_PROFILE.legalName || name === SAMPLE_ACKNOWLEDGEMENT_CLUB_PROFILE.legalName
  );
}

/**
 * Work out what a restore would do, without changing anything. The screen shows this and asks.
 *
 * @param {{ currentProfile: object, currentEntries: Array<object>, backup: ReturnType<typeof parseBackupJson>, replaceProfile?: boolean }} params
 */
export function planRestore({ currentProfile, currentEntries = [], backup, replaceProfile = false }) {
  const here = new Map(currentEntries.map((e) => [e.serialNumber, e]));
  const toAdd = [];
  const conflicts = [];
  const statusDiffers = [];
  let alreadyHere = 0;

  for (const row of backup.register) {
    const existing = here.get(row.serialNumber);
    if (!existing) {
      toAdd.push(row);
      continue;
    }
    const fields = differingFields(existing, row);
    if (fields.length > 0) {
      conflicts.push({ serialNumber: row.serialNumber, fields });
      continue;
    }
    alreadyHere += 1;
    if ((existing.status || 'ISSUED') !== (row.status || 'ISSUED')) statusDiffers.push(row.serialNumber);
  }

  const profileBlankHere = isBlankProfile(currentProfile);
  const fileHasProfile = !isBlankProfile(backup.orgProfile);
  const useFileProfile = fileHasProfile && (profileBlankHere || replaceProfile);
  const profileAfter = useFileProfile ? backup.orgProfile : currentProfile;
  const prefixAfter = String((profileAfter && profileAfter.receiptPrefix) || '').trim();
  const prefixHere = String((currentProfile && currentProfile.receiptPrefix) || '').trim();
  const prefixInFile = String((backup.orgProfile && backup.orgProfile.receiptPrefix) || '').trim();

  // Never lower the next number: the highest of what this computer says, what the file says (each
  // only when it counts the same series, that is the same prefix) and one past the highest receipt.
  const allEntries = [...currentEntries, ...toAdd];
  let nextSequenceAfter = highestSequenceFor(prefixAfter, allEntries) + 1;
  if (prefixHere === prefixAfter) {
    nextSequenceAfter = Math.max(nextSequenceAfter, nextNumberOf(currentProfile));
  }
  if (prefixInFile === prefixAfter) {
    nextSequenceAfter = Math.max(nextSequenceAfter, nextNumberOf(backup.orgProfile));
  }

  return {
    ok: conflicts.length === 0,
    onThisComputer: summarize(currentProfile, currentEntries),
    inFile: { ...summarize(backup.orgProfile, backup.register), exportedAt: backup.exportedAt },
    toAdd,
    alreadyHere,
    statusDiffers,
    conflicts,
    profileBlankHere,
    fileHasProfile,
    otherOrganization: isOtherOrganization(currentProfile, backup.orgProfile),
    useFileProfile,
    nextSequenceAfter,
    changesSomething:
      conflicts.length === 0 &&
      (toAdd.length > 0 ||
        useFileProfile ||
        (prefixHere === prefixAfter && nextSequenceAfter > nextNumberOf(currentProfile))),
  };
}

/**
 * Do the restore that planRestore described. Reads the register again first, so a plan made from a
 * screen that is no longer true is not applied.
 *
 * @param {{ db: object, backup: ReturnType<typeof parseBackupJson>, replaceProfile?: boolean }} params
 * @returns {Promise<{ added: number, alreadyHere: number, nextSequence: number, profileFromFile: boolean, statusDiffers: string[] }>}
 */
export async function applyRestore({ db, backup, replaceProfile = false }) {
  const currentProfile = await db.getOrgProfile();
  const currentEntries = await db.getAllRegisterEntries();
  const plan = planRestore({ currentProfile, currentEntries, backup, replaceProfile });
  if (!plan.ok) {
    throw new Error(
      `This backup cannot be restored here: ${plan.conflicts.length} serial number${
        plan.conflicts.length === 1 ? '' : 's'
      } already exist${plan.conflicts.length === 1 ? 's' : ''} on this computer with different details (${plan.conflicts
        .slice(0, 5)
        .map((c) => c.serialNumber)
        .join(', ')}${plan.conflicts.length > 5 ? ', …' : ''}). Nothing was changed.`
    );
  }

  if (plan.toAdd.length > 0) {
    try {
      await db.appendRegisterEntries(plan.toAdd); // all or nothing; never overwrites a row
    } catch (err) {
      if (err && err.code === 'SERIAL_EXISTS') {
        throw new Error(
          'The register on this computer changed while the backup was being restored (another Almsy window?). Nothing was restored. Choose the file again.'
        );
      }
      throw new Error(`The receipts could not be saved (${err && err.message ? err.message : err}). Nothing was restored.`);
    }
  }

  // The file's profile goes through the same door as a profile file (same clean-up of the CRA number).
  const base = plan.useFileProfile ? importOrgProfileJson(JSON.stringify({ orgProfile: backup.orgProfile })) : {};
  const saved = await db.saveOrgProfile({ ...base, nextSequence: plan.nextSequenceAfter });

  // The numbering now goes by the file, and receipts may have been issued after the file was saved:
  // ask for the last number before the next run (see lastSerialQuestion below).
  if (plan.useFileProfile || plan.toAdd.some((row) => inSeries(String(saved.receiptPrefix || '').trim(), row))) {
    await db.setSetting(LAST_SERIAL_SETTING, {
      pending: true,
      afterRestore: true,
      importedAt: new Date().toISOString(),
      backupSavedAt: backup.exportedAt,
    });
  }

  return {
    added: plan.toAdd.length,
    alreadyHere: plan.alreadyHere,
    nextSequence: saved.nextSequence,
    profileFromFile: plan.useFileProfile,
    statusDiffers: plan.statusDiffers,
  };
}

/* ---------------------------------------------------------------------------------------------
 * "Have you issued receipts before?" — asked once, before the next run, when the profile came from a
 * file and this computer has no receipt with that profile's prefix, and after a restore. Without it the
 * numbering would go on from the number the file was saved with, and could repeat numbers that donors
 * already hold.
 * ------------------------------------------------------------------------------------------- */

/** Remember that the profile was imported. The question is only shown while the register holds no receipt
 *  with the profile's prefix (receipts of a try-out with a sample profile do not count). */
export async function markProfileImported(db, now = new Date()) {
  const prefix = String((await db.getOrgProfile()).receiptPrefix || '').trim();
  const entries = await db.getAllRegisterEntries();
  if (entries.some((e) => inSeries(prefix, e))) return null;
  const value = { pending: true, importedAt: now.toISOString() };
  await db.setSetting(LAST_SERIAL_SETTING, value);
  return value;
}

export async function getLastSerialQuestion(db) {
  return await db.getSetting(LAST_SERIAL_SETTING, null);
}

/** True when the Generate screen must ask before it lets a run start. */
export function lastSerialQuestionIsOpen(setting, registerEntries = [], prefix = '') {
  if (!setting || !setting.pending) return false;
  return Boolean(setting.afterRestore) || !registerEntries.some((e) => inSeries(String(prefix || '').trim(), e));
}

/**
 * Read what the treasurer typed: a number ("140") or a whole serial number ("SGT-2026-00140").
 * @returns {{ ok: true, sequence: number } | { ok: false, error: string }}
 */
export function parseLastSerialAnswer(text, profile = {}) {
  const raw = String(text ?? '').trim();
  const prefix = String(profile.receiptPrefix || '').trim();
  if (!raw) return { ok: false, error: 'Type the number of the last receipt, or choose "No receipts were issued before".' };
  let digits = raw;
  if (!/^\d+$/.test(raw)) {
    if (!prefix || !raw.toUpperCase().startsWith(prefix.toUpperCase())) {
      return {
        ok: false,
        error: `"${raw}" does not start with your prefix ${prefix}. Type only the number at the end (for example 140), or correct the prefix on the Organization Profile screen first.`,
      };
    }
    digits = raw.slice(prefix.length).trim();
  }
  if (!/^\d{1,9}$/.test(digits) || Number(digits) < 1) {
    return { ok: false, error: `"${raw}" is not a receipt number. Type the number at the end of the last receipt, for example 140.` };
  }
  return { ok: true, sequence: Number(digits) };
}

/** Answer the question. `sequence` null means "no receipts were issued before". Never lowers the next number. */
export async function answerLastSerialQuestion(db, sequence, now = new Date()) {
  let profile = await db.getOrgProfile();
  if (sequence !== null) {
    const wanted = Math.max(Number(profile.nextSequence) || 1, sequence + 1);
    profile = await db.saveOrgProfile({ nextSequence: wanted });
  }
  await db.setSetting(LAST_SERIAL_SETTING, {
    pending: false,
    answeredAt: now.toISOString(),
    lastSequence: sequence,
  });
  return profile;
}

/* ---------------------------------------------------------------------------------------------
 * Ask the browser, once, to keep this site's storage. Asked after the first real run: by then the
 * register holds something worth keeping, and a try-out with a sample profile does not use up the
 * one question.
 * ------------------------------------------------------------------------------------------- */

export async function getStorageAnswer(db) {
  return await db.getSetting(STORAGE_SETTING, null);
}

/**
 * @param {{ db: object, storage?: { persist?: () => Promise<boolean> }, profile: object, now?: Date }} params
 * @returns {Promise<null | { askedAt: string, granted: boolean }>} the stored answer; null when nothing was asked
 */
export async function askToKeepStorageOnce({ db, storage, profile, now = new Date() }) {
  const earlier = await getStorageAnswer(db);
  if (earlier) return earlier;
  if (isSampleProfile(profile)) return null;
  if (!storage || typeof storage.persist !== 'function') return null;
  let granted = false;
  try {
    granted = Boolean(await storage.persist());
  } catch {
    granted = false;
  }
  const answer = { askedAt: now.toISOString(), granted };
  await db.setSetting(STORAGE_SETTING, answer);
  return answer;
}
