// Extra search sources for the scouts: free public APIs, no key, fixed hosts. Only the query string leaves the machine.
// Each source fails soft: on any error it returns no results and logs one line.

import { decodeEntities, httpGetText } from './tools.ts';
import type { SearchResult } from './tools.ts';
import { tokens } from './pages.ts';

export type ExtraSource = 'arxiv' | 'openalex' | 'hn';
export const EXTRA_SOURCES: ExtraSource[] = ['arxiv', 'openalex', 'hn'];

export const SOURCE_LABEL: Record<ExtraSource, string> = { arxiv: 'arXiv', openalex: 'OpenAlex', hn: 'HN' };

/** which lenses use which source */
export const SOURCE_LENSES: Record<ExtraSource, string[]> = {
  arxiv: ['research', 'technology'],
  openalex: ['research'],
  hn: ['technology', 'practice'],
};

/** Sources enabled by LRA_EXTRA_SOURCES (comma separated; default "arxiv,openalex,hn"; "none" disables all). */
export function enabledSources(env: string | undefined = process.env.LRA_EXTRA_SOURCES): ExtraSource[] {
  if (env === undefined || !env.trim()) return [...EXTRA_SOURCES];
  const want = env.toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (want.includes('none')) return [];
  return EXTRA_SOURCES.filter((s) => want.includes(s));
}

/** the extra sources to ask for a question of this lens */
export function sourcesForLens(lens: string, env?: string): ExtraSource[] {
  return enabledSources(env).filter((s) => SOURCE_LENSES[s].includes(lens));
}

const clean = (s: string) => decodeEntities(s).replace(/\s+/g, ' ').trim();

function tag(xml: string, name: string): string {
  const m = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return m ? clean(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')) : '';
}

/** Parses an arXiv Atom feed: one result per <entry> (title, abstract page url, summary as snippet, published date). */
export function parseArxiv(xml: string): SearchResult[] {
  const out: SearchResult[] = [];
  for (const m of String(xml).matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const e = m[1];
    const title = tag(e, 'title');
    let url = tag(e, 'id');
    if (!title || !/^https?:\/\/(?:www\.)?arxiv\.org\/abs\//i.test(url)) continue;
    url = url.replace(/^http:/i, 'https:').replace(/(\d)v\d+$/, '$1');
    out.push({ title, url, snippet: tag(e, 'summary').slice(0, 400), source: 'arXiv', published: tag(e, 'published').slice(0, 10) || undefined });
  }
  return out;
}

/** Parses an OpenAlex works response: title, landing page (else DOI) url, year and venue. */
export function parseOpenAlex(json: string | unknown): SearchResult[] {
  let j: unknown = json;
  if (typeof json === 'string') {
    try {
      j = JSON.parse(json);
    } catch {
      return [];
    }
  }
  const arr = j && typeof j === 'object' ? (j as { results?: unknown }).results : null;
  if (!Array.isArray(arr)) return [];
  const out: SearchResult[] = [];
  for (const w of arr) {
    if (!w || typeof w !== 'object') continue;
    const o = w as Record<string, any>;
    const title = clean(String(o.display_name ?? o.title ?? ''));
    const url = String(o.primary_location?.landing_page_url || o.doi || '').trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const venue = clean(String(o.primary_location?.source?.display_name ?? o.host_venue?.display_name ?? ''));
    const year = o.publication_year ? String(o.publication_year) : '';
    out.push({ title, url, snippet: [venue, year].filter(Boolean).join(', '), source: 'OpenAlex', published: year || undefined });
  }
  return out;
}

/** Parses a Hacker News (Algolia) search response; stories without an external url are skipped. */
export function parseHn(json: string | unknown): SearchResult[] {
  let j: unknown = json;
  if (typeof json === 'string') {
    try {
      j = JSON.parse(json);
    } catch {
      return [];
    }
  }
  const arr = j && typeof j === 'object' ? (j as { hits?: unknown }).hits : null;
  if (!Array.isArray(arr)) return [];
  const out: SearchResult[] = [];
  for (const h of arr) {
    if (!h || typeof h !== 'object') continue;
    const o = h as Record<string, any>;
    const title = clean(String(o.title ?? ''));
    const url = String(o.url ?? '').trim();
    if (!title || !/^https?:\/\//i.test(url)) continue;
    const points = Number(o.points);
    out.push({ title, url, snippet: Number.isFinite(points) ? `${points} points on Hacker News` : 'Hacker News story', source: 'HN', published: typeof o.created_at === 'string' ? o.created_at.slice(0, 10) : undefined });
  }
  return out;
}

/** arXiv's query language wants fields and operators: the significant words of the query, joined with AND. */
export function arxivSearchQuery(query: string): string {
  const words = [...new Set(tokens(query).filter((t) => !/^\d{4}$/.test(t)))].slice(0, 6);
  return words.map((w) => `all:${w}`).join(' AND ');
}

export function sourceUrl(source: ExtraSource, query: string, now = new Date()): string {
  const year = now.getFullYear();
  if (source === 'arxiv') {
    return `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(arxivSearchQuery(query))}&sortBy=submittedDate&sortOrder=descending&max_results=5`;
  }
  if (source === 'openalex') {
    return `https://api.openalex.org/works?search=${encodeURIComponent(query)}&filter=${encodeURIComponent(`from_publication_date:${year - 1}-01-01`)}&per-page=5`;
  }
  const yearAgo = Math.floor(now.getTime() / 1000) - 365 * 86400;
  return `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&numericFilters=${encodeURIComponent(`created_at_i>${yearAgo}`)}`;
}

/** Asks one extra source. Never throws: on error the result list is empty and `error` says why (one line is logged). */
export async function searchExtra(source: ExtraSource, query: string, now = new Date()): Promise<{ results: SearchResult[]; error?: string }> {
  try {
    if (source === 'arxiv' && !arxivSearchQuery(query)) return { results: [] };
    const body = await httpGetText(sourceUrl(source, query, now), { timeoutMs: 12000 });
    const results = source === 'arxiv' ? parseArxiv(body) : source === 'openalex' ? parseOpenAlex(body) : parseHn(body);
    return { results };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`woa: ${SOURCE_LABEL[source]} search failed: ${msg}`);
    return { results: [], error: msg };
  }
}
