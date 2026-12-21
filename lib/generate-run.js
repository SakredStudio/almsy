/**
 * Almsy Desk v1 — End-to-End Receipt Generation Run, ZIP Packaging, & Register Export
 * Uses:
 *  - lib/numbering.js (planSerials, buildRegisterEntry, exportRegisterCsv)
 *  - lib/receipt-model.js (buildReceiptModel)
 *  - pdf/layout.js (renderReceiptBatchPdfs, renderSingleReceiptPdf)
 *  - vendor/fflate.esm.js (zipSync)
 */

import { zipSync, strToU8 } from '../vendor/fflate.esm.js';
import { validateOrgProfile } from './org-profile.js';
import { validateRows } from './validate.js';
import { buildAggregationPlan } from './aggregate.js';
import { planSerials, buildRegisterEntry, exportRegisterCsv } from './numbering.js';
import { compareRowsWithRegister, splitRowsForRun, listSerials } from './issued-check.js';
import { buildReceiptModel } from './receipt-model.js';
import { renderReceiptBatchPdfs } from '../pdf/layout.js';

/**
 * An error whose message is written for the treasurer. `code` says which step stopped the run:
 *  ALREADY_RECEIPTED gifts in the file already have a receipt and the caller did not say what to do with them
 *  BUILD_FAILED      the PDFs or the ZIP could not be built; nothing was saved
 *  REGISTER_CHANGED  the register is not as the caller saw it (another window issued or voided receipts,
 *                    or took these numbers while the files were built); nothing was saved here
 *  SAVE_FAILED       the register could not be written; no file is handed out
 */
export class GenerationRunError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'GenerationRunError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function reasonOf(err) {
  return err && err.message ? err.message : String(err);
}

/**
 * One run at a time in this window (D17 1a): a second tap on Generate while a run is going starts
 * nothing. `run(fn)` answers { started: false } when a run is already going.
 */
export function createRunGate() {
  let running = false;
  return {
    get busy() {
      return running;
    },
    async run(fn) {
      if (running) return { started: false };
      running = true;
      try {
        return { started: true, result: await fn() };
      } finally {
        running = false;
      }
    },
  };
}

/**
 * Execute a full receipt generation run for validated donor rows.
 *
 * Order of work since D17 (review finding B1), so that a failure never leaves numbers used up for
 * receipts nobody got:
 *  1. Validates the organization profile and enforces 0 validation errors on donor rows.
 *  2. Compares the gifts with the register (D17 1b, finding B2). A gift that already has an ISSUED
 *     receipt is left out, unless the caller names its row in `alreadyReceipted.include` (the
 *     treasurer confirmed it is a different gift). The caller must name every such row in `leaveOut`
 *     or `include`: a row it did not know about, or one that is no longer receipted, stops the run.
 *     Then aggregates the remaining rows (per-gift or annual consolidated).
 *  3. Works out the serial numbers the receipts WILL get. Nothing is written yet.
 *  4. Renders all individual Letter PDFs + 1 combined file-copy PDF with those numbers, and packages
 *     them with the register CSV into one .zip. If this fails, nothing was saved.
 *  5. Writes the receipts to the register, all or nothing. If another window took one of the numbers
 *     in the meantime the write is refused as a whole and no file is handed out.
 *  6. Only then returns the files to the caller.
 *
 * @param {{
 *   db: ReturnType<import('./db.js').createAlmsyDb>,
 *   rows: Array<object>,
 *   issueDate?: string,
 *   runId?: string,
 *   alreadyReceipted?: { leaveOut?: string[], include?: string[] },
 *   render?: typeof renderReceiptBatchPdfs,
 *   zip?: typeof zipSync
 * }} params  (`render` and `zip` exist so a test can make that step fail)
 * @returns {Promise<{
 *   runId: string,
 *   elapsedMs: number,
 *   receiptCount: number,
 *   totalAmountCents: number,
 *   assignedReceipts: Array<object>,
 *   individualPdfs: Array<{ fileName: string, serialNumber: string, donorFullName: string, bytes: Uint8Array }>,
 *   combinedPdfBytes: Uint8Array,
 *   registerCsvText: string,
 *   zipBytes: Uint8Array,
 *   nextSequenceAfter: number,
 *   leftOut: Array<object>,
 *   includedAgain: Array<object>
 * }>}
 */
export async function executeGenerationRun(params = {}) {
  const startTime = Date.now();
  const { db, rows = [] } = params;
  if (!db) throw new Error('Database instance is required');
  const render = params.render || renderReceiptBatchPdfs;
  const zip = params.zip || zipSync;

  const rawProfile = await db.getOrgProfile();
  const profileCheck = validateOrgProfile(rawProfile);
  if (!profileCheck.ok) {
    throw new Error(`Invalid organization profile: ${profileCheck.errors.join('; ')}`);
  }
  const orgProfile = profileCheck.normalized;

  const valResult = validateRows(rows, { taxYear: orgProfile.taxYear });
  if (valResult.counts.errors > 0) {
    throw new Error(
      `Cannot generate receipts while ${valResult.counts.errors} row(s) have validation errors.`
    );
  }
  if (valResult.counts.valid === 0) {
    throw new Error('No valid donor rows available to generate receipts.');
  }

  // Step 2: which of these gifts already have a receipt? Read from the register, so it is the same
  // answer after a reload, with a restored session and for a spreadsheet that is imported again.
  const existingEntries = await db.getAllRegisterEntries();
  const issuedCheck = compareRowsWithRegister(valResult.validRows, existingEntries);
  const told = params.alreadyReceipted || {};
  const leaveOutIds = new Set(told.leaveOut || []);
  const includeIds = new Set(told.include || []);
  const unseen = issuedCheck.flagged.filter((f) => !leaveOutIds.has(f.rowId) && !includeIds.has(f.rowId));
  if (unseen.length > 0) {
    throw new GenerationRunError(
      'ALREADY_RECEIPTED',
      `${unseen.length} of these gifts already have a receipt in the register (${listSerials(
        unseen.flatMap((f) => f.serials)
      )}). Nothing was generated. Gifts that have a receipt are left out; look at the list on this screen, then press Generate again.`
    );
  }
  const noLongerReceipted = [...leaveOutIds, ...includeIds].filter((id) => !issuedCheck.flaggedRowIds.has(id));
  if (noLongerReceipted.length > 0) {
    throw new GenerationRunError(
      'REGISTER_CHANGED',
      'The receipt register changed after this screen was drawn (a receipt was voided or issued in another Almsy window). Nothing was generated. Look at the list on this screen again, then press Generate.'
    );
  }
  const { rowsToIssue, leftOut, includedAgain } = splitRowsForRun(valResult.validRows, issuedCheck, includeIds);
  if (rowsToIssue.length === 0) {
    throw new Error('Every gift in this file already has a receipt in the register. Nothing was generated.');
  }

  const aggPlan = buildAggregationPlan(rowsToIssue, {
    mode: orgProfile.aggregationMode,
    taxYear: orgProfile.taxYear,
  });

  const issueDate = params.issueDate || new Date().toISOString().slice(0, 10);
  const prefix = String(orgProfile.receiptPrefix || `ALM-${new Date().getFullYear()}-`).trim();
  const padding = Number(orgProfile.sequencePadding) || 5;
  const runId = params.runId || `RUN-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const createdAt = new Date().toISOString();

  // Step 3: the numbers these receipts will get. Read only.
  const plan = planSerials({
    prefix,
    padding,
    nextSequence: orgProfile.nextSequence,
    existingEntries,
    count: aggPlan.receiptItems.length,
  });

  const assignedReceipts = aggPlan.receiptItems.map((item, idx) => ({
    ...buildReceiptModel({
      orgProfile,
      item,
      serialNumber: plan.serials[idx].serialNumber,
      issueDate,
    }),
    serialNumber: plan.serials[idx].serialNumber,
    sequenceNumber: plan.serials[idx].sequenceNumber,
    runId,
  }));
  const registerEntries = assignedReceipts.map((model) =>
    buildRegisterEntry(model, { prefix, runId, createdAt })
  );
  const firstSerial = registerEntries[0].serialNumber;
  const lastSerial = registerEntries[registerEntries.length - 1].serialNumber;

  // Step 4: build every file before anything is saved.
  let combinedPdfBytes;
  let individualPdfs;
  let registerCsvText;
  let zipBytes;
  try {
    ({ combinedPdfBytes, individualPdfs } = await render(assignedReceipts));

    // The register copy in the ZIP lists the receipts of this run too.
    registerCsvText = exportRegisterCsv([...existingEntries, ...registerEntries]);

    // Build ZIP structure (level 1 fast compression since PDFs are already compressed streams)
    const zipTree = {};
    for (const pdf of individualPdfs) {
      zipTree[`receipts/${pdf.fileName}`] = [pdf.bytes, { level: 1 }];
    }
    zipTree[`FILE_COPY_Combined_${runId}.pdf`] = [combinedPdfBytes, { level: 1 }];
    zipTree[`Receipt_Register_${orgProfile.taxYear}.csv`] = [strToU8(registerCsvText), { level: 6 }];
    zipBytes = zip(zipTree);
  } catch (err) {
    throw new GenerationRunError(
      'BUILD_FAILED',
      `The receipt files could not be built (${reasonOf(err)}). Nothing was saved to the register and no receipt numbers were used. You can press Generate again.`,
      err
    );
  }

  // Step 5: save, all or nothing. Only after this are the receipts issued.
  try {
    await db.appendRegisterEntries(registerEntries);
  } catch (err) {
    if (err && err.code === 'SERIAL_EXISTS') {
      throw new GenerationRunError(
        'REGISTER_CHANGED',
        `Receipt numbers ${firstSerial} to ${lastSerial} were taken in another Almsy window while these files were being built. Nothing was saved here and no files were handed out. Press Generate again to use the next free numbers.`,
        err
      );
    }
    throw new GenerationRunError(
      'SAVE_FAILED',
      `The receipts could not be saved to the register (${reasonOf(err)}). No files were handed out and no receipt numbers were used. Free some space on this device or close other Almsy windows, then press Generate again.`,
      err
    );
  }

  // The receipts are issued now, so nothing below may stop the files from being handed out. If the
  // profile's next number cannot be written, the next run still starts after the highest number in
  // the register.
  let nextSequenceAfter = plan.nextSequenceAfter;
  try {
    const updatedProfile = await db.saveOrgProfile({ nextSequence: plan.nextSequenceAfter });
    nextSequenceAfter = updatedProfile.nextSequence;
  } catch {
    /* see above */
  }

  const elapsedMs = Date.now() - startTime;

  return {
    runId,
    elapsedMs,
    receiptCount: assignedReceipts.length,
    totalAmountCents: aggPlan.totalAmountCents,
    assignedReceipts,
    individualPdfs,
    combinedPdfBytes,
    registerCsvText,
    zipBytes,
    nextSequenceAfter,
    leftOut,
    includedAgain,
  };
}
