import { bucketOf, lookupCrux, lookupPrograms, lookupTranco } from './db.js';
import { ext, ORIGINS } from './ext.js';
import { lookupDeep } from './deep.js';
import { probe } from './probe.js';
import { matchHost, siteOf } from './programs.js';

const calibration = await (await fetch(ext.runtime.getURL('src/calibration.json'))).json();

const $ = (id) => document.getElementById(id);

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 2 });
const whole = new Intl.NumberFormat('en');
const fmt = (n) => compact.format(n);

const monthDate = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(4) - 1, 1));
const monthLong = (m) => monthDate(m).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthShort = (m) => monthDate(m).toLocaleString('en', { month: 'short', timeZone: 'UTC' });

const bucketLabel = (b) => `Top ${fmt(b)}`;
const estimate = (b) => calibration.buckets[String(b)] ?? null;
const FLOOR = estimate(1000000).low;
const inTop = (b) => b != null && b <= 1000000;

const STALE_HEARTBEAT = 45 * 1000;
const READOUT_HINT = 'Estimated visits per month';

let host = null;
let tabId = null;
let origin = null;
let summary = '';

// ---------------------------------------------------------------- lookup

const stripWww = (h) => (h.startsWith('www.') ? h.slice(4) : h);

function parents(h) {
  if (/^[\d.]+$/.test(h) || h.includes(':')) return [];
  const labels = h.split('.');
  const out = [];
  for (let i = 1; i < labels.length - 1; i++) out.push(labels.slice(i).join('.'));
  return out;
}

// example.com and www.example.com are separate CrUX origins, but one usually
// redirects to the other. Per month, keep the better rank of the two.
async function lookupSite(bare) {
  const found = (await Promise.all([lookupCrux(bare), lookupCrux(`www.${bare}`)])).filter(Boolean);
  if (!found.length) return null;
  const codes = new Map();
  for (const r of found) {
    r.months.forEach((m, i) => {
      const c = r.codes[i];
      if (c && (!codes.has(m) || c < codes.get(m))) codes.set(m, c);
    });
  }
  return codes;
}

// Returns { codes: Map(month -> bucket code), matched, parent } or null.
async function findCrux(h) {
  const bare = stripWww(h);
  const own = await lookupSite(bare);
  if (own) return { codes: own, matched: bare, parent: false };
  for (const p of parents(bare)) {
    const codes = await lookupSite(p);
    if (codes) return { codes, matched: p, parent: true };
  }
  return null;
}

// Below the top 1M: the site itself, then its parent domains. Returns
// { month, bucket, matched } (bucket null if not ranked), or null if the data
// could not be fetched.
async function findDeep(h) {
  const candidates = [stripWww(h), ...parents(stripWww(h))].slice(0, 3);
  let first = null;
  try {
    for (const site of candidates) {
      const r = await lookupDeep(site);
      first ??= { ...r, matched: site };
      if (r.bucket) return { ...r, matched: site };
    }
  } catch {
    return null;
  }
  return first;
}

async function findTranco(h) {
  for (const candidate of [stripWww(h), ...parents(stripWww(h))]) {
    const rank = await lookupTranco(candidate);
    if (rank) return { rank, matched: candidate };
  }
  return null;
}

// ---------------------------------------------------------------- chart

const SVG = 'http://www.w3.org/2000/svg';
const W = 328;
const H = 148;
const PAD = { l: 34, r: 8, t: 8, b: 20 };

function el(name, attrs = {}, parent) {
  const node = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

function niceStep(x) {
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

function drawChart(points) {
  const svg = $('chart');
  svg.replaceChildren();

  const n = points.length;
  const values = points.map((p) => p.value).filter((v) => v != null);
  const step = niceStep(Math.max(...values, 1) / 3);
  const top = Math.max(step, Math.ceil(Math.max(...values, 1) / step) * step);

  const x = (i) => (n === 1 ? (PAD.l + W - PAD.r) / 2 : PAD.l + (i * (W - PAD.l - PAD.r)) / (n - 1));
  const y = (v) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  const baseY = y(0);

  for (let v = step; values.length && v <= top + 1e-9; v += step) {
    el('line', { class: 'grid', x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v) }, svg);
    el('text', { class: 'axis', x: PAD.l - 6, y: y(v) + 3, 'text-anchor': 'end' }, svg).textContent = fmt(v);
  }
  el('line', { class: 'base', x1: PAD.l, x2: W - PAD.r, y1: baseY, y2: baseY }, svg);
  if (values.length) el('text', { class: 'axis', x: PAD.l - 6, y: baseY + 3, 'text-anchor': 'end' }, svg).textContent = '0';

  points.forEach((p, i) => {
    if (n > 8 && i % 2 !== (n - 1) % 2) return;
    el('text', { class: 'axis', x: x(i), y: H - 5, 'text-anchor': 'middle' }, svg).textContent = monthShort(p.month);
  });

  if (!values.length) {
    el('text', { class: 'empty', x: (PAD.l + W - PAD.r) / 2, y: (PAD.t + baseY) / 2, 'text-anchor': 'middle' }, svg)
      .textContent = 'Not in the top 1M in any month';
  }

  // Split into runs of consecutive listed months.
  const runs = [];
  let run = [];
  points.forEach((p, i) => {
    if (p.value == null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(i);
  });
  if (run.length) runs.push(run);

  for (const r of runs) {
    const line = r.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(points[i].value).toFixed(1)}`).join('');
    if (r.length > 1) {
      el('path', { class: 'area', d: `${line}L${x(r.at(-1)).toFixed(1)},${baseY}L${x(r[0]).toFixed(1)},${baseY}Z` }, svg);
      el('path', { class: 'line', d: line }, svg);
    } else {
      el('circle', { class: 'dot', cx: x(r[0]), cy: y(points[r[0]].value), r: 2.5 }, svg);
    }
  }

  // Hover.
  const guide = el('line', { class: 'guide', y1: PAD.t, y2: baseY, visibility: 'hidden' }, svg);
  const focus = el('circle', { class: 'focus', r: 4, visibility: 'hidden' }, svg);
  const hit = el('rect', { x: PAD.l - 10, y: 0, width: W - PAD.l - PAD.r + 20, height: H, fill: 'transparent' }, svg);
  const readout = $('readout');

  hit.addEventListener('mousemove', (e) => {
    const box = svg.getBoundingClientRect();
    const sx = ((e.clientX - box.left) / box.width) * W;
    const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((sx - PAD.l) / (W - PAD.l - PAD.r)) * (n - 1))));
    const p = points[i];
    const cy = p.value == null ? baseY : y(p.value);

    guide.setAttribute('x1', x(i));
    guide.setAttribute('x2', x(i));
    guide.setAttribute('visibility', 'visible');
    focus.setAttribute('cx', x(i));
    focus.setAttribute('cy', cy);
    focus.setAttribute('visibility', p.value == null ? 'hidden' : 'visible');

    const title = document.createElement('b');
    title.textContent = monthLong(p.month);
    const detail = p.value == null
      ? `not in the top 1M (under ~${fmt(FLOOR)})`
      : `~${fmt(p.value)} visits · ${bucketLabel(p.bucket)} · ${fmt(p.low)}–${fmt(p.high)}`;
    readout.replaceChildren(title, ` ${detail}`);
  });

  hit.addEventListener('mouseleave', () => {
    guide.setAttribute('visibility', 'hidden');
    focus.setAttribute('visibility', 'hidden');
    readout.textContent = READOUT_HINT;
  });
  readout.textContent = READOUT_HINT;
}

// ---------------------------------------------------------------- bug bounty

function node(tag, className, text) {
  const n = document.createElement(tag);
  if (className) n.className = className;
  if (text != null) n.textContent = text;
  return n;
}

function link(href, text, className) {
  const a = node('a', className, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

function row(label, value) {
  const r = node('div', 'row');
  const v = node('span', 'row-value');
  v.append(...value);
  r.append(node('span', 'row-label', label), v);
  return r;
}

const STATUS = {
  in: ['In scope', 'in'],
  policy: ['Policy', ''],
  related: ['Other assets', ''],
  out: ['Out of scope', 'out'],
};
const ORDER = ['in', 'policy', 'related', 'out'];

async function renderPrograms(meta) {
  const box = $('programs');
  box.replaceChildren();
  if (!meta) {
    box.append(node('div', 'row muted', 'Program lists not downloaded yet'));
    return;
  }

  const found = (await lookupPrograms(siteOf(stripWww(host))))
    .map((e) => ({ ...e, status: matchHost(e, host) }))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || b.b - a.b);

  if (!found.length) {
    box.append(node('div', 'row muted', 'No public program found'));
    return;
  }
  for (const e of found.slice(0, 3)) {
    const [label, cls] = STATUS[e.status];
    const r = link(e.u, null, 'row');
    r.title = e.u;
    r.append(node('span', 'row-main', e.n), node('span', 'row-meta', `${e.p} · ${e.b ? 'Bounty' : 'VDP'}`), node('span', `tag ${cls}`, label));
    box.append(r);
  }
  if (found.length > 3) box.append(node('div', 'row muted', `+${found.length - 3} more on this domain`));
}

function contactLink(value) {
  const v = value.trim();
  if (/^mailto:/i.test(v) || /^[^\s/@]+@[^\s/@]+$/.test(v)) {
    const email = v.replace(/^mailto:/i, '');
    return link(`mailto:${email}`, email);
  }
  try {
    const u = new URL(v);
    return link(u.href, `${u.hostname}${u.pathname.replace(/\/$/, '')}`);
  } catch {
    return document.createTextNode(v);
  }
}

async function renderSiteChecks() {
  const box = $('site-checks');
  box.replaceChildren(node('div', 'row muted', 'Checking the site…'));

  let result = null;
  try {
    result = await probe(tabId, origin);
  } catch {
    result = null;
  }
  box.replaceChildren();
  if (!result) {
    box.append(node('div', 'row muted', 'Could not check this page'));
    return;
  }

  const txt = result.securityTxt;
  if (txt) box.append(row('security.txt', [txt.contact[0] ? contactLink(txt.contact[0]) : link(txt.url, 'found')]));

  // The policy named in security.txt comes first.
  const declared = (txt?.policy ?? []).filter((u) => /^https?:/i.test(u)).map((url) => ({ url, title: '' }));
  const pages = [...declared, ...result.pages, ...result.links.map((l) => ({ url: l.href, title: l.label }))];
  // Same page found several ways: keep the first, with the best title.
  const unique = new Map();
  for (const p of pages) {
    const key = p.url.replace(/\/+$/, '').toLowerCase();
    const known = unique.get(key);
    if (!known) unique.set(key, { ...p });
    else if (!known.title) known.title = p.title;
  }
  const shown = [...unique.values()].slice(0, 1);
  shown.forEach((p) => {
    let text = p.title;
    try {
      const u = new URL(p.url);
      text = text || `${u.hostname}${u.pathname.replace(/\/$/, '')}`;
    } catch {}
    box.append(row('Policy page', [link(p.url, text)]));
  });

  if (!txt && !shown.length) box.append(node('div', 'row muted', 'No security.txt or disclosure page found'));
}

function renderDorks() {
  const site = siteOf(stripWww(host));
  const brand = site.split('.')[0];
  const google = (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  const box = $('dorks');
  box.replaceChildren(
    'Search ',
    link(google(`site:${site} ("vulnerability disclosure" OR "responsible disclosure" OR "security.txt" OR "report a vulnerability")`), 'policy'),
    ' · ',
    link(google(`"${site}" ("bug bounty" OR "vulnerability disclosure program")`), 'bug bounty'),
    ' · ',
    link(google(`"${brand}" (site:hackerone.com OR site:bugcrowd.com OR site:intigriti.com OR site:yeswehack.com)`), 'platforms'),
  );
}

// ---------------------------------------------------------------- render

function show(view) {
  for (const v of ['main', 'setup', 'empty']) $(`view-${v}`).hidden = v !== view;
}

async function renderMain(cruxMeta) {
  const months = cruxMeta.months;
  const [crux, tranco] = await Promise.all([findCrux(host), findTranco(host)]);

  const points = months.map((month) => {
    const bucket = bucketOf(crux?.codes.get(month) ?? 0);
    const e = bucket ? estimate(bucket) : null;
    return { month, bucket, value: e?.visits ?? null, low: e?.low, high: e?.high };
  });

  const last = points.at(-1);
  const prev = points.at(-2);
  let matched = crux?.parent ? crux.matched : null;

  // Not in the top 1M this month: look further down the CrUX ranking.
  const deep = last.value == null ? await findDeep(host) : null;
  const deepPoint = deep?.bucket && points.find((p) => p.month === deep.month);
  if (deepPoint) {
    Object.assign(deepPoint, { bucket: deep.bucket, value: estimate(deep.bucket).visits,
      low: estimate(deep.bucket).low, high: estimate(deep.bucket).high });
    matched = deep.matched === stripWww(host) ? null : deep.matched;
  }
  const unranked = last.value == null && deep != null && !deep.bucket;

  $('month').textContent = monthLong(last.month);

  if (last.value != null) {
    $('value').textContent = `~${fmt(last.value)}`;
    $('range').textContent = `likely ${fmt(last.low)} – ${fmt(last.high)}`;
  } else if (unranked) {
    $('value').textContent = 'Not ranked';
    $('range').textContent = 'too little Chrome traffic to be ranked, likely under ~5K';
  } else {
    $('value').textContent = `< ${fmt(FLOOR)}`;
    $('range').textContent = 'not in the CrUX top 1M';
  }

  const delta = $('delta');
  delta.className = '';
  delta.textContent = '';
  if (prev && prev.bucket !== last.bucket && (prev.bucket || inTop(last.bucket))) {
    const name = monthShort(prev.month);
    if (!prev.bucket) {
      delta.textContent = 'new in top 1M';
      delta.className = 'up';
    } else if (!last.bucket) {
      delta.textContent = `was ${bucketLabel(prev.bucket)} in ${name}`;
      delta.className = 'down';
    } else {
      const up = last.bucket < prev.bucket;
      delta.textContent = `${up ? '▲' : '▼'} from ${bucketLabel(prev.bucket)} in ${name}`;
      delta.className = up ? 'up' : 'down';
    }
  }

  const note = $('note');
  note.hidden = !matched;
  if (matched) note.textContent = `${host} is not listed on its own. Showing ${matched}.`;

  drawChart(points);

  const listed = points.filter((p) => inTop(p.bucket)).length;
  $('crux-rank').textContent = last.bucket ? bucketLabel(last.bucket) : unranked ? 'Not ranked' : 'Not listed';
  $('tranco-rank').textContent = tranco ? `#${whole.format(tranco.rank)}` : 'Not listed';
  $('tranco-rank').title = tranco ? `Tranco rank of ${tranco.matched}` : '';
  $('listed').textContent = `${listed} of ${months.length} mo`;

  const subject = matched ? `${host} (via ${matched})` : host;
  summary = last.value != null
    ? `${subject}: ~${fmt(last.value)} visits/month (likely ${fmt(last.low)}–${fmt(last.high)}), ` +
      `CrUX ${bucketLabel(last.bucket)} in ${monthLong(last.month)}` +
      (tranco ? `, Tranco #${whole.format(tranco.rank)}` : '')
    : unranked
      ? `${subject}: not ranked by CrUX in ${monthLong(last.month)}, likely under ~5K visits/month`
      : `${subject}: under ~${fmt(FLOOR)} visits/month (not in the CrUX top 1M, ${monthLong(last.month)})`;
  $('copy').hidden = false;
}

function renderStatus(status, crux) {
  const running = status?.running && Date.now() - status.heartbeat < STALE_HEARTBEAT;
  $('refresh').classList.toggle('spin', !!running);
  $('refresh').disabled = !!running;

  const out = $('status');
  out.replaceChildren();
  out.title = '';
  if (running && status.steps) {
    const pct = Math.round((status.fraction ?? 0) * 100);
    out.textContent = `Updating ${status.step}/${status.steps} · ${pct}%`;
    out.title = status.label;
  } else if (status?.error) {
    const msg = document.createElement('span');
    msg.className = 'error';
    msg.textContent = 'Update failed · ';
    msg.title = status.error;
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => requestSync(true));
    out.append(msg, retry);
  }

  if (!crux?.months?.length) {
    const overall = running && status.steps ? (status.step - 1 + (status.fraction ?? 0)) / status.steps : 0;
    $('setup-bar').style.width = `${Math.round(overall * 100)}%`;
    $('setup-label').textContent = running
      ? `${status.label || 'Starting'}${status.steps ? ` · step ${status.step} of ${status.steps}` : ''}`
      : status?.error
        ? status.error
        : 'Waiting to start…';
  }
  return running;
}

async function render({ lookup = true } = {}) {
  const { crux, status, programs } = await ext.storage.local.get(['crux', 'status', 'programs']);
  const running = renderStatus(status, crux);

  if (!host) return show('empty');
  if (!crux?.months?.length) {
    const access = await ext.permissions.contains({ origins: ORIGINS });
    $('grant').hidden = access;
    if (!access) $('setup-label').textContent = 'The extension needs access to the two download sites.';
    else if (!running) requestSync(false);
    return show('setup');
  }
  if (lookup) {
    show('main');
    await Promise.all([renderMain(crux), renderPrograms(programs)]);
  }
}

function requestSync(force) {
  ext.runtime.sendMessage({ type: 'sync', force }).catch(() => {});
}

// ---------------------------------------------------------------- init

async function init() {
  const [tab] = await ext.tabs.query({ active: true, currentWindow: true });
  try {
    const url = new URL(tab?.url ?? '');
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      host = url.hostname.toLowerCase();
      origin = url.origin;
      tabId = tab.id;
    }
  } catch {
    host = null;
  }

  $('host').textContent = host ?? 'No website';
  if (host && /^(https?:|data:image\/)/.test(tab?.favIconUrl ?? '')) {
    $('favicon').src = tab.favIconUrl;
    $('favicon').hidden = false;
    $('favicon').onerror = () => ($('favicon').hidden = true);
  }

  $('refresh').addEventListener('click', () => requestSync(true));
  $('grant').addEventListener('click', () => {
    // Must run directly in the click handler to count as a user action.
    ext.permissions.request({ origins: ORIGINS }).then((ok) => ok && render());
  });
  $('copy').addEventListener('click', async () => {
    await navigator.clipboard.writeText(summary);
    $('copy').classList.add('done');
    setTimeout(() => $('copy').classList.remove('done'), 1200);
  });

  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    render({ lookup: 'crux' in changes || 'tranco' in changes || 'programs' in changes });
  });

  await render();
  if (host) {
    renderDorks();
    renderSiteChecks();
  }
  requestSync(false);
}

init();
