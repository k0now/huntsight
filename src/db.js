// IndexedDB storage shared by the background worker and the popup.
//
// Each list is split into 256 shards by a hash of the hostname. Each shard
// holds a sorted array of hostnames, so a lookup reads one small record and
// does a binary search.
//
//   crux:   { id, months: ['202511', ...], hosts: [...], codes: Uint8Array }
//           codes[i * months.length + m] = bucket code of hosts[i] in months[m]
//   tranco: { id, domains: [...], ranks: Uint32Array }
//   programs: { id, sites: [...], entries: [[program, ...], ...] }

export const SHARDS = 256;

// CrUX rank buckets. Code 0 means "not in the list".
export const BUCKETS = [1000, 5000, 10000, 50000, 100000, 500000, 1000000];
export const bucketOf = (code) => BUCKETS[code - 1] ?? null;
export const codeOf = (bucket) => BUCKETS.indexOf(bucket) + 1;

const DB_NAME = 'k0n-visitor';
const DB_VERSION = 2;

let dbPromise = null;

export function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      for (const name of ['crux', 'tranco', 'programs']) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

const wrap = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const settle = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

export async function getShard(store, id) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).get(id));
}

export async function getShardRange(store, from, to) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll(IDBKeyRange.bound(from, to)));
}

export async function putShards(store, records) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const r of records) os.put(r);
  return settle(tx);
}

export async function clearStore(store) {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).clear();
  return settle(tx);
}

// FNV-1a, 32 bit.
export function shardOf(key) {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % SHARDS;
}

export function search(sorted, key) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = sorted[mid];
    if (v === key) return mid;
    if (v < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

// Returns { months, codes } for a hostname, or null when it is not listed.
export async function lookupCrux(host) {
  const shard = await getShard('crux', shardOf(host));
  if (!shard) return null;
  const i = search(shard.hosts, host);
  if (i < 0) return null;
  const k = shard.months.length;
  return { months: shard.months, codes: Array.from(shard.codes.subarray(i * k, i * k + k)) };
}

export async function lookupPrograms(site) {
  const shard = await getShard('programs', shardOf(site));
  if (!shard) return [];
  const i = search(shard.sites, site);
  return i < 0 ? [] : shard.entries[i];
}

export async function lookupTranco(domain) {
  const shard = await getShard('tranco', shardOf(domain));
  if (!shard) return null;
  const i = search(shard.domains, domain);
  return i < 0 ? null : shard.ranks[i];
}
