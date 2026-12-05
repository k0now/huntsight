// Downloads the CrUX and Tranco lists and keeps them up to date.
// Runs in the background script.

import { ext } from './ext.js';
import { SHARDS, codeOf, shardOf, getShardRange, putShards, clearStore } from './db.js';
import { SOURCES, buildIndex } from './programs.js';

const CRUX_BASE = 'https://raw.githubusercontent.com/zakird/crux-top-lists/main/data/global/';
const TRANCO_URL = 'https://tranco-list.eu/top-1m.csv.zip';

const HISTORY_MONTHS = 12;

const HOUR = 3600 * 1000;
const CHECK_INTERVAL = 6 * HOUR;
const TRANCO_MAX_AGE = 7 * 24 * HOUR;
const TRANCO_MIN_AGE = 24 * HOUR;
const PROGRAMS_MAX_AGE = 24 * HOUR;
const PROGRAMS_MIN_AGE = HOUR;

// Shards are merged in groups to keep memory use flat.
const SHARD_GROUP = 32;

// ---------------------------------------------------------------- state

const local = {
  get: async (key) => (await ext.storage.local.get(key))[key],
  set: (key, value) => ext.storage.local.set({ [key]: value }),
};

let status = {};
let lastWrite = 0;

// Each write also resets Chrome's service worker idle timer, which keeps the
// worker alive during long downloads.
async function report(patch, force = false) {
  status = { ...status, ...patch, heartbeat: Date.now() };
  if (!force && Date.now() - lastWrite < 250) return;
  lastWrite = Date.now();
  await local.set('status', status);
}

// ---------------------------------------------------------------- streams

// Yields arrays of lines from a byte stream.
async function* lineBatches(stream) {
  const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const lines = (rest + value).split('\n');
    rest = lines.pop();
    yield lines;
  }
  if (rest) yield [rest];
}

// Passes bytes through and reports how many have gone by.
function byteCounter(onBytes) {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      onBytes(seen);
      controller.enqueue(chunk);
    },
  });
}

async function download(url, onFraction) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  return res.body.pipeThrough(byteCounter((n) => total && onFraction(Math.min(n / total, 1))));
}

// Returns the decompressed stream of the first file in a zip archive.
function unzipFirst(buf) {
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Tranco: not a zip archive');

  const cd = v.getUint32(eocd + 16, true);
  if (v.getUint32(cd, true) !== 0x02014b50) throw new Error('Tranco: bad zip directory');
  const method = v.getUint16(cd + 10, true);
  const size = v.getUint32(cd + 20, true);
  const offset = v.getUint32(cd + 42, true);
  if (v.getUint32(offset, true) !== 0x04034b50) throw new Error('Tranco: bad zip entry');

  const start = offset + 30 + v.getUint16(offset + 26, true) + v.getUint16(offset + 28, true);
  const data = new Blob([buf.slice(start, start + size)]).stream();
  if (method === 0) return data;
  if (method === 8) return data.pipeThrough(new DecompressionStream('deflate-raw'));
  throw new Error(`Tranco: unsupported zip compression (${method})`);
}

// ---------------------------------------------------------------- CrUX

const cruxUrl = (month) => `${CRUX_BASE}${month}.csv.gz`;

// Months as YYYYMM, newest first, starting with last month.
function recentMonths(count) {
  const now = new Date();
  const out = [];
  for (let i = 1; i <= count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

async function exists(url) {
  const res = await fetch(url, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (res.ok) return true;
  if (res.status === 404) return false;
  throw new Error(`${new URL(url).hostname}: HTTP ${res.status}`);
}

// The newest HISTORY_MONTHS months that are published, newest first.
async function wantedMonths(stored) {
  const wanted = [];
  for (const month of recentMonths(HISTORY_MONTHS + 3)) {
    if (wanted.length === HISTORY_MONTHS) break;
    if (stored.includes(month) || (await exists(cruxUrl(month)))) wanted.push(month);
  }
  return wanted;
}

// Parses one monthly list into per-shard maps of host -> bucket code.
async function fetchCruxMonth(month, onFraction) {
  const shards = Array.from({ length: SHARDS }, () => new Map());
  const stream = (await download(cruxUrl(month), onFraction)).pipeThrough(new DecompressionStream('gzip'));

  for await (const lines of lineBatches(stream)) {
    for (const line of lines) {
      const comma = line.lastIndexOf(',');
      const scheme = line.indexOf('://');
      if (comma < 0 || scheme < 0) continue;
      const code = codeOf(Number(line.slice(comma + 1)));
      if (!code) continue;
      const host = line.slice(scheme + 3, comma).toLowerCase();
      const map = shards[shardOf(host)];
      const prev = map.get(host);
      // http:// and https:// origins share a host: keep the better rank.
      if (!prev || code < prev) map.set(host, code);
    }
  }
  return shards;
}

// Merges one month into a shard record, laid out for `months`.
function mergeShard(id, old, incoming, months, month) {
  const k = months.length;
  const col = months.indexOf(month);
  const oldHosts = old?.hosts ?? [];
  const oldMonths = old?.months ?? [];
  const oldK = oldMonths.length;
  const remap = oldMonths.map((m) => months.indexOf(m));
  const newHosts = [...incoming.keys()].sort();

  const hosts = [];
  const codes = new Uint8Array((oldHosts.length + newHosts.length) * k);
  let i = 0;
  let j = 0;

  while (i < oldHosts.length || j < newHosts.length) {
    const a = oldHosts[i];
    const b = newHosts[j];
    const takeOld = j >= newHosts.length || (i < oldHosts.length && a <= b);
    const takeNew = i >= oldHosts.length || (j < newHosts.length && b <= a);
    const host = takeOld ? a : b;
    const row = hosts.length * k;
    let listed = false;

    if (takeOld) {
      for (let c = 0; c < oldK; c++) {
        const v = old.codes[i * oldK + c];
        if (v && remap[c] >= 0) {
          codes[row + remap[c]] = v;
          listed = true;
        }
      }
      i++;
    }
    if (takeNew) {
      codes[row + col] = incoming.get(host);
      listed = true;
      j++;
    }
    if (listed) hosts.push(host);
    else codes.fill(0, row, row + k);
  }

  return { id, months, hosts, codes: codes.slice(0, hosts.length * k) };
}

async function addCruxMonth(month, stored, onFraction) {
  const months = [...new Set([...stored, month])].sort().slice(-HISTORY_MONTHS);
  const incoming = await fetchCruxMonth(month, (f) => onFraction(f * 0.8));

  for (let from = 0; from < SHARDS; from += SHARD_GROUP) {
    const to = from + SHARD_GROUP - 1;
    const existing = new Map((await getShardRange('crux', from, to)).map((r) => [r.id, r]));
    const merged = [];
    for (let id = from; id <= to; id++) {
      merged.push(mergeShard(id, existing.get(id), incoming[id], months, month));
      incoming[id] = null;
    }
    await putShards('crux', merged);
    await onFraction(0.8 + (0.2 * (to + 1)) / SHARDS);
  }
  return months;
}

// ---------------------------------------------------------------- Tranco

async function syncTranco(onFraction) {
  const res = await new Response(await download(TRANCO_URL, (f) => onFraction(f * 0.6))).arrayBuffer();
  const shards = Array.from({ length: SHARDS }, () => []);

  for await (const lines of lineBatches(unzipFirst(res))) {
    for (const line of lines) {
      const comma = line.indexOf(',');
      if (comma < 0) continue;
      const rank = Number(line.slice(0, comma));
      const domain = line.slice(comma + 1).trim().toLowerCase();
      if (rank > 0 && domain) shards[shardOf(domain)].push([domain, rank]);
    }
  }
  await onFraction(0.8);

  const records = shards.map((rows, id) => {
    rows.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    return { id, domains: rows.map((r) => r[0]), ranks: Uint32Array.from(rows, (r) => r[1]) };
  });
  await clearStore('tranco');
  await putShards('tranco', records);
  await local.set('tranco', { updatedAt: Date.now() });
}

// ---------------------------------------------------------------- programs

async function syncPrograms(onFraction) {
  const names = Object.keys(SOURCES);
  const data = {};
  for (const [n, name] of names.entries()) {
    const res = await fetch(SOURCES[name], { cache: 'no-store' });
    if (!res.ok) throw new Error(`${name} list: HTTP ${res.status}`);
    data[name] = await res.json();
    await onFraction(((n + 1) / names.length) * 0.8);
  }

  const shards = Array.from({ length: SHARDS }, () => []);
  for (const row of buildIndex(data)) shards[shardOf(row[0])].push(row);
  const records = shards.map((rows, id) => {
    rows.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    return { id, sites: rows.map((r) => r[0]), entries: rows.map((r) => r[1]) };
  });
  await clearStore('programs');
  await putShards('programs', records);
  await local.set('programs', { updatedAt: Date.now() });
}

// ---------------------------------------------------------------- orchestration

const monthLabel = (m) =>
  new Date(Date.UTC(+m.slice(0, 4), +m.slice(4) - 1, 1)).toLocaleString('en', {
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

async function run(force) {
  const crux = (await local.get('crux')) ?? { months: [], checkedAt: 0 };
  const tranco = await local.get('tranco');
  const programs = await local.get('programs');
  const trancoAge = tranco ? Date.now() - tranco.updatedAt : Infinity;
  const programsAge = programs ? Date.now() - programs.updatedAt : Infinity;
  const complete = crux.months.length === HISTORY_MONTHS;
  const fresh = Date.now() - crux.checkedAt < CHECK_INTERVAL && trancoAge < TRANCO_MAX_AGE && programsAge < PROGRAMS_MAX_AGE;

  if (!force && complete && fresh) return;

  status = {};
  await report({ running: true, error: null, label: 'Checking for new data', step: 0, steps: 0, fraction: 0 }, true);

  try {
    const wanted = await wantedMonths(crux.months);
    const missing = wanted.filter((m) => !crux.months.includes(m));
    const needTranco = trancoAge > (force ? TRANCO_MIN_AGE : TRANCO_MAX_AGE);
    const needPrograms = programsAge > (force ? PROGRAMS_MIN_AGE : PROGRAMS_MAX_AGE);

    // Newest month first so lookups work early, then Tranco, then history.
    const jobs = missing.map((month) => ({ label: `CrUX ${monthLabel(month)}`, month }));
    if (needTranco) jobs.splice(Math.min(1, jobs.length), 0, { label: 'Tranco list', tranco: true });
    if (needPrograms) jobs.splice(Math.min(2, jobs.length), 0, { label: 'Bug bounty programs', programs: true });

    for (const [n, job] of jobs.entries()) {
      const progress = (fraction) => report({ label: job.label, step: n + 1, steps: jobs.length, fraction });
      await progress(0);
      if (job.tranco) {
        await syncTranco(progress);
      } else if (job.programs) {
        await syncPrograms(progress);
      } else {
        crux.months = await addCruxMonth(job.month, crux.months, progress);
        await local.set('crux', { ...crux });
      }
    }

    crux.checkedAt = Date.now();
    await local.set('crux', crux);
    await report({ running: false, label: '', fraction: 1 }, true);
  } catch (err) {
    await report({ running: false, error: err?.message || String(err) }, true);
  }
}

let current = null;

export function sync({ force = false } = {}) {
  current ??= run(force).finally(() => {
    current = null;
  });
  return current;
}
