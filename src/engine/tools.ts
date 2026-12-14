// Agent tools: web_search, fetch_page (sandboxed), and helpers (html-to-text, private-address check).

import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { LookupAddress } from 'node:dns';
import { filterResults } from './searchfilter.ts';
import { braveKey, braveRequest } from './brave.ts';
import { preferredEngine, searxngUsable } from './services.ts';
import type { Provider } from './services.ts';

// ---------- private address detection ----------

function parseV4(s: string): number[] | null {
  const p = s.split('.');
  if (p.length !== 4) return null;
  const n = p.map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  return n.some((x) => !(x >= 0 && x <= 255)) ? null : n;
}

function blockedV4(b: number[]): boolean {
  const [a, c, d] = b;
  return (
    a === 0 || // "this" network
    a === 10 ||
    (a === 100 && c >= 64 && c <= 127) || // CGNAT
    a === 127 ||
    (a === 169 && c === 254) || // link-local, cloud metadata
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 0 && d === 0) || // 192.0.0.0/24
    (a === 192 && c === 0 && d === 2) || // TEST-NET-1
    (a === 192 && c === 168) ||
    (a === 198 && (c === 18 || c === 19)) || // benchmarking
    (a === 198 && c === 51 && d === 100) || // TEST-NET-2
    (a === 203 && c === 0 && d === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

function parseV6(s: string): number[] | null {
  let str = s;
  const tail4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(str);
  if (tail4) {
    const v4 = parseV4(tail4[1]);
    if (!v4) return null;
    str = str.slice(0, -tail4[1].length) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  let groups: string[];
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...Array(fill).fill('0'), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    const v = parseInt(g, 16);
    bytes.push(v >> 8, v & 255);
  }
  return bytes;
}

/**
 * true when the address must not be fetched: loopback, private, link-local,
 * unique-local, multicast, reserved, or anything that is not a valid IP literal
 * (fail closed). IPv4-mapped / NAT64 / 6to4 IPv6 forms are judged by the embedded IPv4.
 */
export function isPrivateAddress(addr: string): boolean {
  let a = String(addr).trim();
  if (a.startsWith('[') && a.endsWith(']')) a = a.slice(1, -1);
  const zone = a.indexOf('%');
  if (zone >= 0) a = a.slice(0, zone);
  const fam = isIP(a);
  if (fam === 4) {
    const v4 = parseV4(a);
    return !v4 || blockedV4(v4);
  }
  if (fam === 6) {
    const b = parseV6(a);
    if (!b) return true;
    const zeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
    if (zeroTo(10) && b[10] === 0xff && b[11] === 0xff) return blockedV4(b.slice(12)); // ::ffff:a.b.c.d
    if (zeroTo(12)) return true; // ::, ::1, deprecated IPv4-compatible
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
      if (b.slice(4, 12).every((x) => x === 0)) return blockedV4(b.slice(12)); // 64:ff9b::/96 NAT64
      return true; // 64:ff9b:1::/48 local use
    }
    if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return true; // 100::/64 discard
    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return true; // Teredo
    if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // documentation
    if (b[0] === 0x20 && b[1] === 0x02) return blockedV4(b.slice(2, 6)); // 6to4
    if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
    if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // fec0::/10 site-local
    if (b[0] === 0xff) return true; // multicast
    return false;
  }
  return true;
}

// ---------- html to text ----------

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', copy: '©', reg: '®', trade: '™', bull: '•',
  middot: '·', laquo: '«', raquo: '»', euro: '€', deg: '°', times: '×', shy: '',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, g: string) => {
    if (g[0] === '#') {
      const code = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
      if (!Number.isFinite(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
      return String.fromCodePoint(code);
    }
    const v = ENTITIES[g.toLowerCase()];
    return v === undefined ? m : v;
  });
}

export function extractTitle(html: string): string {
  const m = /<title\b[^>]*>([^<]*)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : '';
}

export function htmlToText(html: string): string {
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  for (const tag of ['script', 'style', 'noscript', 'svg', 'template', 'head', 'iframe', 'object']) {
    // `|$`: an element that is never closed is dropped to the end, in one pass (without it every unclosed tag rescans the page)
    s = s.replace(new RegExp(`<${tag}\\b[\\s\\S]*?(?:</${tag}\\s*>|$)`, 'gi'), ' ');
  }
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<h[1-6]\b[^>]*>/gi, '\n\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n- ');
  s = s.replace(/<\/(p|div|h[1-6]|ul|ol|tr|table|section|article|header|footer|main|nav|aside|blockquote|pre|form|figure|figcaption|dd|dt|dl)\s*>/gi, '\n');
  s = s.replace(/<\/t[dh]\s*>/gi, ' ');
  s = s.replace(/<[^<>]*>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t\f\v ​]+/g, ' ');
  s = s
    .split('\n')
    .map((l) => l.trim())
    .join('\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

// ---------- fetch_page ----------

export interface FetchedPage {
  url: string;
  title: string;
  text: string;
  /** publication date found in page metadata (meta tags, JSON-LD, <time>), if any */
  dateHint?: string;
}

/** Looks for a publication date in HTML metadata. Returns the raw date string or ''. */
export function extractDateHint(html: string): string {
  const head = html.slice(0, 200_000);
  const pats = [
    /<meta\b[^>]*(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate|publishdate|DC\.date\.issued)["'][^>]*content=["']([^"']{4,40})["']/i,
    /<meta\b[^>]*content=["']([^"']{4,40})["'][^>]*(?:property|name|itemprop)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate|publishdate|DC\.date\.issued)["']/i,
    /"datePublished"\s*:\s*"([^"]{4,40})"/i,
    /<time\b[^>]*datetime=["']([^"']{4,40})["']/i,
  ];
  for (const re of pats) {
    const m = re.exec(head);
    if (m && /\d{4}/.test(m[1])) return m[1].trim();
  }
  return '';
}

const MAX_BODY = 2 * 1024 * 1024;
/** extracted page text kept for the engine (the page reader sees only the best ~5000 chars of it, see pages.ts) */
const MAX_TEXT = 60000;
const MAX_REDIRECTS = 5;
/** deadline for one fetch_page call including redirects */
export const FETCH_TIMEOUT_MS = 25000;

/** DNS lookup that refuses private results; used by the request itself so there is no check/use gap. */
function safeLookup(
  hostname: string,
  options: unknown,
  cb: (err: Error | null, address?: string | LookupAddress[], family?: number) => void,
): void {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length) return cb(new Error(`no address for ${hostname}`));
    const bad = addrs.find((a) => isPrivateAddress(a.address));
    if (bad) return cb(new Error(`blocked: ${hostname} resolves to a private address (${bad.address})`));
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
    if (all) cb(null, addrs);
    else cb(null, addrs[0].address, addrs[0].family);
  });
}

interface Hop {
  status: number;
  location?: string;
  contentType?: string;
  body?: Buffer;
}

interface HopOpts {
  /** accepted response media types (default: text/html and text/plain) */
  mimes?: string[];
  accept?: string;
  /** only used in the "timed out after Ns" message */
  timeoutMs?: number;
}

function requestOnce(u: URL, deadline: number, opts: HopOpts = {}): Promise<Hop> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new Error('timed out'));
    const mimes = opts.mimes ?? ['text/html', 'text/plain'];
    const lib = u.protocol === 'https:' ? https : http;
    const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, remaining);
    const fail = (e: unknown) => {
      clearTimeout(timer);
      reject(timedOut ? new Error(`timed out after ${Math.round((opts.timeoutMs ?? FETCH_TIMEOUT_MS) / 1000)}s`) : e instanceof Error ? e : new Error(String(e)));
    };
    const req = lib.request(
      {
        protocol: u.protocol,
        hostname: host,
        port: u.port || undefined,
        path: u.pathname + u.search,
        method: 'GET',
        lookup: safeLookup as unknown as http.RequestOptions['lookup'],
        signal: ac.signal,
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; local-research-agents/0.1; research agent)',
          accept: opts.accept ?? 'text/html,text/plain;q=0.9',
          'accept-encoding': 'identity',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          clearTimeout(timer);
          return resolve({ status, location: String(res.headers.location) });
        }
        if (status < 200 || status >= 300) {
          res.destroy();
          return fail(new Error(`HTTP ${status}`));
        }
        const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
        const mime = contentType.split(';')[0].trim();
        if (!mimes.includes(mime)) {
          res.destroy();
          return fail(new Error(`unsupported content type: ${mime || 'none'}`));
        }
        const enc = String(res.headers['content-encoding'] ?? 'identity').toLowerCase();
        if (enc !== 'identity') {
          res.destroy();
          return fail(new Error(`unsupported content-encoding: ${enc}`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve({ status, contentType, body: Buffer.concat(chunks).subarray(0, MAX_BODY) });
        };
        res.on('data', (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size >= MAX_BODY) {
            done();
            res.destroy();
          }
        });
        res.on('end', done);
        res.on('close', done);
        res.on('error', (e) => {
          if (!finished) fail(e);
        });
      },
    );
    req.on('error', fail);
    req.end();
  });
}

function decodeBody(buf: Buffer, contentType: string): string {
  const m = /charset=["']?([\w-]+)/i.exec(contentType) ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'));
  if (m) {
    try {
      return new TextDecoder(m[1]).decode(buf);
    } catch {
      /* unknown charset: fall back to utf-8 */
    }
  }
  return new TextDecoder('utf-8').decode(buf);
}

let fetchOverride: ((url: string) => Promise<FetchedPage>) | null = null;
let searchOverride: ((query: string) => Promise<SearchResult[]>) | null = null;
let httpOverride: ((url: string) => Promise<string>) | null = null;
/** true once any override is installed: tests never reach the network, so a source without a fake fails soft instead */
let overridesActive = false;
/** Tests only: replace the network tools with fakes. Call with no argument to restore. `httpGet` fakes the extra search sources (arXiv, OpenAlex, HN). */
export function setToolOverrides(o?: {
  fetchPage?: (url: string) => Promise<FetchedPage>;
  webSearch?: (query: string) => Promise<SearchResult[]>;
  httpGet?: (url: string) => Promise<string>;
}): void {
  fetchOverride = o?.fetchPage ?? null;
  searchOverride = o?.webSearch ?? null;
  httpOverride = o?.httpGet ?? null;
  overridesActive = !!(fetchOverride || searchOverride || httpOverride);
}

/**
 * Sandboxed plain GET for the fixed public search APIs: same private-address protection and redirect handling as
 * fetch_page, http/https only, 2 MB cap, JSON/XML/text only. Returns the body text.
 */
export async function httpGetText(rawUrl: string, o: { timeoutMs?: number; accept?: string } = {}): Promise<string> {
  if (httpOverride) return httpOverride(rawUrl);
  if (overridesActive) throw new Error('network access is disabled while tool overrides are installed');
  const timeoutMs = o.timeoutMs ?? 15000;
  const deadline = Date.now() + timeoutMs;
  let u = new URL(rawUrl);
  const hopOpts: HopOpts = {
    mimes: ['application/json', 'application/atom+xml', 'application/xml', 'text/xml', 'text/plain', 'text/html'],
    accept: o.accept ?? 'application/json,application/atom+xml,application/xml;q=0.9,text/plain;q=0.8',
    timeoutMs,
  };
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`only http and https URLs are allowed (got ${u.protocol})`);
    const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
    if (isIP(host) && isPrivateAddress(host)) throw new Error(`blocked: ${host} is a private address`);
    const r = await requestOnce(u, deadline, hopOpts);
    if (r.location) {
      u = new URL(r.location, u);
      continue;
    }
    return decodeBody(r.body ?? Buffer.alloc(0), r.contentType ?? '');
  }
  throw new Error('too many redirects');
}

export async function fetchPage(rawUrl: string): Promise<FetchedPage> {
  if (fetchOverride) return fetchOverride(rawUrl);
  const deadline = Date.now() + FETCH_TIMEOUT_MS;
  let u: URL;
  try {
    u = new URL(String(rawUrl).trim());
  } catch {
    throw new Error('invalid URL');
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`only http and https URLs are allowed (got ${u.protocol})`);
    if (u.username || u.password) throw new Error('URLs with credentials are not allowed');
    const host = u.hostname.startsWith('[') ? u.hostname.slice(1, -1) : u.hostname;
    if (isIP(host) && isPrivateAddress(host)) throw new Error(`blocked: ${host} is a private address`);
    const r = await requestOnce(u, deadline);
    if (r.location) {
      if (hop === MAX_REDIRECTS) throw new Error('too many redirects');
      try {
        u = new URL(r.location, u);
      } catch {
        throw new Error('invalid redirect location');
      }
      continue;
    }
    const raw = decodeBody(r.body ?? Buffer.alloc(0), r.contentType ?? '');
    const isHtml = (r.contentType ?? '').startsWith('text/html');
    const title = isHtml ? extractTitle(raw) : '';
    let text = isHtml ? htmlToText(raw) : raw.replace(/\r\n/g, '\n').trim();
    if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + '\n[truncated]';
    const dateHint = isHtml ? extractDateHint(raw) : '';
    return dateHint ? { url: u.href, title, text, dateHint } : { url: u.href, title, text };
  }
  throw new Error('too many redirects');
}

// ---------- web_search ----------

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  /** where the result came from: "web" (or absent) for the search provider, else a label such as "arXiv", "OpenAlex", "HN" */
  source?: string;
  /** publication date or year when the source gives one */
  published?: string;
}

function ddgTarget(href: string): string {
  let h = decodeEntities(href);
  if (h.startsWith('//')) h = 'https:' + h;
  try {
    const u = new URL(h, 'https://duckduckgo.com');
    const t = u.searchParams.get('uddg');
    if (t) return t;
    if (u.hostname.endsWith('duckduckgo.com')) return ''; // ads and internal links
    return u.href;
  } catch {
    return '';
  }
}

export function parseDdgHtml(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  let last: SearchResult | null = null;
  while ((m = re.exec(html))) {
    const attrs = m[1];
    const cls = /class\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
    if (/\bresult__a\b/.test(cls)) {
      const href = /href\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '';
      const url = ddgTarget(href);
      const title = htmlToText(m[2]).replace(/\s+/g, ' ');
      last = url && title ? { title, url, snippet: '' } : null;
      if (last) results.push(last);
    } else if (/\bresult__snippet\b/.test(cls) && last && !last.snippet) {
      last.snippet = htmlToText(m[2]).replace(/\s+/g, ' ');
    }
  }
  return results;
}

/** The hidden fields of DuckDuckGo's "Next" form (page 2 is a POST with these), or null when there is no next page. */
export function parseDdgNext(html: string): Record<string, string> | null {
  for (const f of html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)) {
    const inner = f[1];
    if (!/value\s*=\s*["']Next["']/i.test(inner)) continue;
    const fields: Record<string, string> = {};
    for (const inp of inner.matchAll(/<input\b([^>]*)>/gi)) {
      const name = /name\s*=\s*["']([^"']*)["']/i.exec(inp[1])?.[1];
      const value = /value\s*=\s*["']([^"']*)["']/i.exec(inp[1])?.[1] ?? '';
      const type = /type\s*=\s*["']([^"']*)["']/i.exec(inp[1])?.[1]?.toLowerCase();
      if (name && type !== 'submit') fields[name] = decodeEntities(value);
    }
    return fields.q && fields.s ? fields : null;
  }
  return null;
}

/** raw results requested from the search backend; the engine's filter (searchfilter.ts) keeps the best */
const SEARCH_FETCH = 30;
/** a second DuckDuckGo page is requested when the first has fewer results than this after the engine's filter */
const MIN_FIRST_PAGE = 8;
const BACKOFF_MS = 2000;

/** thrown when the search provider keeps answering 202/429 after one retry */
export class SearchRateLimited extends Error {
  constructor(provider: string, status: number, detail?: string) {
    super(detail ? `${provider}: ${detail}` : `${provider} is rate-limiting this client (HTTP ${status})`);
    this.name = 'SearchRateLimited';
  }
}

let backoffMs = BACKOFF_MS;
/** Tests only: shorten the 2 s back-off. */
export function setBackoffMs(ms: number): void {
  backoffMs = ms;
}

const DDG_HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; local-research-agents/0.1; research agent)', accept: 'text/html' };

/** One DuckDuckGo request; on HTTP 202 or 429 waits and retries once, then throws SearchRateLimited. */
async function ddgRequest(init: () => Promise<Response>, notice?: (msg: string) => void): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await init();
    if (res.status === 202 || res.status === 429) {
      if (attempt === 0) {
        notice?.(`search provider answered HTTP ${res.status}; waiting ${Math.round(backoffMs / 1000)}s and retrying once`);
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      throw new SearchRateLimited('DuckDuckGo', res.status);
    }
    if (!res.ok) throw new Error(`DuckDuckGo answered HTTP ${res.status}`);
    return res.text();
  }
}

async function searxngSearch(query: string, signal: AbortSignal): Promise<SearchResult[]> {
  const base = process.env.LRA_SEARXNG_URL || 'http://localhost:8080';
  const url = new URL('/search', base);
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
  if (res.status === 429) throw new SearchRateLimited('SearXNG', 429);
  if (!res.ok) throw new Error(`SearXNG answered HTTP ${res.status}`);
  const j = (await res.json()) as { results?: { title?: string; url?: string; content?: string }[]; unresponsive_engines?: unknown };
  // nothing found AND the engines behind SearXNG failed (blocked, rate-limited, timed out): that is an outage, not an empty answer
  const down = Array.isArray(j.unresponsive_engines) ? j.unresponsive_engines.map((e) => (Array.isArray(e) ? e.map(String).join(' ') : String(e))).filter(Boolean) : [];
  if (!(j.results ?? []).length && down.length) throw new SearchRateLimited('SearXNG', 0, `no engine answered (${down.slice(0, 4).join(', ').slice(0, 160)})`);
  return (j.results ?? [])
    .filter((r) => r.url && r.title)
    .slice(0, SEARCH_FETCH)
    .map((r) => ({ title: String(r.title), url: String(r.url), snippet: String(r.content ?? '') }));
}

async function ddgSearch(query: string, signal: AbortSignal, notice?: (msg: string) => void): Promise<SearchResult[]> {
  const html = await ddgRequest(() => fetch('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query), { signal, headers: DDG_HEADERS }), notice);
  let results = parseDdgHtml(html);
  if (!results.length && /anomaly|captcha|unusual traffic/i.test(html)) throw new SearchRateLimited('DuckDuckGo', 200);
  const usable = filterResults(results, new Set()).length; // the engine's own filter: duplicates and the 2-per-domain cap
  const next = usable < MIN_FIRST_PAGE ? parseDdgNext(html) : null;
  if (next) {
    try {
      const html2 = await ddgRequest(
        () => fetch('https://html.duckduckgo.com/html/', { method: 'POST', signal, headers: { ...DDG_HEADERS, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(next).toString() }),
        notice,
      );
      results = results.concat(parseDdgHtml(html2));
    } catch (e) {
      notice?.(`second results page unavailable: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return results.slice(0, SEARCH_FETCH);
}

// ---- Brave Search (the official API, with the person's own key) ----

/** Brave allows 20 results per request. */
const BRAVE_COUNT = 20;
/** The free plan allows one request a second: requests are sent one after another, this far apart. */
let braveIntervalMs = 1100;
/** Tests only: the spacing between Brave requests. */
export function setBraveIntervalMs(ms?: number): void {
  braveIntervalMs = ms ?? 1100;
}
let braveGate: Promise<void> = Promise.resolve();
let braveLast = 0;
/** Wait for this request's turn: Brave requests never overlap and keep their distance, also when two scouts search at once. */
function braveTurn(): Promise<void> {
  const turn = braveGate.then(async () => {
    const wait = braveLast + braveIntervalMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    braveLast = Date.now();
  });
  braveGate = turn.catch(() => {});
  return turn;
}

interface BraveBody {
  web?: { results?: { title?: unknown; url?: unknown; description?: unknown; page_age?: unknown }[] };
}

export function parseBrave(body: unknown): SearchResult[] {
  const rows = (body as BraveBody | null)?.web?.results;
  if (!Array.isArray(rows)) return [];
  const clean = (v: unknown) => (typeof v === 'string' ? htmlToText(v).replace(/\s+/g, ' ') : '');
  const out: SearchResult[] = [];
  for (const r of rows) {
    const url = typeof r.url === 'string' ? r.url : '';
    const title = clean(r.title);
    if (!/^https?:\/\//i.test(url) || !title) continue;
    const item: SearchResult = { title, url, snippet: clean(r.description) };
    if (typeof r.page_age === 'string' && /^\d{4}-\d{2}-\d{2}/.test(r.page_age)) item.published = r.page_age.slice(0, 10);
    out.push(item);
  }
  return out.slice(0, SEARCH_FETCH);
}

async function braveSearch(query: string, signal: AbortSignal, notice?: (msg: string) => void): Promise<SearchResult[]> {
  const k = await braveKey();
  if (!k) throw new Error('Brave Search has no API key (add one under Settings, Search)');
  for (let attempt = 0; ; attempt++) {
    await braveTurn();
    const r = await braveRequest(query.slice(0, 400), BRAVE_COUNT, k.key, signal);
    if (r.status === 429) {
      if (attempt === 0) {
        notice?.(`Brave Search answered HTTP 429; waiting ${Math.round(backoffMs / 1000)}s and retrying once`);
        await new Promise((res) => setTimeout(res, backoffMs));
        continue;
      }
      throw new SearchRateLimited('Brave Search', 429);
    }
    if (r.status === 401 || r.status === 403) throw new Error(`Brave Search did not accept the API key (HTTP ${r.status})`);
    if (r.status === 0) throw new Error('Brave Search could not be reached');
    if (r.status < 200 || r.status >= 300) throw new Error(`Brave Search answered HTTP ${r.status}`);
    return parseBrave(r.body);
  }
}

// ---- which engine, and what comes after it ----

export const ENGINE_LABEL: Record<Provider, string> = { ddg: 'DuckDuckGo', searxng: 'SearXNG', brave: 'Brave Search' };

/** LRA_SEARCH_FALLBACK=0 turns the fallback off: only the first usable engine is asked. */
export function fallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|false|off|no)$/i.test((env.LRA_SEARCH_FALLBACK ?? '').trim());
}

/**
 * The engines a search goes through, in order: the one in effect first, then the others that are set up
 * (Brave with a key, SearXNG when it is there), DuckDuckGo last since it needs nothing. An engine that is not set up is left out.
 */
export async function searchOrder(): Promise<Provider[]> {
  const out: Provider[] = [];
  for (const e of [preferredEngine(), 'brave', 'searxng', 'ddg'] as Provider[]) {
    if (out.includes(e)) continue;
    const usable = e === 'ddg' ? true : e === 'brave' ? !!(await braveKey()) : searxngUsable();
    if (usable) out.push(e);
  }
  return fallbackEnabled() ? out : out.slice(0, 1);
}

/** An engine that just failed is passed over for this long while another one is there, so a blocked engine does not slow every search. */
let coolMs = 3 * 60_000;
const coolUntil = new Map<Provider, number>();
/** Tests only: the pause of a failed engine; also forgets which engines are paused. */
export function setSearchCoolMs(ms?: number): void {
  coolMs = ms ?? 3 * 60_000;
  coolUntil.clear();
}

function searchWith(engine: Provider, query: string, signal: AbortSignal, notice?: (msg: string) => void): Promise<SearchResult[]> {
  if (engine === 'searxng') return searxngSearch(query, signal);
  if (engine === 'brave') return braveSearch(query, signal, notice);
  return ddgSearch(query, signal, notice);
}

/**
 * One web search. When the first engine fails (blocked, rate-limited, down) the next one that is set up is asked, so a
 * run does not stop on one engine. `notice` receives one-line messages (back-off, a switch of engine) for the feed.
 * Throws only when every engine failed: SearchRateLimited if one of them said so, else the last error.
 */
export async function webSearch(query: string, notice?: (msg: string) => void): Promise<SearchResult[]> {
  if (searchOverride) return searchOverride(query);
  const order = await searchOrder();
  const now = Date.now();
  let engines = order.filter((e) => (coolUntil.get(e) ?? 0) <= now);
  if (!engines.length) engines = order;
  let limited: SearchRateLimited | null = null;
  let last: unknown = new Error('no search engine is set up');
  for (let i = 0; i < engines.length; i++) {
    const engine = engines[i];
    try {
      const results = await searchWith(engine, query, AbortSignal.timeout(40000), notice);
      coolUntil.delete(engine);
      return results;
    } catch (e) {
      last = e;
      if (e instanceof SearchRateLimited) limited ??= e;
      if (order.length > 1) coolUntil.set(engine, Date.now() + coolMs);
      const next = engines[i + 1];
      if (next) notice?.(`${ENGINE_LABEL[engine]} failed (${(e instanceof Error ? e.message : String(e)).slice(0, 160)}); trying ${ENGINE_LABEL[next]}`);
    }
  }
  throw limited ?? last;
}

export function formatResults(rs: SearchResult[]): string {
  if (!rs.length) return 'No results.';
  return rs.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet.slice(0, 300)}`).join('\n');
}
