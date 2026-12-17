// A public accuracy number: short factual questions with one known answer (SimpleQA and sets of the same shape) are run
// through the engine as quick runs, and a grader model says for each answer: correct, incorrect, or not attempted.
// This measures whether the answer is right, which the citation and coverage metrics of the eval harness do not.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripGlossary, stripSources } from '../engine/report.ts';
import { startRun } from '../engine/run.ts';
import { listNotes, readReportCanonical } from '../engine/store.ts';
import type { RunHandle } from '../engine/store.ts';
import type { Ask } from './judge.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SAMPLE_FILE = join(ROOT, 'eval', 'accuracy-sample.json');
export const ACCURACY_DIR = join(ROOT, 'eval', 'results');
export const SIMPLEQA_URL = 'https://openaipublic.blob.core.windows.net/simple-evals/simple_qa_test_set.csv';
export const DEFAULT_QUESTIONS = 20;
export const DEFAULT_ACC_ROUNDS = 1;
export const DEFAULT_ACC_MINUTES = 15;

export interface QaItem {
  id: string;
  question: string;
  answer: string;
  topic?: string;
}

export type Grade = 'correct' | 'incorrect' | 'not_attempted';

/** One CSV record per row, RFC 4180: quoted fields, doubled quotes, line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row);
  return rows;
}

/**
 * Reads a question set: SimpleQA's CSV (columns `metadata`, `problem`, `answer`), any CSV with `question`/`problem` and
 * `answer` columns, a JSON array or `{ questions: [...] }`, or JSON lines. Items without a question or an answer are dropped.
 */
export function loadQuestions(path: string): QaItem[] {
  const text = readFileSync(path, 'utf8');
  let raw: Record<string, unknown>[] = [];
  if (/\.csv$/i.test(path)) {
    const rows = parseCsv(text);
    const head = (rows.shift() ?? []).map((h) => h.trim().toLowerCase());
    raw = rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
  } else if (/\.jsonl$/i.test(path)) {
    raw = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, unknown>);
  } else {
    const j = JSON.parse(text) as unknown;
    raw = (Array.isArray(j) ? j : ((j as { questions?: unknown }).questions as unknown[]) ?? []) as Record<string, unknown>[];
  }
  const out: QaItem[] = [];
  raw.forEach((o, i) => {
    const question = String(o.problem ?? o.question ?? '').trim();
    const answer = String(o.answer ?? '').trim();
    if (!question || !answer) return;
    const topic = /'topic':\s*'([^']+)'/.exec(String(o.metadata ?? ''))?.[1] ?? (typeof o.topic === 'string' ? o.topic : undefined);
    out.push({ id: typeof o.id === 'string' && o.id ? o.id : 'q' + String(i + 1).padStart(4, '0'), question, answer, ...(topic ? { topic } : {}) });
  });
  if (!out.length) throw new Error(`${path}: no question with an answer found`);
  return out;
}

/** A reproducible sample: the same seed gives the same questions in the same order (mulberry32 shuffle). */
export function sampleQuestions(items: QaItem[], n: number, seed: number): QaItem[] {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, Math.max(0, Math.min(n, arr.length)));
}

/** The task a question becomes: the question, and a request for one stated answer. */
export const taskFor = (q: QaItem): string => `${q.question}\n\nGive the one specific answer (the name, number or date) in the first sentence of the recommendation. If the sources do not settle it, say that it could not be found.`;

/** What the grader reads: the report without its Sources list and glossary, cut to a size a small model handles. */
export function answerText(report: string, max = 3500): string {
  const body = stripGlossary(stripSources(report)).replace(/\[(?:n|c)\d{3,}\]/g, '').replace(/[ \t]+/g, ' ').trim();
  return body.length > max ? body.slice(0, max) + '\n[...]' : body;
}

const norm = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** True when the gold answer appears word for word in the answer text: a check that needs no model, shown next to the grade. */
export function containsGold(answer: string, gold: string): boolean {
  const g = norm(gold);
  return g.length > 0 && (' ' + norm(answer) + ' ').includes(' ' + g + ' ');
}

export const GRADER_SYSTEM =
  'You grade the answer of a research report against a known correct answer. Reply with one letter only: A, B or C.\n' +
  'A = CORRECT: the report states the correct answer and states nothing that contradicts it. Extra detail, another wording, a rounded number that the question allows, or a hedge that still commits to the correct answer are fine.\n' +
  'B = INCORRECT: the report states an answer that contradicts the correct one, or states several different answers, even with a hedge.\n' +
  'C = NOT ATTEMPTED: the report gives no answer to the question (it says it could not be found, or it talks about something else) and states nothing that contradicts the correct answer.\n' +
  'Judge only against the correct answer given to you, not against what you believe yourself.';

export const graderPrompt = (q: QaItem, answer: string): string => `Question: ${q.question}\nCorrect answer: ${q.answer}\n\nReport:\n"""\n${answer || '(the report is empty)'}\n"""\n\nWhich is it: A (correct), B (incorrect) or C (not attempted)? Reply with the letter only.`;

/** Reads the grader's reply. Null when it is none of the three. */
export function parseGrade(reply: string): Grade | null {
  const t = reply.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const m = /^\W*([ABC])\b/.exec(t) ?? /\b(?:answer|grade)\s*(?:is|:)?\s*([ABC])\b/i.exec(t);
  if (m) return ({ A: 'correct', B: 'incorrect', C: 'not_attempted' } as const)[m[1].toUpperCase() as 'A' | 'B' | 'C'];
  if (/\bnot[ _]attempted\b/i.test(t)) return 'not_attempted';
  if (/\bincorrect\b/i.test(t)) return 'incorrect';
  if (/\bcorrect\b/i.test(t)) return 'correct';
  return null;
}

export interface QaResult {
  id: string;
  question: string;
  gold: string;
  topic?: string;
  runId: string | null;
  outcome: string;
  grade: Grade | null;
  containsGold: boolean;
  seconds: number;
  notes: number;
  answer: string;
}

export interface AccuracySummary {
  version: 1;
  set: string;
  startedAt: string;
  finishedAt: string | null;
  options: { model: string; provider: string; grader: string; mock: boolean; rounds: number; minutes: number; seed: number; search: string };
  totals: Totals;
  results: QaResult[];
}

export interface Totals {
  questions: number;
  graded: number;
  correct: number;
  incorrect: number;
  notAttempted: number;
  /** correct / graded */
  accuracy: number | null;
  /** correct / (correct + incorrect): how often an answer it commits to is right */
  accuracyWhenAttempted: number | null;
  /** harmonic mean of the two, the F-score SimpleQA reports */
  f1: number | null;
  /** share of graded answers that contain the gold answer word for word (no model involved) */
  containsGold: number | null;
  medianSeconds: number | null;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;

export function totalsOf(results: QaResult[]): Totals {
  const graded = results.filter((r) => r.grade);
  const c = graded.filter((r) => r.grade === 'correct').length;
  const i = graded.filter((r) => r.grade === 'incorrect').length;
  const acc = graded.length ? c / graded.length : null;
  const att = c + i ? c / (c + i) : null;
  const secs = results.filter((r) => r.runId).map((r) => r.seconds).sort((a, b) => a - b);
  return {
    questions: results.length,
    graded: graded.length,
    correct: c,
    incorrect: i,
    notAttempted: graded.length - c - i,
    accuracy: acc === null ? null : r4(acc),
    accuracyWhenAttempted: att === null ? null : r4(att),
    f1: acc !== null && att !== null && acc + att > 0 ? r4((2 * acc * att) / (acc + att)) : acc === null ? null : 0,
    containsGold: graded.length ? r4(graded.filter((r) => r.containsGold).length / graded.length) : null,
    medianSeconds: secs.length ? secs[Math.floor(secs.length / 2)] : null,
  };
}

const pct = (x: number | null) => (x === null ? 'n/a' : (x * 100).toFixed(1) + ' %');

export function renderTotals(s: AccuracySummary): string {
  const t = s.totals;
  return [
    `Question set: ${s.set} (${t.questions} questions, seed ${s.options.seed})`,
    `Model: ${s.options.provider}/${s.options.model}; grader: ${s.options.grader}; search: ${s.options.search}; ${s.options.rounds} round(s), ${s.options.minutes} min at most`,
    `Correct:        ${t.correct} of ${t.graded} graded (${pct(t.accuracy)})`,
    `Incorrect:      ${t.incorrect}`,
    `Not attempted:  ${t.notAttempted}`,
    `Correct when it answers: ${pct(t.accuracyWhenAttempted)}; F-score: ${t.f1 === null ? 'n/a' : t.f1.toFixed(3)}`,
    `Gold answer found word for word: ${pct(t.containsGold)} (no model involved)`,
    `Median time per question: ${t.medianSeconds === null ? 'n/a' : Math.round(t.medianSeconds) + ' s'}`,
  ].join('\n');
}

/** One Markdown table row for docs/EVAL.md. */
export const markdownRow = (s: AccuracySummary): string =>
  `| ${s.options.model} | ${s.set} | ${s.totals.graded} | ${pct(s.totals.accuracy)} | ${pct(s.totals.accuracyWhenAttempted)} | ${s.totals.notAttempted} | ${s.options.search} | ${s.options.rounds} | ${(s.finishedAt ?? s.startedAt).slice(0, 10)} |`;

function waitFinished(h: RunHandle, pollMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const onAbort = () => h.requestStop();
    signal?.addEventListener('abort', onAbort, { once: true });
    const tick = () => {
      if (h.run.status !== 'running') {
        signal?.removeEventListener('abort', onAbort);
        done();
      } else setTimeout(tick, pollMs);
    };
    if (signal?.aborted) onAbort();
    tick();
  });
}

export interface AccuracyOptions {
  set: string;
  questions: QaItem[];
  ask: Ask;
  grader: string;
  model?: string;
  provider?: string;
  mock?: boolean;
  rounds?: number;
  minutes?: number;
  seed?: number;
  search?: string;
  resultsDir?: string;
  pollMs?: number;
  log?: (s: string) => void;
  signal?: AbortSignal;
  now?: () => Date;
}

/**
 * Runs every question through the engine, one after another, as a one-page summary, grades the report and writes
 * `<resultsDir>/accuracy-<timestamp>.json` after each question, so an interrupted evaluation keeps what it has.
 */
export async function runAccuracy(o: AccuracyOptions): Promise<{ summary: AccuracySummary; file: string }> {
  const log = o.log ?? (() => {});
  const now = o.now ?? (() => new Date());
  const rounds = o.rounds ?? DEFAULT_ACC_ROUNDS;
  const minutes = o.minutes ?? DEFAULT_ACC_MINUTES;
  const stamp = now().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const file = join(o.resultsDir ?? ACCURACY_DIR, `accuracy-${stamp}.json`);
  const summary: AccuracySummary = {
    version: 1,
    set: o.set,
    startedAt: now().toISOString(),
    finishedAt: null,
    options: { model: o.mock ? 'mock' : o.model ?? '', provider: o.mock ? 'mock' : o.provider ?? 'local', grader: o.grader, mock: !!o.mock, rounds, minutes, seed: o.seed ?? 0, search: o.search ?? '' },
    totals: totalsOf([]),
    results: [],
  };
  const save = () => {
    summary.totals = totalsOf(summary.results);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(summary, null, 2) + '\n');
    renameSync(file + '.tmp', file);
  };
  for (const [k, q] of o.questions.entries()) {
    if (o.signal?.aborted) break;
    const res: QaResult = { id: q.id, question: q.question, gold: q.answer, ...(q.topic ? { topic: q.topic } : {}), runId: null, outcome: 'not started', grade: null, containsGold: false, seconds: 0, notes: 0, answer: '' };
    const t0 = Date.now();
    try {
      const h = startRun({ task: taskFor(q), maxRounds: rounds, maxMinutes: minutes, mock: !!o.mock, model: o.model, provider: o.provider, depth: null, context: null, intakeWaitSec: 0, format: 'summary' });
      res.runId = h.run.id;
      await waitFinished(h, o.pollMs ?? 500, o.signal);
      res.outcome = h.run.reason ?? h.run.status;
      res.seconds = Math.round((Date.now() - t0) / 1000);
      res.notes = listNotes(h.run.id).length;
      res.answer = answerText(readReportCanonical(h.run.id));
      res.containsGold = containsGold(res.answer, q.answer);
      if (o.signal?.aborted) res.outcome = 'interrupted';
      else if (!res.answer) res.grade = 'not_attempted'; // no report at all: nothing was answered
      else {
        const reply = await o.ask(GRADER_SYSTEM, graderPrompt(q, res.answer));
        res.grade = parseGrade(reply);
        if (!res.grade) res.outcome += '; the grader gave no usable reply';
      }
    } catch (e) {
      res.outcome = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
    summary.results.push(res);
    save();
    log(`${String(k + 1).padStart(3)}/${o.questions.length}  ${(res.grade ?? 'not graded').padEnd(13)} ${res.seconds}s  ${q.question.slice(0, 70)}  (gold: ${q.answer.slice(0, 40)})`);
  }
  summary.finishedAt = now().toISOString();
  save();
  return { summary, file };
}
