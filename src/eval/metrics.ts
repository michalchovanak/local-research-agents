// The deterministic metrics: pure functions from a loaded run to numbers. No model, no network, no writes.
// Definitions (one line each) are in definitions.ts and docs/EVAL.md.

import { LENS_IDS, focusOf, lensesWith } from '../engine/lenses.ts';
import type { Focus } from '../engine/lenses.ts';
import type { Note, SourceType } from '../engine/types.ts';
import type { RunData } from './load.ts';
import { bodyOf, bodySentences, citationsIn, findRepeats, hostOf, sectionHeadings } from './text.ts';

export interface Ratio {
  n: number;
  d: number;
  /** n / d, or null when d is 0 (nothing to measure is not the same as 0%) */
  value: number | null;
}
export const ratio = (n: number, d: number): Ratio => ({ n, d, value: d > 0 ? n / d : null });

export const isUsableNote = (n: Note): boolean => n.verdict === 'keep' || n.verdict === 'weak';

export interface CitationCoverage {
  sentences: number;
  all: Ratio;
  withNumber: Ratio;
  /** the first uncited sentences, for looking at */
  uncited: string[];
}

export function citationCoverage(report: string): CitationCoverage {
  const ss = bodySentences(report);
  const num = ss.filter((s) => s.hasNumber);
  const cited = (s: { citations: string[] }) => s.citations.length > 0;
  return {
    sentences: ss.length,
    all: ratio(ss.filter(cited).length, ss.length),
    withNumber: ratio(num.filter(cited).length, num.length),
    uncited: ss.filter((s) => !cited(s)).slice(0, 8).map((s) => s.text),
  };
}

export interface NoteUsage {
  usable: number;
  cited: number;
  ratio: Ratio;
  uncitedIds: string[];
}

/** Usable notes (keep or weak) that the report body cites, over all usable notes. */
export function noteUsage(notes: Note[], report: string): NoteUsage {
  const cited = new Set(citationsIn(bodyOf(report)));
  const usable = notes.filter(isUsableNote);
  const hit = usable.filter((n) => cited.has(n.noteId));
  return { usable: usable.length, cited: hit.length, ratio: ratio(hit.length, usable.length), uncitedIds: usable.filter((n) => !cited.has(n.noteId)).map((n) => n.noteId) };
}

export interface Dangling {
  /** citation marks in the body (a note cited twice counts twice) */
  citations: number;
  /** marks that point at an id nobody saved (note) or nobody gave (fact) */
  missing: string[];
  /** marks that point at a rejected note */
  rejected: string[];
  count: number;
  share: number | null;
}

export function danglingCitations(notes: Note[], factIds: string[], report: string): Dangling {
  const byId = new Map(notes.map((n) => [n.noteId, n]));
  const facts = new Set(factIds);
  const marks = citationsIn(bodyOf(report));
  const missing: string[] = [];
  const rejected: string[] = [];
  for (const id of marks) {
    if (id.startsWith('c')) {
      if (!facts.has(id)) missing.push(id);
    } else {
      const n = byId.get(id);
      if (!n) missing.push(id);
      else if (n.verdict === 'reject') rejected.push(id);
    }
  }
  const count = missing.length + rejected.length;
  return { citations: marks.length, missing: [...new Set(missing)], rejected: [...new Set(rejected)], count, share: marks.length ? count / marks.length : null };
}

export interface Diversity {
  /** distinct notes the body cites (existing ones) */
  citedNotes: number;
  hosts: number;
  topHost: string | null;
  /** share of citations (to notes with a host) that go to the most cited host */
  topHostShare: number | null;
  /** distinct cited notes by source type; null when no cited note carries one */
  bySourceType: Record<string, number> | null;
}

export function sourceDiversity(notes: Note[], report: string): Diversity {
  const byId = new Map(notes.map((n) => [n.noteId, n]));
  const marks = citationsIn(bodyOf(report)).filter((id) => byId.has(id));
  const perHost = new Map<string, number>();
  for (const id of marks) {
    const h = hostOf(byId.get(id)!.url);
    if (h) perHost.set(h, (perHost.get(h) ?? 0) + 1);
  }
  let top: [string, number] | null = null;
  for (const e of perHost) if (!top || e[1] > top[1] || (e[1] === top[1] && e[0] < top[0])) top = e;
  const total = [...perHost.values()].reduce((a, b) => a + b, 0);
  const distinct = [...new Set(marks)].map((id) => byId.get(id)!);
  const types: Record<string, number> = {};
  for (const n of distinct) {
    const t: SourceType | 'unknown' = n.sourceType ?? 'unknown';
    types[t] = (types[t] ?? 0) + 1;
  }
  const anyType = distinct.some((n) => n.sourceType);
  return { citedNotes: distinct.length, hosts: perHost.size, topHost: top ? top[0] : null, topHostShare: top && total ? top[1] / total : null, bySourceType: anyType ? types : null };
}

export interface LensCoverage {
  asked: string[];
  /** asked lenses with at least one cited note whose verdict is keep */
  covered: string[];
  ratio: Ratio;
  /** cited kept notes per asked lens */
  perLens: Record<string, number>;
  /** the run's research focus, null when none was set; the lenses it keeps brief are not in `asked` */
  focus: Focus | null;
}

/** The lenses asked: those on the run's `round.started` events; the six standard lenses when the log has none. */
export function lensesAsked(data: Pick<RunData, 'events'> & { run?: { focus?: unknown } }): string[] {
  const less = lensesWith(focusOf(data.run?.focus), 'less');
  const seen = new Set<string>();
  for (const ev of data.events) {
    if (ev.type !== 'round.started' || !Array.isArray(ev.data.lenses)) continue;
    for (const l of ev.data.lenses) if (typeof l === 'string') seen.add(l);
  }
  const all = seen.size ? [...seen].sort((a, b) => LENS_IDS.indexOf(a) - LENS_IDS.indexOf(b)) : [...LENS_IDS];
  return all.filter((l) => !less.includes(l)); // a lens the requester kept brief is not counted
}

export function lensCoverage(asked: string[], notes: Note[], report: string, focus: Focus | null = null): LensCoverage {
  const cited = new Set(citationsIn(bodyOf(report)));
  const perLens: Record<string, number> = Object.fromEntries(asked.map((l) => [l, 0]));
  for (const n of notes) if (n.verdict === 'keep' && n.lens && n.lens in perLens && cited.has(n.noteId)) perLens[n.lens]++;
  const covered = asked.filter((l) => perLens[l] > 0);
  return { asked, covered, ratio: ratio(covered.length, asked.length), perLens, focus };
}

export interface Repetition {
  sentences: number;
  /** sentences long enough to be compared */
  compared: number;
  repeated: number;
  share: number | null;
  pairs: { sentence: string; earlier: string; score: number }[];
  /** the same count without the Recommendation section: the recommendation restates the sections on purpose, so this is the repetition that is a fault */
  betweenSections: { sentences: number; repeated: number; share: number | null };
}

export function repetition(report: string): Repetition {
  const all = bodySentences(report);
  const ss = all.map((s) => s.text);
  const r = findRepeats(ss);
  const rest = all.filter((s) => s.section.trim().toLowerCase() !== 'recommendation').map((s) => s.text);
  const b = findRepeats(rest);
  const betweenSections = { sentences: rest.length, repeated: b.pairs.length, share: rest.length ? b.pairs.length / rest.length : null };
  return { sentences: ss.length, compared: r.compared, repeated: r.pairs.length, share: ss.length ? r.pairs.length / ss.length : null, pairs: r.pairs.slice(0, 8), betweenSections };
}

export interface Size {
  /** characters of the whole report file */
  reportChars: number;
  /** characters of the body (no Sources, no glossary) */
  bodyChars: number;
  sections: number;
  rounds: number;
  notes: { saved: number; kept: number; weak: number; rejected: number; unreviewed: number };
  wallSeconds: number | null;
  tokens: { input: number; output: number; calls: number; from: 'run.json' | 'events' } | null;
  /** the judge role's score inside the run: it is NOT independent of the run, shown for reference only */
  inRunScore: number | null;
}

function wallSeconds(data: RunData): number | null {
  const a = Date.parse(data.run.startedAt ?? '');
  const b = Date.parse(data.run.finishedAt ?? '');
  if (Number.isFinite(a) && Number.isFinite(b) && b >= a) return Math.round((b - a) / 1000);
  const first = Date.parse(data.events[0]?.ts ?? '');
  const last = Date.parse(data.events[data.events.length - 1]?.ts ?? '');
  return Number.isFinite(first) && Number.isFinite(last) && last >= first ? Math.round((last - first) / 1000) : null;
}

function tokensOf(data: RunData): Size['tokens'] {
  const u = data.run.usage;
  if (u && u.calls > 0) return { input: u.inputTokens, output: u.outputTokens, calls: u.calls, from: 'run.json' };
  let input = 0;
  let output = 0;
  let calls = 0;
  for (const ev of data.events) {
    if (ev.type !== ('llm.usage' as string)) continue;
    calls++;
    if (typeof ev.data.promptTokens === 'number') input += ev.data.promptTokens;
    if (typeof ev.data.completionTokens === 'number') output += ev.data.completionTokens;
  }
  return calls ? { input, output, calls, from: 'events' } : null;
}

export function sizeAndCost(data: RunData): Size {
  const n = data.notes;
  const rounds = data.run.round || Math.max(0, ...data.events.filter((e) => e.type === 'round.started').map((e) => Number(e.data.round) || 0));
  const score = typeof data.run.lastScore === 'number' ? data.run.lastScore : null;
  return {
    reportChars: data.report.length,
    bodyChars: bodyOf(data.report).length,
    sections: sectionHeadings(data.report).length,
    rounds,
    notes: {
      saved: n.length,
      kept: n.filter((x) => x.verdict === 'keep').length,
      weak: n.filter((x) => x.verdict === 'weak').length,
      rejected: n.filter((x) => x.verdict === 'reject').length,
      unreviewed: n.filter((x) => !x.verdict).length,
    },
    wallSeconds: wallSeconds(data),
    tokens: tokensOf(data),
    inRunScore: score,
  };
}

export interface RunScore {
  runId: string;
  task: string;
  reportFile: string;
  status: string;
  reason: string | null;
  mock: boolean;
  model: string;
  provider: string;
  warnings: string[];
  citation: CitationCoverage;
  noteUsage: NoteUsage;
  dangling: Dangling;
  diversity: Diversity;
  lens: LensCoverage;
  repetition: Repetition;
  size: Size;
  /** the model-based metric, present only after --judge */
  precision?: import('./judge.ts').PrecisionResult;
}

/** Scores one loaded run with every deterministic metric. */
export function scoreRun(data: RunData): RunScore {
  const warnings: string[] = [];
  if (data.run.status !== 'finished') warnings.push('run is not finished: the numbers describe a partial run');
  if (!data.report.trim()) warnings.push(`no report (${data.reportFile} is missing or empty)`);
  if (!data.notes.length) warnings.push('the run has no notes');
  if (data.run.mock) warnings.push('mock run: numbers describe the mock provider, not a model');
  return {
    runId: data.id,
    task: data.run.task ?? '',
    reportFile: data.reportFile,
    status: data.run.status,
    reason: data.run.reason ?? null,
    mock: !!data.run.mock,
    model: data.run.model ?? '',
    provider: data.run.provider ?? (data.run.mock ? 'mock' : 'local'),
    warnings,
    citation: citationCoverage(data.report),
    noteUsage: noteUsage(data.notes, data.report),
    dangling: danglingCitations(data.notes, data.factIds, data.report),
    diversity: sourceDiversity(data.notes, data.report),
    lens: lensCoverage(lensesAsked(data), data.notes, data.report, focusOf(data.run.focus)),
    repetition: repetition(data.report),
    size: sizeAndCost(data),
  };
}
