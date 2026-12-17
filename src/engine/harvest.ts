// Engine-driven harvest per question: pure helpers (config, prompts, validation, merging). The orchestration is in agents.ts.
// Flow per question: queries (1 LLM call) -> searches -> merge and filter -> pick (1 LLM call) -> fetch + page reader per page.

import { filterResults } from './searchfilter.ts';
import { registrableDomain } from './searchfilter.ts';
import { LENSES } from './lenses.ts';
import { SUBJECT_FACTS_RULE } from './firstlook.ts';
import type { TaskKind } from './firstlook.ts';
import { wrapUntrusted } from './roles.ts';
import type { Question } from './types.ts';
import type { SearchResult } from './tools.ts';

/** pages fetched and read per question (env LRA_PAGES_PER_QUESTION) */
export const PAGES_PER_QUESTION = 4;
/** search queries per question (env LRA_QUERIES_PER_QUESTION) */
export const QUERIES_PER_QUESTION = 3;
/** lead follow-ups per scout and round, each 1 search + up to PAGES_PER_LEAD pages (env LRA_LEAD_FOLLOWUPS) */
export const LEAD_FOLLOWUPS = 2;
export const PAGES_PER_LEAD = 2;
/** candidates kept after merging and filtering the search results of one question */
export const MAX_CANDIDATES = 15;
/** replacements for pages that could not be fetched, per question */
export const SUBSTITUTIONS_PER_QUESTION = 2;
/** pages of one website per scout and round */
export const MAX_PER_DOMAIN = 2;

function envInt(name: string, def: number, min: number, max: number, env: Record<string, string | undefined>): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return def;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}

export interface HarvestConfig {
  pages: number;
  queries: number;
  leads: number;
}

/** The constants above, overridden by LRA_PAGES_PER_QUESTION, LRA_QUERIES_PER_QUESTION and LRA_LEAD_FOLLOWUPS (read on every call). */
export function harvestConfig(env: Record<string, string | undefined> = process.env): HarvestConfig {
  return {
    pages: envInt('LRA_PAGES_PER_QUESTION', PAGES_PER_QUESTION, 1, 15, env),
    queries: envInt('LRA_QUERIES_PER_QUESTION', QUERIES_PER_QUESTION, 1, 6, env),
    leads: envInt('LRA_LEAD_FOLLOWUPS', LEAD_FOLLOWUPS, 0, 6, env),
  };
}

const STALE_YEAR_GAP = 2;

/** Years in a search query that are at least STALE_YEAR_GAP years in the past. */
export function staleYears(query: string, now = new Date()): number[] {
  return [...query.matchAll(/\b(19\d\d|20\d\d)\b/g)].map((m) => Number(m[1])).filter((y) => y <= now.getFullYear() - STALE_YEAR_GAP);
}

/** Removes stale years from a query (the engine guarantees "current or previous year, never older"). */
export function dropStaleYears(query: string, now = new Date()): string {
  const bad = new Set(staleYears(query, now));
  return query
    .replace(/\b(19\d\d|20\d\d)\b/g, (m) => (bad.has(Number(m)) ? '' : m))
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function lensAngle(lens: string): string {
  return LENSES.find((l) => l.id === lens)?.queryAngle ?? '';
}

/** The user message of the scout's query call. Carries the lens-specific angle guidance (research) or the lookup rules. */
export function queryPrompt(o: { task: string; question: Question; n: number; now?: Date; noteTitles?: string[]; leads?: string[]; requester?: string; kind?: TaskKind | null }): string {
  const y = (o.now ?? new Date()).getFullYear();
  const lookup = o.kind === 'lookup';
  return (
    `Task: ${o.task}\n\n${o.requester ?? ''}Question [${o.question.lens}]: ${o.question.text}\n\n` +
    (o.requester ? SUBJECT_FACTS_RULE : '') +
    `Write ${o.n} web search queries for this question.\n` +
    `Query 1 is the PLAIN one: only the main name or keywords of the question, the way a person would first type it. No added words, no year, no quotes.\n` +
    (lookup
      ? `This is a lookup of one subject. The other queries are the subject's exact name in quotes, and the name plus ONE detail that the task, the requester or an earlier note gives (employer, town, field, product). ` +
        `Never add a word that none of them gives: no "interview", "talk", "blog", "register", no year. Write in the language the subject's own pages would use.\n`
      : `The other queries each take a different angle. Angle guidance for the "${o.question.lens}" lens: ${lensAngle(o.question.lens)}\n` +
        `A year goes into a query only when the question is about that year or about what is newest; then use ${y} or ${y - 1}, never an earlier year.\n`) +
    `Queries are short: 2 to 6 words are best, 12 at most. At most one phrase in quotes, and no search operators (site:, OR, minus).\n` +
    (o.noteTitles?.length ? `Notes already in the drawer (look for something different):\n${o.noteTitles.slice(-25).map((t) => `- ${t}`).join('\n')}\n` : '') +
    (o.leads?.length ? `Leads from earlier notes (use them when they fit):\n${o.leads.slice(0, 6).map((l) => `- ${l}`).join('\n')}\n` : '') +
    `Reply with JSON only: {"queries": ["...", "..."]}`
  );
}

/** Accepts {"queries": [...]} or a bare array of strings (or {query} objects). Stale years are removed. Null when nothing usable. */
export function validateQueries(v: unknown, max: number, now = new Date()): string[] | null {
  const arr = Array.isArray(v) ? v : v && typeof v === 'object' ? (v as Record<string, unknown>).queries : null;
  if (!Array.isArray(arr)) return null;
  const out: string[] = [];
  for (const e of arr) {
    const raw = typeof e === 'string' ? e : e && typeof e === 'object' ? String((e as Record<string, unknown>).query ?? (e as Record<string, unknown>).q ?? '') : '';
    const q = dropStaleYears(raw.replace(/\s+/g, ' ').trim(), now).slice(0, 200);
    if (q.length >= 3 && !out.some((x) => x.toLowerCase() === q.toLowerCase())) out.push(q);
  }
  return out.length ? out.slice(0, max) : null;
}

export function hostOf(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

/** Round-robin merge of several result lists, then the engine's filter (already fetched dropped, 2 per domain, low-value last), at most `max`. */
export function mergeCandidates(lists: SearchResult[][], fetched: Set<string>, max = MAX_CANDIDATES, skipDomains?: Set<string>): SearchResult[] {
  const merged: SearchResult[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) for (const l of lists) if (i < l.length) merged.push(l[i]);
  const ok = skipDomains?.size ? merged.filter((r) => !skipDomains.has(registrableDomain(r.url))) : merged;
  return filterResults(ok, fetched, undefined, max);
}

/** The numbered candidate list of the pick call (title, host, snippet, source label); untrusted text is delimited. */
export function candidateList(cands: SearchResult[]): string {
  return wrapUntrusted(
    cands.map((c, i) => `${i + 1}. ${c.title.slice(0, 140)} | ${hostOf(c.url)} | ${(c.snippet || '').replace(/\s+/g, ' ').slice(0, 160)} | ${c.source ?? 'web'}${c.published ? ` ${c.published}` : ''}`).join('\n'),
    9000,
  );
}

export function pickPrompt(o: { task: string; question: Question; cands: SearchResult[]; max: number }): string {
  return (
    `Task: ${o.task}\n\nQuestion [${o.question.lens}]: ${o.question.text}\n\nCandidate pages:\n${candidateList(o.cands)}\n\n` +
    `Pick up to ${o.max} pages to read, best first. Prefer primary sources and named authors or organisations over summaries, lists and aggregators; ` +
    `prefer different websites. Reply with JSON only: {"pick": [3, 1, 7]} (numbers from the list).`
  );
}

/** Validates a pick reply against the candidate count: 1-based, in range, unique, at most `max`, in the given order. Null when none is valid. */
export function validatePicks(v: unknown, count: number, max: number): number[] | null {
  let arr: unknown = v;
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    arr = o.pick ?? o.picks ?? o.pages ?? o.indices ?? o.read ?? o.selected;
  }
  if (!Array.isArray(arr)) return null;
  const out: number[] = [];
  for (const e of arr) {
    const raw = e && typeof e === 'object' ? (e as Record<string, unknown>).index ?? (e as Record<string, unknown>).n ?? (e as Record<string, unknown>).id : e;
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : NaN;
    if (Number.isInteger(n) && n >= 1 && n <= count && !out.includes(n)) out.push(n);
    if (out.length >= max) break;
  }
  return out.length ? out : null;
}
