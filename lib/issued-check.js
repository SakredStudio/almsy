/**
 * Almsy Desk — "does this gift already have a receipt?" (D17 1b, review finding B2)
 *
 * Before a run, every valid row of the file is compared with the receipt register. A gift already has
 * a receipt when the register holds an ISSUED receipt with the same donor name, gift date and amount
 * (case, periods and extra spaces in the name are ignored). VOID receipts do not count.
 *
 * The register is what is compared, never something kept in memory, so the answer is the same after
 * a reload, with a restored session and when the same spreadsheet is imported again.
 *
 * A receipt can cover several gifts (annual mode): its gift list is saved with it and each gift on
 * that list counts as receipted. An older consolidated receipt that has no gift list saved can only
 * be compared by donor and year; that is said to the treasurer.
 */

import { resolveDonorFullName } from './validate.js';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Donor name as compared: case, periods and extra spaces do not matter, as in the annual merge
 *  (normalizeDonorMergeKey in aggregate.js): "Priya K. Sharma" and "Priya K Sharma" are one donor. */
export function normalizeNameForCompare(name) {
  return String(name ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function giftKey(name, isoDate, amountCents) {
  return `${name}|${isoDate}|${amountCents}`;
}

function pushTo(map, key, value) {
  if (!map.has(key)) map.set(key, []);
  const list = map.get(key);
  if (!list.includes(value)) list.push(value);
}

/**
 * Index the ISSUED receipts of the register.
 * @param {Array<object>} registerEntries
 * @returns {{
 *   byGift: Map<string, string[]>,      // donor|date|amount -> serial numbers
 *   byDonorYear: Map<string, string[]>, // donor|year -> serial numbers of year receipts without a gift list
 *   notCompared: string[]               // ISSUED receipts that lack the donor name, the gift date or the amount
 * }}
 */
export function buildIssuedIndex(registerEntries = []) {
  const byGift = new Map();
  const byDonorYear = new Map();
  const notCompared = [];

  for (const entry of registerEntries || []) {
    if (!entry) continue;
    // Only ISSUED counts. A row without a status is taken as issued, which is the careful reading.
    const status = String(entry.status || 'ISSUED').toUpperCase();
    if (status !== 'ISSUED') continue;

    const serial = String(entry.serialNumber ?? '');
    const name = normalizeNameForCompare(entry.donorName);
    const when = String(entry.giftDateOrYear ?? '').trim();
    const gifts = entry.receiptSnapshot && Array.isArray(entry.receiptSnapshot.gifts) ? entry.receiptSnapshot.gifts : [];
    const giftsUsable =
      gifts.length > 0 && gifts.every((g) => g && ISO_DATE.test(String(g.isoDate)) && Number.isInteger(g.amountCents));

    if (!name) {
      notCompared.push(serial);
    } else if (giftsUsable) {
      for (const g of gifts) pushTo(byGift, giftKey(name, g.isoDate, g.amountCents), serial);
    } else if (ISO_DATE.test(when) && Number.isInteger(entry.amountCents)) {
      pushTo(byGift, giftKey(name, when, entry.amountCents), serial);
    } else if (/^\d{4}$/.test(when)) {
      pushTo(byDonorYear, `${name}|${when}`, serial);
    } else {
      notCompared.push(serial);
    }
  }
  return { byGift, byDonorYear, notCompared };
}

/**
 * Compare the valid rows of a file with the register.
 *
 * @param {Array<object>} validRows - rows from validateRows() with status 'valid'
 * @param {Array<object>} registerEntries
 * @returns {{
 *   flagged: Array<{
 *     rowId: string, rowIndex: number, donorFullName: string, isoDate: string, amountCents: number,
 *     serials: string[],
 *     how: 'gift' | 'year'   // 'year': only donor and year could be compared (old receipt without a gift list)
 *   }>,
 *   flaggedRowIds: Set<string>,
 *   notComparedSerials: string[],
 *   yearOnlySerials: string[]
 * }}
 */
export function compareRowsWithRegister(validRows = [], registerEntries = []) {
  const index = buildIssuedIndex(registerEntries);
  const flagged = [];
  const flaggedRowIds = new Set();
  const yearOnlySerials = [];

  for (const row of validRows || []) {
    if (!row || !row.isoDate || !Number.isInteger(row.amountCents)) continue;
    const donorFullName = resolveDonorFullName(row);
    const name = normalizeNameForCompare(donorFullName);
    if (!name) continue;

    let serials = index.byGift.get(giftKey(name, row.isoDate, row.amountCents));
    let how = 'gift';
    if (!serials) {
      serials = index.byDonorYear.get(`${name}|${String(row.isoDate).slice(0, 4)}`);
      how = 'year';
    }
    if (!serials || serials.length === 0) continue;

    if (how === 'year') {
      for (const s of serials) if (!yearOnlySerials.includes(s)) yearOnlySerials.push(s);
    }
    flagged.push({
      rowId: row.id,
      rowIndex: row.rowIndex,
      donorFullName,
      isoDate: row.isoDate,
      amountCents: row.amountCents,
      serials: [...serials].sort(),
      how,
    });
    flaggedRowIds.add(row.id);
  }

  return {
    flagged,
    flaggedRowIds,
    notComparedSerials: [...index.notCompared].sort(),
    yearOnlySerials: yearOnlySerials.sort(),
  };
}

/** "SGT-2026-00001, SGT-2026-00002 and 3 more" */
export function listSerials(serials = [], max = 4) {
  const unique = [...new Set(serials)].sort();
  if (unique.length <= max) return unique.join(', ');
  return `${unique.slice(0, max).join(', ')} and ${unique.length - max} more`;
}

/**
 * Split the valid rows into the rows a run issues and the rows it leaves out.
 * A row that already has a receipt is left out unless its id is in `include`
 * (the treasurer confirmed that it is a different gift).
 *
 * @param {Array<object>} validRows
 * @param {ReturnType<typeof compareRowsWithRegister>} check
 * @param {Iterable<string>} [include]
 */
export function splitRowsForRun(validRows = [], check, include = []) {
  const includeIds = new Set(include);
  const rowsToIssue = [];
  const leftOut = [];
  const includedAgain = [];
  const flaggedById = new Map(check.flagged.map((f) => [f.rowId, f]));
  for (const row of validRows) {
    const flag = flaggedById.get(row.id);
    if (!flag) {
      rowsToIssue.push(row);
    } else if (includeIds.has(row.id)) {
      rowsToIssue.push(row);
      includedAgain.push(flag);
    } else {
      leftOut.push(flag);
    }
  }
  return { rowsToIssue, leftOut, includedAgain };
}
