// A small stand-in for the browser's IndexedDB, enough for lib/db.js (D17). It keeps what the real one
// promises and db.js leans on: a transaction is all or nothing, add() refuses a key that exists
// (ConstraintError) and that aborts the transaction, and requests answer later, never at once.
// Not a full IndexedDB: no indexes, no cursors, no versions beyond "create the stores once".

function domError(name, message) {
  const err = new Error(message || name);
  err.name = name;
  return err;
}

function later(fn) {
  setTimeout(fn, 0);
}

export function createFakeIndexedDB() {
  const databases = new Map(); // name -> { stores: Map(storeName -> { keyPath, rows: Map }) }
  const control = {
    /** Make the next read-write transaction on this store fail when it commits (as a full disk does). */
    failNextCommitOf: null,
    failNextCommitWith: 'QuotaExceededError',
    /** Number of read-write transactions that committed, per store. */
    commits: {},
  };

  function makeDb(record) {
    return {
      objectStoreNames: { contains: (name) => record.stores.has(name) },
      createObjectStore(name, options = {}) {
        record.stores.set(name, { keyPath: options.keyPath || null, rows: new Map() });
        return { createIndex() {} };
      },
      transaction(storeName, mode = 'readonly') {
        const storeRecord = record.stores.get(storeName);
        if (!storeRecord) throw domError('NotFoundError', `No object store named ${storeName}`);
        const tx = { error: null, oncomplete: null, onerror: null, onabort: null };
        const working = new Map(storeRecord.rows); // changes land here and reach the store only on commit
        const queue = [];
        let finished = false;
        let scheduled = false;

        function abort(error) {
          if (finished) return;
          finished = true;
          tx.error = error || null;
          later(() => tx.onabort && tx.onabort({ target: tx }));
        }

        function commit() {
          if (finished) return;
          if (mode === 'readwrite' && control.failNextCommitOf === storeName) {
            control.failNextCommitOf = null;
            abort(domError(control.failNextCommitWith));
            return;
          }
          finished = true;
          if (mode === 'readwrite') {
            storeRecord.rows = working;
            control.commits[storeName] = (control.commits[storeName] || 0) + 1;
          }
          later(() => tx.oncomplete && tx.oncomplete({ target: tx }));
        }

        function pump() {
          scheduled = false;
          if (finished) return;
          const job = queue.shift();
          if (!job) {
            commit();
            return;
          }
          let failed = null;
          try {
            job.request.result = job.work();
          } catch (err) {
            failed = err;
          }
          if (failed) {
            job.request.error = failed;
            if (job.request.onerror) job.request.onerror({ target: job.request });
            if (tx.onerror) tx.onerror({ target: job.request });
            abort(failed);
            return;
          }
          if (job.request.onsuccess) job.request.onsuccess({ target: job.request });
          schedule();
        }

        function schedule() {
          if (scheduled || finished) return;
          scheduled = true;
          later(pump);
        }

        function request(work) {
          if (finished) throw domError('TransactionInactiveError');
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          queue.push({ request: req, work });
          schedule();
          return req;
        }

        function keyOf(value, key) {
          if (storeRecord.keyPath) {
            const k = value == null ? undefined : value[storeRecord.keyPath];
            if (k === undefined || k === null) throw domError('DataError', 'The value has no key');
            return k;
          }
          if (key === undefined) throw domError('DataError', 'No key given');
          return key;
        }

        tx.abort = () => abort(null);
        tx.objectStore = () => ({
          get: (key) => request(() => (working.has(key) ? structuredClone(working.get(key)) : undefined)),
          getAll: () => request(() => Array.from(working.values()).map((v) => structuredClone(v))),
          put(value, key) {
            const k = keyOf(value, key); // a bad row throws at once, as in a browser
            const copy = structuredClone(value);
            return request(() => {
              working.set(k, copy);
              return k;
            });
          },
          add(value, key) {
            const k = keyOf(value, key);
            const copy = structuredClone(value);
            return request(() => {
              if (working.has(k)) throw domError('ConstraintError', 'Key already exists in the object store');
              working.set(k, copy);
              return k;
            });
          },
          delete: (key) => request(() => void working.delete(key)),
        });
        schedule(); // a transaction with no request still ends
        return tx;
      },
    };
  }

  return {
    control,
    open(name) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      later(() => {
        let record = databases.get(name);
        const isNew = !record;
        if (isNew) {
          record = { stores: new Map() };
          databases.set(name, record);
        }
        req.result = makeDb(record);
        if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        later(() => req.onsuccess && req.onsuccess({ target: req }));
      });
      return req;
    },
    /** Everything stored, for a test to look at: { storeName: [[key, value], ...] }. */
    dump(name = 'almsy_desk_v1') {
      const record = databases.get(name);
      const out = {};
      if (!record) return out;
      for (const [storeName, store] of record.stores) out[storeName] = Array.from(store.rows.entries());
      return out;
    },
    /** Empties everything, as "Clear browsing data" or a browser that evicts the site does. */
    wipe() {
      databases.clear();
    },
  };
}
