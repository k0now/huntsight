// Ranks below the CrUX top 1M (top 5M, 10M, 50M), from huntsight-data.
// The list is split into 4096 shards by sha256(site); a lookup downloads only
// the shard of the site, so the site itself is never sent.

import { ext } from './ext.js';

const URL_BASE = 'https://raw.githubusercontent.com/k0now/huntsight-data/data/shards/';
const TTL = 24 * 3600 * 1000;
const RANKS = { 5: 5000000, 10: 10000000, 50: 50000000 };

async function shardOf(site) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(site));
  return [...new Uint8Array(hash.slice(0, 2))].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 3);
}

async function fetchShard(shard) {
  const res = await fetch(`${URL_BASE}${shard}.gz`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`deep ranks: HTTP ${res.status}`);
  return new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
}

// Returns { month: 'YYYYMM', bucket }, with bucket null if the site is not
// ranked at all. Throws if the data could not be fetched.
export async function lookupDeep(site) {
  const key = `deep:${site}`;
  const cached = (await ext.storage.session.get(key))[key];
  if (cached && Date.now() - cached.at < TTL) return cached.result;

  const text = await fetchShard(await shardOf(site));
  const month = text.slice(1, 7);
  const at = text.indexOf(`\n${site},`);
  let bucket = null;
  if (at >= 0) {
    const end = text.indexOf('\n', at + 1);
    bucket = RANKS[text.slice(at + site.length + 2, end < 0 ? undefined : end)] ?? null;
  }
  const result = { month, bucket };
  await ext.storage.session.set({ [key]: { at: Date.now(), result } });
  return result;
}
