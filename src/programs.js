// Public bug bounty / VDP programs, indexed by site (registrable domain).
//
// Each indexed entry: { p: platform, n: name, u: url, b: offers bounty,
//                       i: in-scope patterns, o: out-of-scope patterns }
// Patterns are hostnames, or "*.example.com" for wildcards.

const BTD = 'https://raw.githubusercontent.com/arkadiyt/bounty-targets-data/main/data/';
export const SOURCES = {
  hackerone: `${BTD}hackerone_data.json`,
  bugcrowd: `${BTD}bugcrowd_data.json`,
  intigriti: `${BTD}intigriti_data.json`,
  yeswehack: `${BTD}yeswehack_data.json`,
  diodb: 'https://raw.githubusercontent.com/disclose/diodb/master/program-list.json',
  chaos: 'https://raw.githubusercontent.com/projectdiscovery/public-bugbounty-programs/main/dist/data.json',
};

// Two-label public suffixes common enough to matter. Not a full list.
const SECOND_LEVEL = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'gov.au', 'co.nz',
  'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.mx', 'co.in', 'co.za', 'com.sg', 'com.tr', 'com.cn',
  'com.hk', 'com.tw', 'co.kr', 'co.il', 'com.ar', 'com.co', 'com.my', 'com.ph', 'com.vn', 'co.id',
  'com.ua', 'com.pl', 'com.es', 'co.th', 'com.pk', 'com.eg', 'com.sa', 'gov.in',
]);

export function siteOf(host) {
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const last2 = labels.slice(-2).join('.');
  return SECOND_LEVEL.has(last2) ? labels.slice(-3).join('.') : last2;
}

const NOT_TLD = new Set(['html', 'htm', 'php', 'js', 'json', 'txt', 'xml', 'png', 'jpg', 'jpeg', 'gif',
  'svg', 'md', 'apk', 'ipa', 'exe', 'zip', 'pdf', 'aspx', 'asp', 'jsp', 'css', 'git', 'yaml', 'yml']);
const HOST_RX = /(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}(?![a-z0-9-])/g;

// Hostname patterns found in a scope string like "https://*.example.com/path".
export function hostsIn(text) {
  const s = String(text).toLowerCase();
  const out = [];
  for (const m of s.matchAll(HOST_RX)) {
    const host = m[0];
    if (NOT_TLD.has(host.slice(host.lastIndexOf('.') + 1))) continue;
    const before = s[m.index - 1];
    out.push(before === '*' || before === '.' || before === '>' ? `*.${host}` : host);
  }
  return out;
}

const PLATFORM_HOSTS = {
  'hackerone.com': 'HackerOne',
  'bugcrowd.com': 'Bugcrowd',
  'intigriti.com': 'Intigriti',
  'yeswehack.com': 'YesWeHack',
  'hackenproof.com': 'HackenProof',
  'immunefi.com': 'Immunefi',
  'openbugbounty.org': 'Open Bug Bounty',
  'federacy.com': 'Federacy',
};

// Hosts that hold policies for many companies: never index a site under them.
const SHARED_HOSTS = new Set([...Object.keys(PLATFORM_HOSTS), 'github.com', 'gitlab.com', 'google.com',
  'notion.site', 'medium.com', 'zendesk.com', 'atlassian.net', 'gitbook.io', 'freshdesk.com',
  'responsibledisclosure.com', 'hackerone.net', 'bugcrowdusercontent.com']);

const hostOf = (url) => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
};

const platformOf = (url) => PLATFORM_HOSTS[siteOf(hostOf(url))] ?? siteOf(hostOf(url));

const SCOPE_TYPES = new Set(['url', 'wildcard', 'api', 'domain', 'website', 'web-application', 'application']);

export function buildIndex(data) {
  const index = new Map();

  const entry = (site, prog, create = true) => {
    if (!site.includes('.')) return null;
    if (!create) return index.get(site)?.get(prog.u) ?? null;
    let bySite = index.get(site);
    if (!bySite) index.set(site, (bySite = new Map()));
    let e = bySite.get(prog.u);
    if (!e) bySite.set(prog.u, (e = { ...prog, i: new Set(), o: new Set() }));
    return e;
  };

  const addScope = (prog, targets, field) => {
    for (const [list, key] of [[targets.in_scope, 'i'], [targets.out_of_scope, 'o']]) {
      for (const t of list ?? []) {
        if (!SCOPE_TYPES.has(String(t.asset_type ?? t.type ?? '').toLowerCase())) continue;
        if (key === 'i' && t.eligible_for_submission === false) continue;
        const raw = String(field(t)).toLowerCase();
        for (const pattern of hostsIn(raw)) {
          const site = siteOf(pattern.replace(/^\*\./, ''));
          // On a shared host (github.com, google.com...) only the host's own
          // program counts: others list it for a repo or a hosted page.
          if (SHARED_HOSTS.has(site) && !`${prog.n} ${prog.u}`.toLowerCase().includes(site.split('.')[0])) continue;
          // Out-of-scope lists name third-party hosts too: only attach them to a
          // site the program already has in scope.
          entry(site, prog, key === 'i')?.[key].add(pattern);
        }
      }
    }
  };

  for (const p of data.hackerone ?? []) {
    if (p.submission_state !== 'open') continue;
    addScope({ p: 'HackerOne', n: p.name, u: p.url, b: !!p.offers_bounties }, p.targets, (t) => t.asset_identifier);
  }
  for (const p of data.bugcrowd ?? []) {
    addScope({ p: 'Bugcrowd', n: p.name, u: p.url, b: (p.max_payout ?? 0) > 0 }, p.targets, (t) => `${t.target} ${t.uri ?? ''}`);
  }
  for (const p of data.intigriti ?? []) {
    if (p.status !== 'open') continue;
    addScope({ p: 'Intigriti', n: p.name, u: p.url, b: (p.max_bounty?.value ?? 0) > 0 }, p.targets, (t) => t.endpoint);
  }
  for (const p of data.yeswehack ?? []) {
    if (p.disabled) continue;
    const url = `https://yeswehack.com/programs/${p.id}`;
    addScope({ p: 'YesWeHack', n: p.name, u: url, b: (p.max_bounty ?? 0) > 0 }, p.targets, (t) => t.target);
  }

  const known = new Set();
  for (const bySite of index.values()) for (const url of bySite.keys()) known.add(url);

  for (const p of data.diodb ?? []) {
    if (!p.policy_url) continue;
    const prog = { p: 'Self-hosted', n: p.program_name?.trim() || hostOf(p.policy_url), u: p.policy_url, b: p.offers_bounty === 'yes' };
    for (const url of [p.policy_url, p.securitytxt_url]) {
      const site = url && siteOf(hostOf(url));
      if (site && !SHARED_HOSTS.has(site)) entry(site, prog);
    }
  }
  for (const p of data.chaos?.programs ?? []) {
    if (!p.url || known.has(p.url)) continue;
    const prog = { p: platformOf(p.url), n: p.name, u: p.url, b: !!p.bounty };
    for (const d of p.domains ?? []) {
      const site = siteOf(d.toLowerCase());
      if (!SHARED_HOSTS.has(site)) entry(site, prog);
    }
  }

  return [...index].map(([site, bySite]) => [
    site,
    [...bySite.values()].map((e) => ({ ...e, i: [...e.i].slice(0, 60), o: [...e.o].slice(0, 60) })),
  ]);
}

// in | out | related (program lists other assets of this site) | policy (no scope data)
export function matchHost(e, host) {
  const bare = host.startsWith('www.') ? host.slice(4) : host;
  const exact = (p) => !p.startsWith('*.') && (p === host || p === bare || p === `www.${bare}`);
  const wild = (p) => p.startsWith('*.') && (host === p.slice(2) || host.endsWith(p.slice(1)));
  if (e.o.some(exact)) return 'out';
  if (e.i.some(exact)) return 'in';
  if (e.o.some(wild)) return 'out';
  if (e.i.some(wild)) return 'in';
  return e.i.length || e.o.length ? 'related' : 'policy';
}
