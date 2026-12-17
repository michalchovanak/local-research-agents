// Research lenses: the fixed set of angles every run must cover, and the engine-side validation around them.

import type { Note, Question } from './types.ts';
import { canonicalQuestion } from './i18n.ts';

export interface LensDef {
  id: string;
  /** what the lens asks for, used in prompts */
  what: string;
  /** a generic question used when the editor left the lens uncovered; {topic} is the shortened task */
  template: string;
  /** a differently angled question, used when the lens still has no kept note after the template (or the earlier question) was asked */
  alt: string;
  /** how the scout should angle its web search queries for a question of this lens (goes into the query prompt) */
  queryAngle: string;
}

export const LENSES: LensDef[] = [
  {
    id: 'practice',
    what: 'what leading organisations and named practitioners or thought leaders in the field actually do and say: case studies, their own essays, talks, interviews, published workflows',
    template: 'Which leading organisations and named practitioners are already doing this, and what do their own case studies, essays, talks or interviews say? Topic: {topic}',
    alt: 'Which named reports, conference talks or interviews describe how specific companies or named experts handle this in practice? Topic: {topic}',
    queryAngle: 'named agencies and named people in their own words: interviews, essays, newsletters, podcast transcripts, conference talks, agency blog posts. A query may add ONE such word ("interview", "essay", "talk") to a specific name, never several.',
  },
  {
    id: 'research',
    what: 'studies, surveys, industry reports and academic or analyst research with data',
    template: 'Which studies, surveys or industry and analyst reports with numbers exist on this, and what do they find? Topic: {topic}',
    alt: 'Which named analyst firms, universities or professional bodies published survey results or benchmarks on this, and what numbers do they give? Topic: {topic}',
    queryAngle: "named surveys, reports, studies and papers; put the publishing organisation's name in the query.",
  },
  {
    id: 'technology',
    what: 'new and recently released tools or capabilities and what they concretely do',
    template: 'Which tools or capabilities were released recently, and what do their own documentation or release notes say they do? Topic: {topic}',
    alt: 'Which products or features were announced in the last 12 months according to independent reviews or release notes, and what do they do? Topic: {topic}',
    queryAngle: 'product announcements, release notes, changelogs and pricing pages of the named tools.',
  },
  {
    id: 'forecast',
    what: 'predictions and scenarios for the next 1 to 3 years from identifiable analysts or leaders',
    template: 'What do named analysts or leaders predict for the next one to three years, and on what evidence? Topic: {topic}',
    alt: 'Which named analyst firms (for example Gartner, Forrester, McKinsey, IDC) or named executives published a forecast or outlook for this, and what does it say? Topic: {topic}',
    queryAngle: 'analyst predictions, trend reports and "outlook" documents from named firms.',
  },
  {
    id: 'economics',
    what: 'costs, pricing, measured time savings, revenue or margin evidence',
    template: 'What do current published prices, measured time savings, or revenue and margin figures show? Topic: {topic}',
    alt: 'Which published price lists, case-study figures or named surveys give costs, hours saved or revenue effects for this? Topic: {topic}',
    queryAngle: 'pricing, margins, benchmarks, cost and ROI figures.',
  },
  {
    id: 'risks',
    what: 'failures, limits, legal, ethical or quality problems, and counter-arguments',
    template: 'What failures, limits, legal or quality problems and counter-arguments are documented? Topic: {topic}',
    alt: 'Which court cases, regulator statements, audits or named critics describe problems or limits of this? Topic: {topic}',
    queryAngle: 'legal rulings, regulator guidance and documented failures.',
  },
];

export const LENS_IDS: string[] = LENSES.map((l) => l.id);
export const MAX_QUESTIONS = 8;
export const MIN_KEPT_PER_LENS = 2;
export const MIN_LENSES_FOR_HIGH_SCORE = 4;
/** acceptance gate: the run may end `done` only from this round on ... */
export const MIN_ROUND_FOR_DONE = 2;
/** ... with at least this many usable notes (verdict `keep` or `weak`) ... */
export const MIN_USABLE_NOTES_FOR_DONE = 10;
/** ... of which at least this many are `keep` ... */
export const MIN_KEPT_NOTES_FOR_DONE = 5;
/** ... and at least this many usable notes (keep or weak) in every lens. */
export const MIN_KEPT_PER_LENS_FOR_DONE = 1;
/** the judge's score at or above which the run is finished (when the gate passes) */
export const DONE_SCORE = 8;
/** a report that cites fewer distinct notes than this cannot score DONE_SCORE */
export const MIN_CITED_NOTES_FOR_HIGH_SCORE = 4;

/** default section heading per lens (used by the fallback outline, the mock provider and the "could not find out" text) */
export const LENS_HEADINGS: Record<string, string> = {
  practice: 'What leaders are doing',
  research: 'What the research says',
  technology: 'What is new',
  forecast: 'What is forecast',
  economics: 'What it costs and returns',
  risks: 'What can go wrong',
};

/** plain-language lens names for prompts and messages (the web form uses the same words) */
export const LENS_PLAIN: Record<string, string> = {
  practice: 'what others do',
  research: 'studies and reports',
  technology: 'new tools and technology',
  forecast: 'where it is heading',
  economics: 'costs and prices',
  risks: 'legal and risks',
};

// ---------- research focus: the requester says which lenses to go deeper on and which to keep brief ----------

export type FocusMode = 'more' | 'less';
/** lens id -> mode; a lens that is absent is normal */
export type Focus = Record<string, FocusMode>;

/** Validates the `focus` of POST /api/runs: an object of lens id -> 'more' | 'less'. Empty or absent means no focus (null). */
export function parseFocus(x: unknown): { ok: true; focus: Focus | null } | { ok: false; error: string } {
  if (x === undefined || x === null) return { ok: true, focus: null };
  if (typeof x !== 'object' || Array.isArray(x)) return { ok: false, error: 'focus must be an object of lens id to "more" or "less"' };
  const out: Focus = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    if (!LENS_IDS.includes(k)) return { ok: false, error: `focus: unknown lens "${k.slice(0, 40)}" (use ${LENS_IDS.join(', ')})` };
    if (v !== 'more' && v !== 'less') return { ok: false, error: `focus.${k} must be "more" or "less"` };
    out[k] = v;
  }
  return { ok: true, focus: Object.keys(out).length ? out : null };
}

/** Reads a focus back from stored data (run.json, an event): anything malformed is dropped. */
export function focusOf(x: unknown): Focus | null {
  const r = parseFocus(x);
  return r.ok ? r.focus : null;
}

export function lensesWith(focus: Focus | null | undefined, mode: FocusMode): string[] {
  return focus ? LENS_IDS.filter((l) => focus[l] === mode) : [];
}

/** the lenses that count for coverage: every lens the requester did not ask to keep brief */
export function activeLenses(focus?: Focus | null): string[] {
  return LENS_IDS.filter((l) => focus?.[l] !== 'less');
}

/** a question that asks for the newest developments of a lens (k = 0 or 1 picks the wording) */
export function freshQuestion(lens: string, task: string, k = 0): Question {
  const def = LENSES.find((l) => l.id === lens) ?? LENSES[0];
  const topic = shortTopic(task);
  const text = k % 2 === 0
    ? `What are the newest developments in the last 12 months (new releases, launches, what changed) for this angle: ${LENS_PLAIN[def.id]}? Name the products and people. Topic: ${topic}`
    : `Which named products, projects or people made news on this in the last 12 months, and what exactly did they announce or publish? Angle: ${LENS_PLAIN[def.id]}. Topic: ${topic}`;
  return { text, lens: def.id };
}

/**
 * Applies the requester's focus to a question list: a 'less' lens keeps at most one question in the first plan and none later,
 * a 'more' lens gets at least two questions (added ones ask for the newest developments). Questions the requester's own comments
 * add are injected after this step and are never cut by it.
 */
export function shapeByFocus(qs: Question[], focus: Focus | null | undefined, task: string, first: boolean): Question[] {
  if (!focus) return qs;
  const less = lensesWith(focus, 'less');
  const more = lensesWith(focus, 'more');
  const out = qs.filter((q) => !less.includes(q.lens));
  if (first) for (const l of less) {
    const one = qs.find((q) => q.lens === l);
    if (one) out.push(one);
  }
  for (const l of more) {
    const have = () => out.filter((q) => q.lens === l).length;
    for (let k = 0; have() < 2 && k < 4; k++) {
      const q = freshQuestion(l, task, k);
      if (!out.some((x) => norm(x.text) === norm(q.text))) out.push(q);
    }
  }
  const cap = Math.min(12, Math.max(MAX_QUESTIONS, 2 * more.length + (LENS_IDS.length - more.length - less.length)));
  const count = (l: string) => out.filter((q) => q.lens === l).length;
  for (let i = out.length - 1; i >= 0 && out.length > cap; i--) {
    const l = out[i].lens;
    if (count(l) > (more.includes(l) ? 2 : 1)) out.splice(i, 1);
  }
  return sortByLens(out);
}

export function isLens(x: unknown): x is string {
  return typeof x === 'string' && LENS_IDS.includes(x);
}

/** Maps free text such as "Practice" or "lens: risks" to a lens id, or null. */
export function normLens(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const s = x.trim().toLowerCase();
  if (isLens(s)) return s;
  const hit = LENS_IDS.find((id) => new RegExp(`\\b${id}\\b`).test(s));
  return hit ?? null;
}

export function shortTopic(task: string, n = 160): string {
  const t = task.replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  return cut.slice(0, Math.max(40, cut.lastIndexOf(' '))) + '…';
}

export function templateQuestion(lens: string, task: string, alt = false): Question {
  const def = LENSES.find((l) => l.id === lens) ?? LENSES[0];
  return { text: (alt ? def.alt : def.template).replace('{topic}', shortTopic(task)), lens: def.id };
}

export function lensList(): string {
  return LENSES.map((l) => `- ${l.id}: ${l.what}`).join('\n');
}

const orderOf = (lens: string) => LENS_IDS.indexOf(lens);

/** Stable sort by lens order so that the question list is deterministic. */
export function sortByLens(qs: Question[]): Question[] {
  return qs.map((q, i) => ({ q, i })).sort((a, b) => orderOf(a.q.lens) - orderOf(b.q.lens) || a.i - b.i).map((x) => x.q);
}

export type RawQuestion = { text: string; lens: string | null };

/** Keeps the lens when it is valid, assigns the least-covered lens to untagged questions. */
function assignLenses(raw: RawQuestion[], priority: string[]): Question[] {
  const out: Question[] = [];
  const count = new Map<string, number>();
  for (const r of raw) if (r.lens && isLens(r.lens)) count.set(r.lens, (count.get(r.lens) ?? 0) + 1);
  for (const r of raw) {
    let lens = r.lens && isLens(r.lens) ? r.lens : null;
    if (!lens) {
      // first a lens that nobody covers yet (priority order), else the least covered
      lens = priority.find((l) => !count.get(l)) ?? [...LENS_IDS].sort((a, b) => (count.get(a) ?? 0) - (count.get(b) ?? 0) || orderOf(a) - orderOf(b))[0];
      count.set(lens, (count.get(lens) ?? 0) + 1);
    }
    out.push({ text: r.text, lens });
  }
  return out;
}

/**
 * Makes a question list satisfy "every lens at least once, at most MAX_QUESTIONS".
 * `required` are the lenses that must appear (all of them in round 1).
 */
export function ensureLensCoverage(raw: RawQuestion[], task: string, required: string[] = LENS_IDS, max = MAX_QUESTIONS): Question[] {
  const seen = new Set<string>();
  const clean = raw.filter((r) => {
    const k = r.text.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  let qs = assignLenses(clean.slice(0, max), required);
  const missingLenses = () => required.filter((l) => !qs.some((q) => q.lens === l));
  for (const lens of missingLenses()) {
    if (qs.length >= max) {
      // make room: drop the last question of a lens that has more than one, else of a lens that is not required
      const counts = new Map<string, number>();
      for (const q of qs) counts.set(q.lens, (counts.get(q.lens) ?? 0) + 1);
      let idx = -1;
      for (let i = qs.length - 1; i >= 0; i--) {
        if ((counts.get(qs[i].lens) ?? 0) > 1 || !required.includes(qs[i].lens)) {
          idx = i;
          break;
        }
      }
      if (idx < 0) break;
      qs.splice(idx, 1);
    }
    qs.push(templateQuestion(lens, task));
  }
  return sortByLens(qs);
}

/** a note the editor may cite: verdict keep or weak (weak ones with hedged attribution) */
export const isUsable = (n: Note) => n.verdict === 'keep' || n.verdict === 'weak';

/** usable notes (keep or weak) per lens */
export function coverageOf(notes: Note[]): Record<string, number> {
  const c: Record<string, number> = Object.fromEntries(LENS_IDS.map((l) => [l, 0]));
  for (const n of notes) if (isUsable(n) && n.lens && n.lens in c) c[n.lens]++;
  return c;
}

export function underCovered(coverage: Record<string, number>, focus?: Focus | null): string[] {
  return activeLenses(focus).filter((l) => (coverage[l] ?? 0) < MIN_KEPT_PER_LENS).sort((a, b) => (coverage[a] ?? 0) - (coverage[b] ?? 0) || orderOf(a) - orderOf(b));
}

export function coverageTable(coverage: Record<string, number>, focus?: Focus | null): string {
  return LENS_IDS.map((l) => `- ${l}: ${coverage[l] ?? 0} usable note(s)${focus?.[l] === 'less' ? '  (requester wants this brief: no more needed)' : (coverage[l] ?? 0) < MIN_KEPT_PER_LENS ? '  <- needs more' : ''}`).join('\n');
}

/** Lenses of the non-rejected notes that the report cites. */
export function lensesCited(report: string, notes: Note[]): string[] {
  const cited = new Set([...report.matchAll(/\[(n\d{3,})\]/gi)].map((m) => m[1].toLowerCase()));
  const found = new Set<string>();
  for (const n of notes) if (cited.has(n.noteId) && n.verdict !== 'reject' && n.lens && isLens(n.lens)) found.add(n.lens);
  return LENS_IDS.filter((l) => found.has(l));
}

/**
 * Items no web search can answer: guarantees about the future, confirmed future prices, internal data.
 * Heuristic and deliberately narrow: a future year next to a price/guarantee word, or guarantee/internal wording.
 */
export function looksUnanswerable(q: string, now = new Date()): boolean {
  const s = q.toLowerCase();
  if (/\b(forecast|predict\w*|projection|scenario|outlook|expect\w*)\b/.test(s) && !/\bguarant/.test(s)) return false;
  if (/\bguarantee/.test(s)) return true;
  if (/\b(internal|proprietary|confidential|private)\b[^.?]{0,40}\b(data|figures|numbers|metrics|revenue|margins?|roadmap)\b/.test(s)) return true;
  if (/\bwill remain\b|\bremain(s)? (operational|available|supported)\b|\bstill (exist|operate)\b/.test(s)) return true;
  const future = [...s.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1])).filter((y) => y > now.getFullYear());
  if (future.length && /\b(confirmed|exact|final|official|will be|will cost|price|prices|pricing|cost|costs|fee|fees)\b/.test(s)) return true;
  return false;
}

/**
 * Round 2+: turns the editor's proposal into the final question list. Unanswerable items are dropped,
 * every lens with fewer than MIN_KEPT_PER_LENS usable notes gets at least one question (templated when the editor
 * left it out), and questions of under-covered lenses come first when the list has to be cut.
 */
export function finalizeNext(raw: RawQuestion[], input: { missing: string[]; coverage: Record<string, number>; focus?: Focus | null }, task: string, now = new Date()): Question[] {
  const need = underCovered(input.coverage, input.focus);
  let pool = raw.filter((r) => r.text.trim() && !looksUnanswerable(r.text, now));
  if (!pool.length) pool = input.missing.filter((m) => m.trim() && !looksUnanswerable(m, now)).map((m) => ({ text: m.trim(), lens: null }));
  const rank = (r: RawQuestion) => (r.lens && need.includes(r.lens) ? 0 : 1);
  pool = pool.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map((x) => x.r);
  if (!need.length && !pool.length) {
    // everything is covered and nothing is left to ask: go deeper on the two thinnest lenses
    const thin = activeLenses(input.focus).sort((a, b) => (input.coverage[a] ?? 0) - (input.coverage[b] ?? 0) || orderOf(a) - orderOf(b)).slice(0, 2);
    return sortByLens(thin.map((l) => templateQuestion(l, task)));
  }
  return ensureLensCoverage(pool, task, need, MAX_QUESTIONS);
}

export function keptCount(notes: Note[]): number {
  return notes.filter((n) => n.verdict === 'keep').length;
}

export function usableCount(notes: Note[]): number {
  return notes.filter(isUsable).length;
}

/** Lenses without a single usable (keep or weak) note. */
export function uncoveredLenses(notes: Note[], focus?: Focus | null): string[] {
  const c = coverageOf(notes);
  return activeLenses(focus).filter((l) => (c[l] ?? 0) < MIN_KEPT_PER_LENS_FOR_DONE);
}

export interface GateInput {
  score: number;
  missing: string[];
  round: number;
  notes: Note[];
  report: string;
  lensesCovered: string[];
  /** the requester's focus: 'less' lenses are never required (see activeLenses) */
  focus?: Focus | null;
  /** a lookup needs neither breadth nor a second round: one cited usable note is enough */
  lookup?: boolean;
}

/** how many lenses a report must draw on for a high score, and how many of the given ones count (lenses kept brief do not) */
export function lensGate(covered: string[], focus?: Focus | null): { have: number; need: number } {
  const active = activeLenses(focus);
  return { have: covered.filter((l) => active.includes(l)).length, need: Math.min(MIN_LENSES_FOR_HIGH_SCORE, active.length) };
}

export interface GateResult {
  score: number;
  done: boolean;
  missing: string[];
}

/**
 * Engine-side acceptance: the judge's score only ends the run when the round, usable/kept-note, lens and citation
 * conditions hold. Otherwise the score is capped at DONE_SCORE - 1 and plain reasons are added to `missing`.
 */
export function applyAcceptanceGate(g: GateInput): GateResult {
  let score = g.score;
  const missing = [...g.missing];
  if (score >= DONE_SCORE && g.lookup) {
    const cited = new Set([...g.report.matchAll(/\[(n\d{3,})\]/gi)].map((m) => m[1].toLowerCase())).size;
    if (usableCount(g.notes) >= 1 && cited < 1) {
      score = DONE_SCORE - 1;
      missing.push('The report cites no note');
    }
  } else if (score >= DONE_SCORE) {
    const reasons: string[] = [];
    if (g.round < MIN_ROUND_FOR_DONE) reasons.push(`Round ${g.round}: at least ${MIN_ROUND_FOR_DONE} rounds are needed`);
    const usable = usableCount(g.notes);
    const kept = keptCount(g.notes);
    if (usable < MIN_USABLE_NOTES_FOR_DONE) reasons.push(`Only ${usable} usable notes (keep or weak); need ${MIN_USABLE_NOTES_FOR_DONE}`);
    if (kept < MIN_KEPT_NOTES_FOR_DONE) reasons.push(`Only ${kept} kept notes; need ${MIN_KEPT_NOTES_FOR_DONE} of them to be keep`);
    for (const l of uncoveredLenses(g.notes, g.focus)) reasons.push(`Lens not covered: ${l}`);
    const lg = lensGate(g.lensesCovered, g.focus);
    if (lg.have < lg.need) reasons.push(`The report draws on only ${lg.have} lenses; need ${lg.need}`);
    const cited = new Set([...g.report.matchAll(/\[(n\d{3,})\]/gi)].map((m) => m[1].toLowerCase())).size;
    if (cited < MIN_CITED_NOTES_FOR_HIGH_SCORE) reasons.push(`The report cites only ${cited} notes; need ${MIN_CITED_NOTES_FOR_HIGH_SCORE}`);
    if (reasons.length) {
      score = DONE_SCORE - 1;
      missing.push(...reasons);
    }
  }
  return { score, done: score >= DONE_SCORE, missing: [...new Set(missing)].slice(0, 12) };
}

const norm = (t: string) => canonicalQuestion(t).toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * For every lens in `uncovered`, makes sure a question exists whose wording differs from what was asked for
 * that lens before: a repeat is replaced by the lens's alternative template, and a lens without a question gets one.
 */
export function rephraseForUncovered(qs: Question[], previous: Question[], uncovered: string[], task: string): Question[] {
  if (!uncovered.length) return qs;
  const asked = (lens: string) => new Set(previous.filter((q) => q.lens === lens).map((q) => norm(q.text)));
  const out = qs.map((q) => {
    if (!uncovered.includes(q.lens) || !asked(q.lens).has(norm(q.text))) return q;
    const alt = templateQuestion(q.lens, task, true);
    return asked(q.lens).has(norm(alt.text)) ? { ...alt, text: alt.text + ' Use a different kind of source than before.' } : alt;
  });
  for (const lens of uncovered) {
    if (out.some((q) => q.lens === lens)) continue;
    const alt = templateQuestion(lens, task, true);
    out.push(asked(lens).has(norm(alt.text)) ? { ...alt, text: alt.text + ' Use a different kind of source than before.' } : alt);
  }
  // keep within the cap by dropping questions of lenses that are not in `uncovered`, from the end
  for (let i = out.length - 1; i >= 0 && out.length > MAX_QUESTIONS; i--) if (!uncovered.includes(out[i].lens)) out.splice(i, 1);
  // an uncovered lens gets two questions (two different angles), as far as the cap allows
  for (const lens of uncovered) {
    if (out.length >= MAX_QUESTIONS) break;
    if (out.filter((q) => q.lens === lens).length !== 1) continue;
    const used = new Set([...out, ...previous].filter((q) => q.lens === lens).map((q) => norm(q.text)));
    const extra = [templateQuestion(lens, task, true), templateQuestion(lens, task)].find((q) => !used.has(norm(q.text)));
    if (extra) out.push(extra);
  }
  return sortByLens(out);
}
