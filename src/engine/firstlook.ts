// The first look: before anybody plans, the task is searched as the requester wrote it, and the editor plans from what
// came back. Without it the plan comes from the model's memory: a task like "Who is <name>?" became questions about how
// investigators find people, and the name itself was never searched plainly.
//
// Also here: the rules for search queries that the engine enforces in code (a plain query first, one quoted phrase at
// most, a simpler query when a search returns nothing).

import { wrapUntrusted } from './roles.ts';

export type TaskKind = 'lookup' | 'research';

export interface FirstLookResult {
  title: string;
  url: string;
  snippet: string;
}
export interface FirstLook {
  /** the queries that were sent, in order */
  queries: string[];
  results: FirstLookResult[];
}

/** a task (or its first sentence) longer than this is not sent to a search engine as it is */
export const LITERAL_MAX_CHARS = 200;
/** a lookup task is short: a longer task is research whatever the editor says */
export const LOOKUP_MAX_CHARS = 300;
export const LOOKUP_MAX_QUESTIONS = 3;
export const FIRST_LOOK_RESULTS = 8;

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The task as a search query: the whole task when it is short, else its first sentence, without the closing question
 * mark. Null when even the first sentence is too long to be a query.
 */
export function literalQuery(task: string): string | null {
  const text = clean(String(task ?? ''));
  if (!text) return null;
  const strip = (s: string) => s.replace(/[?!.\s]+$/, '').trim();
  if (text.length <= LITERAL_MAX_CHARS) return strip(text) || null;
  const first = strip(text.split(/(?<=[.?!])\s+/)[0] ?? '');
  return first.length >= 8 && first.length <= LITERAL_MAX_CHARS ? first : null;
}

// "who is / what is" in the languages people write tasks in here; only used to search the subject by itself as well
const ASK_PREFIX = /^(who|what)\s+(is|are|was|were)\s+|^(kto|čo|co|kdo)\s+(je|sú|su|jsou|bol|bola|byl|byla)\s+|^(wer|was)\s+(ist|sind|war)\s+|^(qui|qu'est-ce que)\s+(est|sont)?\s*|^(quién|quien|qué|que)\s+(es|son)\s+|^(kim|czym|kto|co)\s+(jest|są)\s+/i;

/** "Who is Ada Lovelace?" -> "Ada Lovelace". Null when the task is not such a question or the subject is long. */
export function subjectOf(task: string): string | null {
  const q = literalQuery(task);
  if (!q || !ASK_PREFIX.test(q)) return null;
  const s = q.replace(ASK_PREFIX, '').replace(/^(the|a|an)\s+/i, '').trim();
  return s.length >= 2 && s.split(' ').length <= 6 ? s : null;
}

/** LRA_FIRST_LOOK=0 turns the first look off: the plan is then made from the task alone, as before. */
export function firstLookEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !/^(0|off|false|no)$/i.test(String(env.LRA_FIRST_LOOK ?? '').trim());
}

/** The searches of the first look: the task as written, and the bare subject of a "who is / what is" task. */
export function firstLookQueries(task: string): string[] {
  const out: string[] = [];
  const lit = literalQuery(task);
  const subj = subjectOf(task);
  if (subj) out.push(subj);
  if (lit && lit.toLowerCase() !== subj?.toLowerCase()) out.push(lit);
  return out.slice(0, 2);
}

/** Merges result lists in order, one entry per URL. */
export function mergeFirstLook(queries: string[], lists: FirstLookResult[][], max = FIRST_LOOK_RESULTS): FirstLook {
  const seen = new Set<string>();
  const results: FirstLookResult[] = [];
  // round-robin, so the second query is not pushed out by the first
  for (let i = 0; results.length < max && lists.some((l) => l.length > i); i++) {
    for (const l of lists) {
      const r = l[i];
      if (!r || results.length >= max) continue;
      const key = r.url.replace(/[#?].*$/, '').replace(/\/$/, '').toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ title: clean(r.title).slice(0, 140), url: r.url, snippet: clean(r.snippet).slice(0, 240) });
    }
  }
  return { queries, results };
}

/** The first look as a block for the prompts of the editor (plan, first questions to the requester). Empty without one. */
export function firstLookBlock(fl: FirstLook | null | undefined): string {
  if (!fl || !fl.queries.length) return '';
  const head = `First look: before any planning, a plain web search was run for ${fl.queries.map((q) => `"${q}"`).join(' and ')}. `;
  if (!fl.results.length) {
    return `${head}It returned NOTHING. So the web may know little about this under that wording: do not assume facts about the subject from memory, and plan searches that try other spellings, the subject plus one known detail, and the places where such a subject would be listed.\n\n`;
  }
  const list = fl.results.map((r, i) => `${i + 1}. ${r.title} (${hostOfUrl(r.url)})${r.snippet ? `\n   ${r.snippet}` : ''}`).join('\n');
  return (
    `${head}These are the first results (titles and snippets only; nobody has read the pages yet). Plan from what they show, not from memory: ` +
    `they tell you what the subject is, which meanings or namesakes exist, and which sources are worth reading.\n${wrapUntrusted(list, 4000)}\n\n`
  );
}

function hostOfUrl(u: string): string {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** One line for the feed. */
export function firstLookSummary(fl: FirstLook): string {
  const q = fl.queries.map((x) => `"${x}"`).join(' and ');
  if (!fl.results.length) return `First look: I searched ${q} and found nothing. I plan with that in mind.`;
  return `First look: I searched ${q} before planning. The first results:\n` + fl.results.slice(0, 5).map((r, i) => `${i + 1}. ${r.title} (${hostOfUrl(r.url)})`).join('\n');
}

/** The kind the plan may have: a long task is research whatever the editor says. */
export function settleKind(kind: unknown, task: string): TaskKind {
  return kind === 'lookup' && clean(task).length <= LOOKUP_MAX_CHARS ? 'lookup' : 'research';
}

// ---------- rules for queries, enforced in code ----------

const YEAR = /\b(19|20)\d\d\b/g;

/** At most one quoted phrase stays quoted; search operators are removed (many engines return nothing for them). */
export function tidyQuery(query: string): string {
  let quoted = 0;
  return clean(
    String(query)
      .replace(/[“”„]/g, '"')
      .replace(/\b(site|inurl|intitle|filetype):\S+/gi, ' ')
      .replace(/\s-\w+/g, ' ')
      .replace(/"([^"]*)"/g, (_m, inner: string) => (++quoted === 1 && inner.trim() ? `"${inner.trim()}"` : inner)),
  );
}

/** Years the task itself does not name are dropped (lookups: a year narrows a search for a name to nothing). */
export function dropYearsNotInTask(query: string, task: string): string {
  const own = new Set(String(task).match(YEAR) ?? []);
  return clean(query.replace(YEAR, (y) => (own.has(y) ? y : '')));
}

/**
 * Simpler versions of a query that returned nothing, most specific first: without quotes and years, then only the
 * words that the task (or `keep`, the known details of the subject) also has. Never the query itself.
 */
export function relaxQuery(query: string, task: string, keep: string[] = []): string[] {
  const words = (s: string) => clean(s.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, ' ')).split(' ').filter(Boolean);
  const out: string[] = [];
  const add = (q: string) => {
    const c = clean(q);
    if (c.length >= 3 && c.toLowerCase() !== clean(query).toLowerCase() && !out.some((x) => x.toLowerCase() === c.toLowerCase())) out.push(c);
  };
  const bare = clean(tidyQuery(query).replace(/"/g, '').replace(YEAR, ''));
  add(bare);
  const known = new Set([...words(subjectOf(task) ?? literalQuery(task) ?? task), ...keep.flatMap(words)]);
  const kept = bare.split(' ').filter((w) => known.has(w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, '')));
  if (kept.length >= 2) add(kept.join(' '));
  const subj = subjectOf(task);
  if (subj) add(subj);
  return out;
}

/**
 * The queries of one question as they are sent: tidied, without repeats, and for a lookup without years the task
 * does not name.
 */
export function shapeQueries(queries: string[], o: { task: string; kind?: TaskKind | null; max: number }): string[] {
  const out: string[] = [];
  const add = (q: string) => {
    if (q.length >= 3 && !out.some((x) => x.toLowerCase() === q.toLowerCase())) out.push(q);
  };
  for (const raw of queries) add(o.kind === 'lookup' ? dropYearsNotInTask(tidyQuery(raw), o.task) : tidyQuery(raw));
  return out.slice(0, o.max);
}

// ---------- prompt lines ----------

/** Lines for the writer and the judge of a lookup task. Empty for research. */
export function lookupWriterBlock(kind: TaskKind | null | undefined): string {
  if (kind !== 'lookup') return '';
  return (
    `This is a LOOKUP task: the requester wants to know who or what the subject is. Write only what the notes say about the subject itself. ` +
    `Do not explain how one could research such a subject and do not list tools or registers for the requester to try, unless a note found the subject there. ` +
    `If the notes describe several different people or things with this name, list them as separate candidates and say which details would tell them apart; never merge them into one. ` +
    `If the notes do not identify the subject, say so in one plain sentence.\n\n`
  );
}

export function lookupJudgeBlock(kind: TaskKind | null | undefined): string {
  if (kind !== 'lookup') return '';
  return (
    `This is a LOOKUP task: the report is complete when it says who or what the subject is, with cited sources, or says plainly that the sources do not identify it. ` +
    `Do not score breadth, research lenses, forecasts or costs, and never ask for them in "missing". A short report is right. ` +
    `Lower the score when the report fills space with general advice on how to research such a subject, or merges different namesakes into one. ` +
    `"missing" lists only searches about the subject itself (the exact name, the name plus a known detail, a page where it would be listed).\n\n`
  );
}

/** A fact the requester gave that names the subject's employer, town or field is a search term for a lookup. */
export const SUBJECT_FACTS_RULE =
  `When something the requester told us identifies the SUBJECT of the task (a person's employer, town or field; a product's maker), put it into a query next to the subject's name: that is how namesakes are told apart. ` +
  `What the requester said about themselves (their budget, their team, their own tools) is not a search term.\n`;
