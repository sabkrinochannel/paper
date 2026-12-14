// Tiny persistent store: IndexedDB when available, localStorage fallback
// (Android file:// WebViews and some privacy modes block IndexedDB).
const DB = 'paper', STORE = 'kv';

function idb() {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) return reject(new Error('no indexedDB'));
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbp = null;
async function db() {
  if (!dbp) dbp = idb().catch(() => null);
  return dbp;
}

export async function get(key, fallback = null) {
  const d = await db();
  if (!d) {
    const v = localStorage.getItem(`${DB}:${key}`);
    return v == null ? fallback : JSON.parse(v);
  }
  return new Promise((resolve) => {
    const r = d.transaction(STORE).objectStore(STORE).get(key);
    r.onsuccess = () => resolve(r.result === undefined ? fallback : r.result);
    r.onerror = () => resolve(fallback);
  });
}

export async function set(key, value) {
  const d = await db();
  if (!d) return localStorage.setItem(`${DB}:${key}`, JSON.stringify(value));
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
