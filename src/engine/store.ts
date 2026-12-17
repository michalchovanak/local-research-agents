// Run directory, append-only event log, notes, report, run.json, SSE subscribers.

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_TYPES } from './types.ts';
import { RunAbort } from './abort.ts';
import type { DepthPreset, EventType, FinishReason, Note, PauseReason, Question, Run, SourceType, Verdict, WoaEvent } from './types.ts';
import type { FirstLook, TaskKind } from './firstlook.ts';
import { HumanState, WEAK_FLAGGED } from './human.ts';
import type { Focus } from './lenses.ts';
import type { ReportFormat } from './format.ts';
import { annotationCount } from './annotations.ts';
import { canonicalReport, localizeReport } from './i18n.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const RUN_ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
export const NOTE_ID_RE = /^n\d{3,}$/;

export function runsRoot(): string {
  return process.env.LRA_RUNS_DIR ? resolve(process.env.LRA_RUNS_DIR) : join(ROOT, 'runs');
}
export function webRoot(): string {
  return join(ROOT, 'web');
}
function runDir(id: string): string {
  return join(runsRoot(), id);
}
/** The folder of a run. Callers check the id against RUN_ID_RE first. */
export const runPath = runDir;

type Listener = (e: WoaEvent) => void;
const subscribers = new Map<string, Set<Listener>>();
const handles = new Map<string, RunHandle>();

export function subscribe(runId: string, fn: Listener): () => void {
  let set = subscribers.get(runId);
  if (!set) subscribers.set(runId, (set = new Set()));
  set.add(fn);
  return () => {
    set.delete(fn);
    if (set.size === 0) subscribers.delete(runId);
  };
}

function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, path);
}

function newId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${randomBytes(2).toString('hex')}`;
}

export class RunHandle {
  run: Run;
  seq = 0;
  noteSeq = 0;
  reportVersion = 0;
  stopRequested = false;
  /** set by a pause request: the run stops at its next checkpoint, after the model call that is in flight */
  pauseRequested = false;
  /** why the pause was asked for */
  pauseReason: PauseReason = 'user';
  /** aborted (with a RunAbort as reason) on stop request and on the time limit, so in-flight LLM requests end at once */
  readonly abort = new AbortController();
  startMs = Date.now();
  /** latest verdict per note, to keep run.usableNoteCount current */
  private verdicts = new Map<string, Verdict>();
  /** the human in the loop: facts, questions and comments, always equal to the replay of the human.* events */
  human = new HumanState();
  /** rounds of the run this one continues (the first round of this run is baseRound + 1) */
  baseRound = 0;

  constructor(run: Run) {
    this.run = run;
  }

  get dir(): string {
    return runDir(this.run.id);
  }

  emit(type: EventType, agent: string | undefined, data: Record<string, unknown>): WoaEvent {
    const ev: WoaEvent = { seq: ++this.seq, ts: new Date().toISOString(), runId: this.run.id, type, data };
    if (agent) {
      // keep envelope key order: seq, ts, runId, type, agent, data
      const withAgent: WoaEvent = { seq: ev.seq, ts: ev.ts, runId: ev.runId, type, agent, data };
      return this.write(withAgent);
    }
    return this.write(ev);
  }

  private write(ev: WoaEvent): WoaEvent {
    appendFileSync(join(this.dir, 'events.jsonl'), JSON.stringify(ev) + '\n');
    if (ev.type === 'round.started') this.run.round = Number(ev.data.round);
    if (ev.type === 'judge.verdict') this.run.lastScore = Number(ev.data.score);
    if (ev.type === 'round.started' || ev.type.startsWith('human.')) this.human.apply(ev);
    this.run.eventCount = ev.seq;
    this.trackStats(ev);
    this.saveRun();
    const set = subscribers.get(this.run.id);
    if (set) {
      for (const fn of [...set]) {
        try {
          fn(ev);
        } catch {
          /* a broken subscriber must not break the run */
        }
      }
    }
    return ev;
  }

  private trackStats(ev: WoaEvent): void {
    if (ev.type === 'note.saved') this.run.noteCount++;
    else if (ev.type === 'note.reviewed') {
      const v = ev.data.verdict;
      if (typeof ev.data.noteId === 'string' && (v === 'keep' || v === 'weak' || v === 'reject')) {
        this.verdicts.set(ev.data.noteId, v);
        this.run.usableNoteCount = [...this.verdicts.values()].filter((x) => x !== 'reject').length;
      }
    } else if (isFetchOk(ev)) this.run.pagesRead++;
  }

  /** a finished run reopened to take late comments: not registered as active, its counters seeded from the drawer */
  seedStats(notes: Note[]): void {
    for (const n of notes) if (n.verdict) this.verdicts.set(n.noteId, n.verdict);
  }

  /** adds one model call to the run's token totals (the totals are saved with the next event) */
  addUsage(inputTokens: number | undefined, outputTokens: number | undefined): void {
    const u = (this.run.usage ??= { inputTokens: 0, outputTokens: 0, calls: 0 });
    u.inputTokens += inputTokens && inputTokens > 0 ? Math.round(inputTokens) : 0;
    u.outputTokens += outputTokens && outputTokens > 0 ? Math.round(outputTokens) : 0;
    u.calls++;
  }

  saveRun(): void {
    writeJsonAtomic(join(this.dir, 'run.json'), this.run);
  }

  finish(reason: FinishReason, message?: string): void {
    if (this.run.status === 'finished') return;
    this.run.status = 'finished';
    this.run.reason = reason;
    this.run.finishedAt = new Date().toISOString();
    delete this.run.pausedAt;
    delete this.run.pauseReason;
    this.emit('run.finished', undefined, message ? { reason, message } : { reason });
    handles.delete(this.run.id);
    clearRunState(this.run.id);
    for (const fn of [...finishListeners]) {
      try {
        fn(this.run);
      } catch {
        /* a broken listener must not break the run */
      }
    }
  }

  /** The run stops working but is not over: its checkpoint stays in the run folder and `resumeRun` goes on from it. */
  pause(reason: PauseReason, message?: string): void {
    if (this.run.status !== 'running') return;
    this.run.status = 'paused';
    this.run.pausedAt = new Date().toISOString();
    this.run.pauseReason = reason;
    this.run.elapsedMs = Math.max(0, Date.now() - this.startMs);
    this.emit('run.paused', undefined, message ? { reason, message } : { reason });
    handles.delete(this.run.id);
  }

  /** Ask the run to pause at its next checkpoint. In-flight model calls are left to finish. */
  requestPause(reason: PauseReason = 'user'): void {
    this.pauseRequested = true;
    this.pauseReason = reason;
    this.human.poke();
  }

  requestStop(): void {
    this.stopRequested = true;
    if (!this.abort.signal.aborted) this.abort.abort(new RunAbort('stopped', 'Stopped by request'));
  }
}

/** a successful page fetch (the "taking the next candidate" line is a note about a replacement, not a fetch) */
export function isFetchOk(ev: { type: string; data: Record<string, unknown> }): boolean {
  return ev.type === 'tool.result' && ev.data.tool === 'fetch_page' && ev.data.ok === true && !/^taking the next candidate/.test(String(ev.data.summary ?? ''));
}

/** The `# ` title of a report, or null. */
export function titleOfReport(text: string): string | null {
  const m = /^#[ \t]+(\S.*?)[ \t#]*$/m.exec(text);
  return m ? m[1].trim() || null : null;
}

export function createRun(o: { task: string; maxRounds: number; maxMinutes: number; mock: boolean; model: string; provider?: string; depth?: DepthPreset | null; context?: string | null; intakeWaitSec?: number; continuedFrom?: string; focus?: Focus | null; format?: ReportFormat | null; docsDir?: string | null }): RunHandle {
  const id = newId();
  const run: Run = {
    id,
    task: o.task,
    status: 'running',
    reason: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    maxRounds: o.maxRounds,
    maxMinutes: o.maxMinutes,
    mock: o.mock,
    model: o.model,
    ...(o.provider ? { provider: o.provider } : {}),
    usage: { inputTokens: 0, outputTokens: 0, calls: 0 },
    round: 0,
    lastScore: null,
    eventCount: 0,
    depth: o.depth ?? null,
    title: null,
    noteCount: 0,
    usableNoteCount: 0,
    pagesRead: 0,
    reportChars: 0,
    context: o.context ?? null,
    intakeWaitSec: o.intakeWaitSec ?? 0,
    ...(o.continuedFrom ? { continuedFrom: o.continuedFrom } : {}),
    ...(o.focus ? { focus: o.focus } : {}),
    ...(o.format && o.format !== 'report' ? { format: o.format } : {}),
    ...(o.docsDir ? { docsDir: o.docsDir } : {}),
  };
  mkdirSync(join(runDir(id), 'drawer'), { recursive: true });
  const h = new RunHandle(run);
  h.saveRun();
  appendFileSync(join(runDir(id), 'events.jsonl'), '');
  handles.set(id, h);
  return h;
}

const finishListeners = new Set<(run: Run) => void>();
/** Called after a run has finished (not when it pauses). The queue uses it to start the next run. */
export function onRunFinished(fn: (run: Run) => void): () => void {
  finishListeners.add(fn);
  return () => finishListeners.delete(fn);
}

export function activeRun(): RunHandle | null {
  for (const h of handles.values()) if (h.run.status === 'running') return h;
  return null;
}
export function getHandle(id: string): RunHandle | null {
  return handles.get(id) ?? null;
}

export function getRun(id: string): Run | null {
  if (!RUN_ID_RE.test(id)) return null;
  const live = handles.get(id);
  if (live) return live.run;
  let run: Run;
  try {
    run = JSON.parse(readFileSync(join(runDir(id), 'run.json'), 'utf8')) as Run;
  } catch {
    return null;
  }
  return withStats(run);
}

/** Runs written before the library fields existed: compute them once from the stored files and cache them in run.json. */
function withStats(run: Run): Run {
  if (typeof run.noteCount === 'number' && typeof run.usableNoteCount === 'number' && typeof run.pagesRead === 'number' && typeof run.reportChars === 'number' && run.title !== undefined && run.depth !== undefined) return run;
  const notes = listNotes(run.id);
  const report = readReport(run.id);
  run.noteCount = notes.length;
  run.usableNoteCount = notes.filter((n) => n.verdict === 'keep' || n.verdict === 'weak').length;
  run.pagesRead = readEvents(run.id).filter(isFetchOk).length;
  run.reportChars = report.length;
  run.title = titleOfReport(report);
  run.depth ??= null;
  try {
    writeJsonAtomic(join(runDir(run.id), 'run.json'), run);
  } catch {
    /* read-only store: the computed values are still returned */
  }
  return run;
}

export type DeleteResult = 'deleted' | 'invalid' | 'not_found' | 'active';

/** Deletes a finished run's folder. The id must match the run-id pattern, so nothing outside the runs directory is reachable. */
export function deleteRun(id: string): DeleteResult {
  if (typeof id !== 'string' || !RUN_ID_RE.test(id)) return 'invalid';
  const dir = join(runsRoot(), id);
  if (resolve(dir) !== dir || !existsSync(join(dir, 'run.json'))) return 'not_found';
  const live = handles.get(id);
  if (live && live.run.status === 'running') return 'active';
  const run = getRun(id);
  if (run && run.status === 'running') return 'active';
  rmSync(dir, { recursive: true, force: true });
  handles.delete(id);
  subscribers.delete(id);
  return 'deleted';
}

export function listRuns(): Run[] {
  let names: string[] = [];
  try {
    names = readdirSync(runsRoot());
  } catch {
    return [];
  }
  const runs: Run[] = [];
  for (const n of names) {
    const r = getRun(n);
    // a copy: the live run object is the one that is saved to run.json, and the count is not part of it
    if (r) runs.push({ ...r, annotationCount: annotationCount(runDir(r.id)) });
  }
  runs.sort((a, b) => (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : a.id < b.id ? 1 : -1));
  return runs;
}

export function readEvents(id: string, since = 0): WoaEvent[] {
  let text = '';
  try {
    text = readFileSync(join(runDir(id), 'events.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const out: WoaEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      const ev = JSON.parse(line) as WoaEvent;
      if (ev.seq > since) out.push(ev);
    } catch {
      /* ignore a torn line */
    }
  }
  return out;
}

/**
 * Runs left in "running" by a previous process (a crash, a restart, a force quit). One that has a checkpoint becomes
 * paused and can be resumed from it; one that never got as far as a checkpoint is finished with an error.
 */
export function recoverRuns(): number {
  let count = 0;
  for (const r of listRuns()) {
    if (r.status !== 'running' || handles.has(r.id)) continue;
    const { annotationCount: _a, ...run } = r;
    const h = new RunHandle(run as Run);
    const evs = readEvents(r.id);
    h.seq = evs.length ? evs[evs.length - 1].seq : 0;
    const state = readRunState(r.id);
    if (state) {
      // the time it worked is not known exactly: the last event is the latest moment it was certainly working
      const last = evs.length ? Date.parse(evs[evs.length - 1].ts) : NaN;
      h.startMs = Date.now() - Math.max(0, (Number.isFinite(last) ? last : Date.now()) - (state.startedMs || Date.parse(r.startedAt)));
      h.pause('interrupted', 'The app was closed or restarted while this run was working');
    } else h.finish('error', 'server restarted');
    count++;
  }
  return count;
}

// ---- the checkpoint of a run that is working (runs/<id>/state.json) ----

export type RunStage = 'plan' | 'scout' | 'review' | 'write';
export interface RunState {
  version: 1;
  /** the round of THIS run that is in progress (1 = its first) */
  n: number;
  /** what the round does next: plan its questions, research them, review the notes, write and judge the report */
  stage: RunStage;
  /** the first questions to the requester were asked (they are not asked again after a pause) */
  intakeAsked: boolean;
  /** the first look and the kind of task the plan settled on */
  firstLook?: FirstLook | null;
  kind?: TaskKind;
  /** the questions of round n (stage scout and later), else those of the round before */
  questions: Question[];
  /** the judge's last list of what is missing */
  missing: string[];
  /** every question asked so far, for the follow-up duplicate check */
  asked: string[];
  /** open threads from the moderator of the round before */
  threads: string[];
  gaps: unknown;
  /** stage scout: the questions each scout has finished, and what a scout that is done told the team */
  done: Record<string, string[]>;
  summaries: Record<string, string>;
  searches: { total: number; blocked: number };
  /** when this stretch of work began, as a time on the run's own clock (now minus the time worked so far) */
  startedMs: number;
}

const statePath = (id: string) => join(runDir(id), 'state.json');

export function writeRunState(h: RunHandle, s: RunState): void {
  try {
    writeJsonAtomic(statePath(h.run.id), s);
  } catch (e) {
    console.error('could not write the run checkpoint:', e instanceof Error ? e.message : e);
  }
}

export function readRunState(id: string): RunState | null {
  if (!RUN_ID_RE.test(id)) return null;
  try {
    const j = JSON.parse(readFileSync(statePath(id), 'utf8')) as RunState;
    if (j && j.version === 1 && Number.isInteger(j.n) && j.n >= 1 && ['plan', 'scout', 'review', 'write'].includes(j.stage) && Array.isArray(j.questions)) return j;
  } catch {
    /* missing or torn: no checkpoint */
  }
  return null;
}

export function clearRunState(id: string): void {
  try {
    rmSync(statePath(id), { force: true });
  } catch {
    /* nothing to remove */
  }
}

/**
 * A paused run brought back as a live handle: the event sequence, the human state, the note counter, the report version
 * and the verdict counts are rebuilt from the run folder, and it is registered as the active run. Null when it is not paused.
 */
export function reviveRun(runId: string): RunHandle | null {
  if (handles.has(runId)) return null;
  const run = getRun(runId);
  if (!run || run.status !== 'paused') return null;
  const h = new RunHandle(run);
  const evs = readEvents(runId);
  h.seq = evs.length ? evs[evs.length - 1].seq : 0;
  h.human = HumanState.fromEvents(evs);
  const notes = listNotes(runId);
  h.noteSeq = notes.reduce((m, n) => Math.max(m, Number(n.noteId.slice(1)) || 0), 0);
  h.reportVersion = evs.filter((e) => e.type === 'report.updated').length;
  h.seedStats(notes);
  h.startMs = Date.now() - Math.max(0, run.elapsedMs ?? 0);
  run.status = 'running';
  run.pausedAt = null;
  run.pauseReason = null;
  handles.set(runId, h);
  h.saveRun();
  return h;
}

// ---- notes ----

function oneLine(s: string, max: number): string {
  return s.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function serializeNote(n: Note): string {
  const head = [`# ${n.title}`, `- id: ${n.noteId}`, `- url: ${n.url}`, `- by: ${n.by}`, `- round: ${n.round}`];
  if (n.lens) head.push(`- lens: ${n.lens}`);
  if (n.sourceType) head.push(`- sourceType: ${n.sourceType}`);
  head.push(`- published: ${n.published ?? 'unknown'}`);
  if (n.vendorClaim) head.push('- vendorClaim: true');
  if (n.flagged) head.push('- flagged: true');
  if (n.pinned) head.push('- pinned: true');
  if (n.weakReasons?.length) head.push(`- weakReasons: ${n.weakReasons.map((r) => oneLine(r, 80)).join('; ')}`);
  if (n.quote) head.push(`- quote: ${oneLine(n.quote, 400)}`);
  if (n.quoteVerified !== undefined) head.push(`- quoteVerified: ${n.quoteVerified}`);
  if (n.followupOf) head.push(`- followupOf: ${n.followupOf}`);
  if (n.verdict) head.push(`- verdict: ${n.verdict}`);
  if (n.reason) head.push(`- reason: ${n.reason}`);
  return head.join('\n') + '\n\n' + n.body.trim() + '\n';
}

export function parseNote(text: string, fallbackId = ''): Note {
  const lines = text.split('\n');
  let i = 0;
  let title = '';
  if (lines[0]?.startsWith('# ')) {
    title = lines[0].slice(2).trim();
    i = 1;
  }
  const meta: Record<string, string> = {};
  while (i < lines.length && lines[i].trim() !== '') {
    const m = /^- (\w+): ?(.*)$/.exec(lines[i]);
    if (m) meta[m[1]] = m[2];
    i++;
  }
  const body = lines.slice(i + 1).join('\n').trim();
  const v = meta.verdict;
  return {
    noteId: meta.id || fallbackId,
    title,
    url: meta.url ?? '',
    by: meta.by ?? '',
    round: Number(meta.round) || 0,
    lens: meta.lens ? meta.lens : null,
    sourceType: SOURCE_TYPES.includes(meta.sourceType as SourceType) ? (meta.sourceType as SourceType) : null,
    published: meta.published && meta.published !== 'unknown' ? meta.published : null,
    ...(meta.vendorClaim === 'true' ? { vendorClaim: true } : {}),
    ...(meta.flagged === 'true' ? { flagged: true } : {}),
    ...(meta.pinned === 'true' ? { pinned: true } : {}),
    ...(meta.quote ? { quote: meta.quote } : {}),
    ...(meta.quoteVerified === 'true' || meta.quoteVerified === 'false' ? { quoteVerified: meta.quoteVerified === 'true' } : {}),
    ...(/^n\d{3,}$/.test(meta.followupOf ?? '') ? { followupOf: meta.followupOf } : {}),
    verdict: v === 'keep' || v === 'weak' || v === 'reject' ? v : null,
    ...(meta.weakReasons ? { weakReasons: meta.weakReasons.split(/\s*;\s*/).filter(Boolean) } : {}),
    reason: meta.reason ? meta.reason : null,
    body,
  };
}

export function addNote(
  h: RunHandle,
  n: { title: string; url: string; by: string; round: number; body: string; lens?: string | null; sourceType?: SourceType | null; published?: string | null; vendorClaim?: boolean; quote?: string; quoteVerified?: boolean; followupOf?: string },
): Note {
  const noteId = 'n' + String(++h.noteSeq).padStart(3, '0');
  const note: Note = {
    noteId,
    title: oneLine(n.title, 200) || '(untitled)',
    url: oneLine(n.url, 2000),
    by: n.by,
    round: n.round,
    lens: n.lens || null,
    sourceType: n.sourceType && SOURCE_TYPES.includes(n.sourceType) ? n.sourceType : null,
    published: n.published || null,
    ...(n.vendorClaim ? { vendorClaim: true } : {}),
    ...(n.quote ? { quote: oneLine(n.quote, 400) } : {}),
    quoteVerified: n.quoteVerified ?? true,
    ...(n.followupOf && /^n\d{3,}$/.test(n.followupOf) ? { followupOf: n.followupOf } : {}),
    verdict: null,
    reason: null,
    body: n.body.trim().slice(0, 4000),
  };
  writeFileSync(join(h.dir, 'drawer', noteId + '.md'), serializeNote(note));
  return note;
}

export function readNote(runId: string, noteId: string): Note | null {
  if (!RUN_ID_RE.test(runId) || !NOTE_ID_RE.test(noteId)) return null;
  try {
    return parseNote(readFileSync(join(runDir(runId), 'drawer', noteId + '.md'), 'utf8'), noteId);
  } catch {
    return null;
  }
}

export function listNotes(runId: string): Note[] {
  if (!RUN_ID_RE.test(runId)) return [];
  let names: string[] = [];
  try {
    names = readdirSync(join(runDir(runId), 'drawer'));
  } catch {
    return [];
  }
  const out: Note[] = [];
  for (const f of names.sort()) {
    const m = /^(n\d{3,})\.md$/.exec(f);
    if (!m) continue;
    const n = readNote(runId, m[1]);
    if (n) out.push(n);
  }
  return out;
}

export function setVerdict(h: RunHandle, noteId: string, verdict: Verdict, reason: string, weakReasons: string[] = []): void {
  const n = readNote(h.run.id, noteId);
  if (!n) return;
  n.verdict = verdict;
  if (verdict === 'weak' && weakReasons.length) n.weakReasons = weakReasons;
  else delete n.weakReasons;
  n.reason = oneLine(reason, 300) || null;
  writeFileSync(join(h.dir, 'drawer', noteId + '.md'), serializeNote(n));
}

// ---- report ----

export function writeReport(h: RunHandle, canonical: string): { version: number; chars: number } {
  // the engine works with English headings; the file the requester reads has them in the language of the task
  const text = localizeReport(canonical, h.run.lang);
  // through a temporary file, so a crash while writing never leaves half a report (the earlier version stays)
  const path = join(h.dir, 'report.md');
  writeFileSync(path + '.tmp', text);
  renameSync(path + '.tmp', path);
  h.reportVersion++;
  h.run.title = titleOfReport(text);
  h.run.reportChars = text.length;
  h.saveRun();
  return { version: h.reportVersion, chars: text.length };
}

/** report.md with the engine's headings in their English form, for code that looks sections up by heading */
export function readReportCanonical(runId: string): string {
  return canonicalReport(readReport(runId));
}

export function readReport(runId: string): string {
  if (!RUN_ID_RE.test(runId)) return '';
  const p = join(runDir(runId), 'report.md');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

// ---- section cache (runs/<id>/sections.json) ----

export interface CachedSection {
  heading: string;
  noteIds: string[];
  /** the round in which the text was written */
  round: number;
  text: string;
}
export interface SectionCache {
  version: 1;
  /** key = heading + sorted note ids with their verdicts (see compose.ts sectionKey) */
  sections: Record<string, CachedSection>;
}

export function emptySectionCache(): SectionCache {
  return { version: 1, sections: {} };
}

export function readSectionCache(runId: string): SectionCache {
  if (!RUN_ID_RE.test(runId)) return emptySectionCache();
  try {
    const j = JSON.parse(readFileSync(join(runDir(runId), 'sections.json'), 'utf8')) as SectionCache;
    if (j && j.version === 1 && j.sections && typeof j.sections === 'object') return j;
  } catch {
    /* missing or torn: start empty */
  }
  return emptySectionCache();
}

export function writeSectionCache(h: RunHandle, cache: SectionCache): void {
  writeJsonAtomic(join(h.dir, 'sections.json'), cache);
}

// ---- the requester's tags on notes (deterministic, no LLM) ----

export interface NoteEffect {
  changed: boolean;
  verdict: Verdict | null;
  reason: string | null;
  weakReasons: string[];
}

/** "weak-source": the note is flagged; a kept note becomes weak, a weak one gets the reason, a rejected one stays rejected. Never raises a verdict. */
export function flagNote(runId: string, noteId: string): NoteEffect | null {
  const n = readNote(runId, noteId);
  if (!n) return null;
  n.flagged = true;
  let changed = false;
  if (n.verdict === 'keep' || n.verdict === 'weak') {
    const reasons = new Set(n.weakReasons ?? []);
    const had = reasons.has(WEAK_FLAGGED);
    reasons.add(WEAK_FLAGGED);
    changed = n.verdict === 'keep' || !had;
    n.verdict = 'weak';
    n.weakReasons = [...reasons];
    if (changed) n.reason = oneLine(`weak (${n.weakReasons.join('; ')})`, 300);
  }
  writeFileSync(join(runDir(runId), 'drawer', noteId + '.md'), serializeNote(n));
  return { changed, verdict: n.verdict, reason: n.reason, weakReasons: n.weakReasons ?? [] };
}

/** "important": the note is pinned; the writer prioritises it. The verdict does not change (a rejected note stays rejected). */
export function pinNote(runId: string, noteId: string): boolean {
  const n = readNote(runId, noteId);
  if (!n) return false;
  n.pinned = true;
  writeFileSync(join(runDir(runId), 'drawer', noteId + '.md'), serializeNote(n));
  return true;
}

// ---- finished runs: late comments and continuation ----

/** A finished run reopened for appending events (late comments). Not registered as active. Null when the run is unknown. */
export function reopenRun(runId: string): RunHandle | null {
  const live = handles.get(runId);
  if (live) return live;
  const run = getRun(runId);
  if (!run) return null;
  const h = new RunHandle(run);
  const evs = readEvents(runId);
  h.seq = evs.length ? evs[evs.length - 1].seq : 0;
  h.human = HumanState.fromEvents(evs);
  h.seedStats(listNotes(runId));
  return h;
}

/** The human state of any run (live or finished), rebuilt from the event log when the run is not live. */
export function humanOf(runId: string): HumanState {
  const live = handles.get(runId);
  if (live) return live.human;
  return HumanState.fromEvents(readEvents(runId));
}

/** Copies the drawer (notes with their verdicts, flags and pins) and the section cache of `from` into the new run `h`. */
export function seedFromRun(h: RunHandle, fromId: string): void {
  const notes = listNotes(fromId);
  for (const n of notes) writeFileSync(join(h.dir, 'drawer', n.noteId + '.md'), serializeNote(n));
  h.noteSeq = notes.reduce((m, n) => Math.max(m, Number(n.noteId.slice(1)) || 0), 0);
  const cache = readSectionCache(fromId);
  if (Object.keys(cache.sections).length) writeSectionCache(h, cache);
  h.run.noteCount = notes.length;
  h.run.usableNoteCount = notes.filter((n) => n.verdict === 'keep' || n.verdict === 'weak').length;
  h.seedStats(notes);
  h.saveRun();
}
