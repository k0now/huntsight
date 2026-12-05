// Looks for a disclosure policy on the open site: links on the page,
// security.txt, and the most common policy paths. About 13 small GET requests,
// sent from the page without cookies. Results are cached per origin.

import { ext } from './ext.js';

const CACHE_TTL = 6 * 3600 * 1000;

// Runs inside the page, so it must not use anything from this module.
async function probeSite() {
  const get = globalThis.content?.fetch ? (u, o) => globalThis.content.fetch(u, o) : (u, o) => fetch(u, o);
  const opts = () => ({ credentials: 'omit', redirect: 'follow', signal: AbortSignal.timeout(6000) });
  const POLICY = /vulnerabilit(y|ies) disclosure|responsible disclosure|coordinated disclosure|bug ?bount(y|ies)|security\.txt|report (a )?(security|vulnerabilit)/i;
  const out = { links: [], securityTxt: null, pages: [] };

  const seen = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    if (out.links.length >= 3) break;
    const href = a.href;
    if (!/^https?:/.test(href) || seen.has(href)) continue;
    const label = (a.textContent || '').replace(/\s+/g, ' ').trim();
    // Footer links are short; long labels are usually marketing cards.
    if (label.length > 40) continue;
    let path = '';
    try {
      path = decodeURIComponent(new URL(href).pathname);
    } catch {}
    if (POLICY.test(`${label} ${path.replace(/[-_/]+/g, ' ')}`)) {
      seen.add(href);
      out.links.push({ label: label.slice(0, 60), href });
    }
  }

  for (const path of ['/.well-known/security.txt', '/security.txt']) {
    try {
      const r = await get(path, opts());
      if (!r.ok || (r.headers.get('content-type') || '').includes('html')) continue;
      const text = (await r.text()).slice(0, 32768);
      if (!/^\s*contact\s*:/im.test(text)) continue;
      const fields = {};
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^\s*([a-z-]+)\s*:\s*(\S.*?)\s*$/i);
        if (m) (fields[m[1].toLowerCase()] ??= []).push(m[2]);
      }
      out.securityTxt = { url: r.url, contact: fields.contact ?? [], policy: fields.policy ?? [] };
      break;
    } catch {}
  }

  // Many sites answer 200 for any path. A made-up path gives the baseline.
  let baseline = null;
  try {
    const r = await get(`/k0n-visitor-${Math.random().toString(36).slice(2)}`, opts());
    if (r.ok) baseline = (await r.text()).length;
  } catch {}

  // The most common self-hosted policy paths in disclose.io's program list.
  const paths = ['/security', '/vulnerability-disclosure-policy', '/responsible-disclosure',
    '/vulnerability-disclosure', '/disclosure', '/vdp', '/vrp', '/bug-bounty', '/security-policy',
    '/trust/security/report-a-vulnerability'];
  const pages = await Promise.all(paths.map(async (path) => {
    try {
      const r = await get(path, opts());
      if (!r.ok || !(r.headers.get('content-type') || '').includes('html')) return null;
      const html = await r.text();
      if (baseline != null && Math.abs(html.length - baseline) < baseline * 0.02) return null;
      if (new URL(r.url).pathname.replace(/\/+$/, '') === '') return null;
      const finalPath = new URL(r.url).pathname;
      const title = (html.match(/<title[^>]*>([^<]*)/i)?.[1] || '')
        .replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
      const text = html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ');
      // A redirect to another page only counts if that page is clearly a policy.
      const named = POLICY.test(`${title} ${finalPath.replace(/[-_/]+/g, ' ')}`);
      const direct = finalPath.replace(/\/+$/, '') === path;
      if (!named && !(direct && POLICY.test(text))) return null;
      return { url: r.url, title: title.slice(0, 80) };
    } catch {
      return null;
    }
  }));
  const urls = new Set();
  out.pages = pages.filter((p) => p && !urls.has(p.url) && urls.add(p.url));
  return out;
}

export async function probe(tabId, origin) {
  const key = `probe:${origin}`;
  const cached = (await ext.storage.session.get(key))[key];
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.result;

  const [frame] = await ext.scripting.executeScript({ target: { tabId }, func: probeSite });
  const result = frame?.result ?? null;
  if (result) await ext.storage.session.set({ [key]: { at: Date.now(), result } });
  return result;
}
