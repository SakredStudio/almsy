/**
 * Almsy Desk v1 — IndexedDB Storage Wrapper (with Node in-memory adapter for tests)
 * Stores:
 *  - settings (orgProfile, numbering state, savedMappings, optional savedSession)
 *  - register (issued and voided receipt records, keyed by serialNumber)
 *
 * Per AG-ALMSY.md §4:
 *  "Nothing persists that doesn't need to: donor rows live in memory for the session
 *   unless the user clicks 'Save this session'."
 */

const DB_NAME = 'almsy_desk_v1';
const DB_VERSION = 1;
const CURRENT_YEAR = new Date().getFullYear();

export const DEFAULT_ORG_PROFILE = Object.freeze({
  receiptType: 'official', // 'official' | 'acknowledgement'
  legalName: '',
  address: '',
  registrationNumber: '', // Only for 'official' (^\d{9}RR\d{4}$)
  placeOfIssue: '',
  authorizedSignerName: '',
  authorizedSignerTitle: 'Treasurer',
  signatureDataUrl: '',
  logoDataUrl: '',
  receiptPrefix: `ALM-${CURRENT_YEAR}-`,
  nextSequence: 1,
  sequencePadding: 5,
  aggregationMode: 'per-gift', // 'per-gift' | 'annual'
  taxYear: CURRENT_YEAR,
  includeDuplicateStub: false,
});

function clone(val) {
  if (val === undefined || val === null) return val;
  return JSON.parse(JSON.stringify(val));
}

function serialExistsError(serialNumber) {
  const err = new Error(`Duplicate receipt serial number cannot be reused: ${serialNumber}`);
  err.code = 'SERIAL_EXISTS';
  err.serialNumber = serialNumber;
  return err;
}

/**
 * Create an in-memory storage engine (used in Node tests or if IndexedDB is unavailable).
 * Can share a backing `backingStore` object across instances to simulate browser reloads!
 */
export function createMemoryBacking() {
  return {
    settings: new Map(),
    register: new Map(),
  };
}

const defaultMemoryBacking = createMemoryBacking();

export function createAlmsyDb(options = {}) {
  const useIdb =
    !options.backing &&
    typeof globalThis !== 'undefined' &&
    typeof globalThis.indexedDB !== 'undefined' &&
    !options.forceMemory;

  const backing = options.backing || defaultMemoryBacking;
  let idbPromise = null;

  function openIdb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise((resolve, reject) => {
      const req = globalThis.indexedDB.open(options.dbName || DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        if (!db.objectStoreNames.contains('register')) {
          const regStore = db.createObjectStore('register', { keyPath: 'serialNumber' });
          regStore.createIndex('runId', 'runId', { unique: false });
          regStore.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
      req.onblocked = () =>
        reject(new Error('Local database is blocked by another open Almsy window. Close other tabs and reload.'));
      // Never hang the app on a database that silently never opens (seen on some Android builds).
      setTimeout(() => reject(new Error('Local database did not open within 10 seconds')), 10000);
    }).catch((err) => {
      idbPromise = null; // allow a retry on the next call
      throw err;
    });
    return idbPromise;
  }

  async function getSetting(key, fallback = null) {
    if (!useIdb) {
      return backing.settings.has(key) ? clone(backing.settings.get(key)) : clone(fallback);
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readonly');
      const store = tx.objectStore('settings');
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result !== undefined ? req.result : clone(fallback));
      req.onerror = () => reject(req.error);
    });
  }

  async function setSetting(key, value) {
    if (!useIdb) {
      backing.settings.set(key, clone(value));
      return clone(value);
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const store = tx.objectStore('settings');
      store.put(clone(value), key);
      tx.oncomplete = () => resolve(clone(value));
      tx.onerror = () => reject(tx.error);
      // A full disk can end a transaction with "abort" only: without this the caller would wait for ever.
      tx.onabort = () => reject(tx.error || new Error('The change could not be saved'));
    });
  }

  async function deleteSetting(key) {
    if (!useIdb) {
      backing.settings.delete(key);
      return;
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('settings', 'readwrite');
      const store = tx.objectStore('settings');
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('The change could not be saved'));
    });
  }

  async function getOrgProfile() {
    const saved = await getSetting('orgProfile', null);
    return {
      ...DEFAULT_ORG_PROFILE,
      ...(saved || {}),
    };
  }

  async function saveOrgProfile(partialProfile) {
    const current = await getOrgProfile();
    const next = {
      ...current,
      ...partialProfile,
    };
    // Ensure nextSequence can never be decremented below existing highest sequence + 1
    const highestIssued = await getHighestSequence(next.receiptPrefix);
    if (Number(next.nextSequence) <= highestIssued) {
      next.nextSequence = highestIssued + 1;
    }
    if (!Number.isInteger(Number(next.nextSequence)) || Number(next.nextSequence) < 1) {
      next.nextSequence = Math.max(1, highestIssued + 1);
    } else {
      next.nextSequence = Number(next.nextSequence);
    }
    await setSetting('orgProfile', next);
    return next;
  }

  async function getAllRegisterEntries() {
    if (!useIdb) {
      return Array.from(backing.register.values()).map(clone);
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('register', 'readonly');
      const store = tx.objectStore('register');
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async function getHighestSequence(prefix) {
    const entries = await getAllRegisterEntries();
    let maxSeq = 0;
    for (const entry of entries) {
      if (!prefix || entry.prefix === prefix || String(entry.serialNumber).startsWith(prefix)) {
        const seq = Number(entry.sequenceNumber || 0);
        if (seq > maxSeq) maxSeq = seq;
      }
    }
    return maxSeq;
  }

  async function appendRegisterEntries(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return [];
    // All or nothing (D17 1a): if one row is refused, none of the batch is kept. A serial number that
    // is already in the register is never overwritten; the error then carries code SERIAL_EXISTS.
    const batchSerials = new Set();
    for (const entry of entries) {
      const serial = entry && entry.serialNumber;
      if (typeof serial !== 'string' || !serial) {
        throw new Error('A register row without a serial number cannot be saved');
      }
      if (batchSerials.has(serial)) throw serialExistsError(serial);
      batchSerials.add(serial);
    }
    if (!useIdb) {
      for (const entry of entries) {
        if (backing.register.has(entry.serialNumber)) throw serialExistsError(entry.serialNumber);
      }
      for (const entry of entries) {
        backing.register.set(entry.serialNumber, clone(entry));
      }
      return entries.map(clone);
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('register', 'readwrite');
      const store = tx.objectStore('register');
      let failure = null;
      tx.oncomplete = () => resolve(entries.map(clone));
      // An add that is refused (the serial number exists) aborts the whole transaction, so no row of
      // the batch is kept. "abort" also covers a full disk, which does not always fire "error".
      const fail = () => reject(failure || tx.error || new Error('Failed to append register entries'));
      tx.onerror = fail;
      tx.onabort = fail;
      try {
        for (const entry of entries) {
          const req = store.add(clone(entry));
          req.onerror = () => {
            if (failure) return;
            failure =
              req.error && req.error.name === 'ConstraintError' ? serialExistsError(entry.serialNumber) : req.error;
          };
        }
      } catch (err) {
        // A row the database will not take (it throws at once): undo the rows already queued.
        failure = failure || err;
        try {
          tx.abort();
        } catch {
          reject(failure);
        }
      }
    });
  }

  async function updateRegisterEntry(serialNumber, patch) {
    if (!useIdb) {
      const existing = backing.register.get(serialNumber);
      if (!existing) throw new Error(`Register entry not found: ${serialNumber}`);
      const updated = { ...clone(existing), ...clone(patch), serialNumber };
      backing.register.set(serialNumber, updated);
      return clone(updated);
    }
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('register', 'readwrite');
      const store = tx.objectStore('register');
      const getReq = store.get(serialNumber);
      let updatedRecord = null;
      getReq.onsuccess = () => {
        if (!getReq.result) {
          reject(new Error(`Register entry not found: ${serialNumber}`));
          return;
        }
        updatedRecord = { ...getReq.result, ...clone(patch), serialNumber };
        store.put(updatedRecord);
      };
      tx.oncomplete = () => resolve(updatedRecord);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('The change could not be saved'));
    });
  }

  async function getSavedMappings() {
    return (await getSetting('savedMappings', {})) || {};
  }

  async function saveColumnMapping(name, mapping) {
    const all = await getSavedMappings();
    all[name] = clone(mapping);
    await setSetting('savedMappings', all);
    return all;
  }

  async function saveDonorSession(sessionPayload) {
    await setSetting('savedSession', {
      ...clone(sessionPayload),
      savedAt: new Date().toISOString(),
    });
  }

  async function getSavedDonorSession() {
    return await getSetting('savedSession', null);
  }

  async function clearSavedDonorSession() {
    await deleteSetting('savedSession');
  }

  return {
    getSetting,
    setSetting,
    deleteSetting,
    getOrgProfile,
    saveOrgProfile,
    getAllRegisterEntries,
    getHighestSequence,
    appendRegisterEntries,
    updateRegisterEntry,
    getSavedMappings,
    saveColumnMapping,
    saveDonorSession,
    getSavedDonorSession,
    clearSavedDonorSession,
  };
}
