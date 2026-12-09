// Search result filter: runs in the engine (0 LLM calls) before results reach the scout.

import type { SearchResult } from './tools.ts';

/** Hosts that rarely hold primary facts (Q&A, social, listicle and review aggregators). They are moved to the end of the results, not removed. Edit freely. */
export const LOW_VALUE_DOMAINS: string[] = [
  'quora.com', 'reddit.com', 'pinterest.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com',
  'youtube.com', 'answers.com', 'wikihow.com', 'brainly.com', 'slideshare.net', 'scribd.com',
  'buzzfeed.com', 'g2.com', 'capterra.com', 'getapp.com', 'softwareadvice.com', 'trustpilot.com',
  'sourceforge.net', 'alternativeto.net', 'toolify.ai', 'futurepedia.io', 'theresanaiforthat.com',
];

export const MAX_RESULTS_PER_DOMAIN = 2;
export const MAX_RESULTS_RETURNED = 8;

/** Canonical comparison key of a URL: https, no "www.", no fragment, no utm_* parameters, no trailing slash. http and https count as the same page. Returns '' for an invalid URL. */
export function normalizeUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const params = [...u.searchParams.entries()].filter(([k]) => !/^utm_/i.test(k));
  const search = params.length ? '?' + params.map(([k, v]) => (v === '' ? encodeURIComponent(k) : `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)).join('&') : '';
  const path = u.pathname.replace(/\/+$/, '');
  const port = u.port && u.port !== '80' && u.port !== '443' ? ':' + u.port : '';
  return `https://${u.hostname.replace(/^www\./, '').toLowerCase()}${port}${path}${search}`;
}

const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'ac', 'edu']);

/** "docs.example.co.uk" -> "example.co.uk". A small heuristic, not the public suffix list. */
export function registrableDomain(rawUrlOrHost: string): string {
  let host = rawUrlOrHost;
  try {
    host = new URL(rawUrlOrHost).hostname;
  } catch {
    /* already a host */
  }
  const labels = host.replace(/^www\./, '').toLowerCase().split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const tld = labels[labels.length - 1];
  const sld = labels[labels.length - 2];
  return labels.slice(tld.length === 2 && SECOND_LEVEL.has(sld) ? -3 : -2).join('.');
}

export function isLowValue(domain: string, list: string[] = LOW_VALUE_DOMAINS): boolean {
  return list.includes(domain);
}

/**
 * Drops already fetched URLs (and repeats inside the list), keeps at most MAX_RESULTS_PER_DOMAIN per registrable domain,
 * moves low-value domains behind all others and returns at most `max` (default MAX_RESULTS_RETURNED) results.
 * `fetched` holds normalised URLs (see normalizeUrl).
 */
export function filterResults(results: SearchResult[], fetched: Set<string>, lowValue: string[] = LOW_VALUE_DOMAINS, max: number = MAX_RESULTS_RETURNED): SearchResult[] {
  const seen = new Set<string>();
  const perDomain = new Map<string, number>();
  const good: SearchResult[] = [];
  const low: SearchResult[] = [];
  for (const r of results) {
    const key = normalizeUrl(r.url);
    if (!key || fetched.has(key) || seen.has(key)) continue;
    seen.add(key);
    const domain = registrableDomain(r.url);
    const n = perDomain.get(domain) ?? 0;
    if (n >= MAX_RESULTS_PER_DOMAIN) continue;
    perDomain.set(domain, n + 1);
    (isLowValue(domain, lowValue) ? low : good).push(r);
  }
  return [...good, ...low].slice(0, max);
}
