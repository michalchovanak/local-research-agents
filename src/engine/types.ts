// Shared types and constants. See docs/PROTOCOL.md.
import type { FirstLook, TaskKind } from './firstlook.ts';
import type { Lang } from './i18n.ts';

import type { HumanView, RawAsked, RawTriage } from './human.ts';
import type { Focus } from './lenses.ts';
import type { DocSet } from './docs.ts';
import type { ReportFormat } from './format.ts';

export type Role = 'scout' | 'skeptic' | 'editor' | 'reader' | 'judge';

export interface AgentDef {
  id: string;
  name: string;
  role: Role;
  color: string;
}

export const AGENTS: AgentDef[] = [
  { id: 'scout-a', name: 'Ada', role: 'scout', color: '#5cc8ff' },
  { id: 'scout-b', name: 'Bruno', role: 'scout', color: '#7ee787' },
  { id: 'skeptic', name: 'Sol', role: 'skeptic', color: '#ff7b72' },
  { id: 'editor', name: 'Edith', role: 'editor', color: '#e3b341' },
  { id: 'reader', name: 'Nora', role: 'reader', color: '#f778ba' },
  { id: 'judge', name: 'Jude', role: 'judge', color: '#d2a8ff' },
];

export type EventType =
  | 'run.started'
  | 'run.paused'
  | 'run.resumed'
  | 'round.started'
  | 'agent.moved'
  | 'agent.status'
  | 'agent.said'
  | 'tool.called'
  | 'tool.result'
  | 'note.saved'
  | 'note.reviewed'
  | 'report.updated'
  | 'report.section'
  | 'report.section.done'
  | 'report.reviewed'
  | 'report.deduped'
  | 'followup.asked'
  | 'notes.unused'
  | 'judge.verdict'
  | 'human.context'
  | 'human.carried'
  | 'human.asked'
  | 'human.answered'
  | 'human.skipped'
  | 'human.waiting'
  | 'human.resumed'
  | 'human.commented'
  | 'human.resolved'
  | 'run.finished';

export type FinishReason = 'done' | 'max_rounds' | 'max_time' | 'stopped' | 'error';
export type PauseReason = 'user' | 'interrupted' | 'model' | 'shutdown';
export type Verdict = 'keep' | 'weak' | 'reject';

export interface WoaEvent {
  seq: number;
  ts: string;
  runId: string;
  type: EventType;
  agent?: string;
  data: Record<string, unknown>;
}

export interface Run {
  id: string;
  task: string;
  /** what the editor took the task for after the first look: one named thing to identify, or open research (absent = research) */
  kind?: TaskKind;
  /** the language of the task; the engine's own headings and sentences in report.md are written in it (absent = English) */
  lang?: Lang;
  /** `paused`: not working, its state is in the run folder (state.json) and it can be resumed */
  status: 'running' | 'finished' | 'paused';
  reason: FinishReason | null;
  startedAt: string;
  finishedAt: string | null;
  maxRounds: number;
  maxMinutes: number;
  mock: boolean;
  model: string;
  /** who answered the model calls: 'local' (LM Studio), a cloud provider id, or 'mock' (additive; absent in older runs = local) */
  provider?: string;
  /** tokens summed over every model call of the run (additive; absent in older runs) */
  usage?: RunUsage;
  round: number;
  lastScore: number | null;
  eventCount: number;
  /** depth preset the run was started with (quick | standard | overnight), null when none was given */
  depth: DepthPreset | null;
  /** the report's `# ` title; null until a report exists */
  title: string | null;
  noteCount: number;
  /** notes with verdict keep or weak */
  usableNoteCount: number;
  /** successful fetch_page calls */
  pagesRead: number;
  reportChars: number;
  /** what the requester told us at the start (additive; null/absent when nothing was given) */
  context?: string | null;
  /** seconds the engine waits for the answers to the intake questions (additive) */
  intakeWaitSec?: number;
  /** the run this one continues (additive) */
  continuedFrom?: string;
  /** the requester's research focus: lens id -> 'more' | 'less'; absent or null = every lens normal (additive) */
  focus?: Focus | null;
  /** a folder of the requester's own documents the scouts may quote from (absolute path; additive) */
  docsDir?: string;
  /** when the run was paused, and why: you asked, the app was closed or crashed, or the model server went away (additive) */
  pausedAt?: string | null;
  pauseReason?: PauseReason | null;
  /** time the run has worked so far, without its pauses (set when it pauses; the time limit counts this) */
  elapsedMs?: number;
  /** the shape of the result: a full report (absent), a one-page summary or a comparison table (additive) */
  format?: ReportFormat;
  /** the reader's own highlights and notes on the report; added to the library list and the run view, never saved in run.json (additive) */
  annotationCount?: number;
}

export interface RunUsage {
  inputTokens: number;
  outputTokens: number;
  calls: number;
}

export type DepthPreset = 'quick' | 'standard' | 'overnight';
export const DEPTH_PRESETS: Record<DepthPreset, { maxRounds: number; maxMinutes: number }> = {
  quick: { maxRounds: 2, maxMinutes: 45 },
  standard: { maxRounds: 4, maxMinutes: 150 },
  overnight: { maxRounds: 8, maxMinutes: 480 },
};

export type SourceType = 'primary' | 'publication' | 'aggregator' | 'other';
export const SOURCE_TYPES: SourceType[] = ['primary', 'publication', 'aggregator', 'other'];

/** A research question tagged with the lens it belongs to (see lenses.ts). */
export interface Question {
  text: string;
  lens: string;
  /** set on a follow-up question: the id of the note (saved by the same scout this round) that led to it */
  followupOf?: string;
}

export interface Note {
  noteId: string;
  title: string;
  url: string;
  by: string;
  round: number;
  /** lens of the question the note was gathered for; null only for notes written before lenses existed */
  lens: string | null;
  sourceType: SourceType | null;
  /** publication date of the source as found on the page (YYYY, YYYY-MM or YYYY-MM-DD) or null */
  published: string | null;
  /** true when the page's publisher sells the product whose benefits the note reports; absent/false otherwise */
  vendorClaim?: boolean;
  /** one sentence copied from the page, kept only when it was found in the fetched text; absent otherwise */
  quote?: string;
  /** false when the page reader's quote was not found in the fetched page text (and was dropped); absent in old notes */
  quoteVerified?: boolean;
  /** set on a note that was saved while researching a follow-up question: the id of the note that led to the question (additive) */
  followupOf?: string;
  verdict: Verdict | null;
  /** true after the requester tagged the note "weak-source": its verdict is at most `weak` */
  flagged?: boolean;
  /** true after the requester tagged the note "important": the writer prioritises it (the verdict is unchanged) */
  pinned?: boolean;
  /** why a `weak` verdict was given (engine-derived: "vendor claim", "aggregator", ...); absent unless weak */
  weakReasons?: string[];
  reason: string | null;
  body: string;
}

// --- engine internals shared by run.ts, agents.ts and mock.ts ---

export interface ToolOutcome {
  ok: boolean;
  /** short line for the tool.result event */
  summary: string;
  /** text handed back to the model (unwrapped) */
  text: string;
}

export interface NoteInput {
  title: string;
  url: string;
  body: string;
  lens?: string;
  sourceType?: SourceType;
  published?: string | null;
  vendorClaim?: boolean;
  quote?: string;
  quoteVerified?: boolean;
  followupOf?: string;
}

/** What the skeptic LLM answers per note; the engine derives the verdict (see verdict.ts). */
export interface Review {
  noteId: string;
  onTopic: boolean;
  /** id of an earlier note this one repeats, else null */
  duplicateOf: string | null;
  hasCheckableClaim: boolean;
  reason: string;
}

export interface Ctx {
  readonly task: string;
  round: number;
  /** the results of the first look (absent: none was made) */
  firstLook?: FirstLook | null;
  /** lookup or research, set by the plan (absent = research) */
  kind?: TaskKind;
  /** the language of the task as the editor reported it, when the plan did */
  lang?: Lang;
  /** throws RunAbort when a stop was requested or the time budget is spent */
  checkpoint(): void;
  /** web searches of the current round (total and those the search engines blocked); absent in tests that build their own context */
  searches?: { total: number; blocked: number };
  move(agent: string, to: string): void;
  status(agent: string, text: string): void;
  say(agent: string, text: string, to?: string): void;
  callTool(agent: string, tool: string, callSummary: string, fn: () => Promise<ToolOutcome>): Promise<ToolOutcome>;
  /** emits a `tool.result` line without a matching `tool.called` (a visible reason such as "no note: ...") */
  toolResult(agent: string, tool: string, ok: boolean, summary: string): void;
  saveNote(agent: string, n: NoteInput): Note;
  /** emits `report.section` (the editor starts a section; `cached` = the text is reused without an LLM call) */
  sectionEvent(info: { heading: string; noteIds: string[]; cached: boolean; moderator?: boolean }): void;
  /** emits `report.section.done` when a section that was announced with `cached: false` is finished (`ok: false` = it became the placeholder) */
  sectionDone?(info: { heading: string; ok: boolean }): void;
  /** all notes of the run (with bodies) */
  notes(): Note[];
  sleep(ms: number): Promise<void>;
  /** report the measurements of one LLM call (emits llm.usage when there are output tokens) */
  usage(agent: string, u: { model: string; promptTokens?: number; completionTokens?: number; ms: number; concurrent?: number }): void;
  /** aborts in-flight LLM requests when the run is stopped, runs out of time, or a sibling lane failed (reason: a RunAbort) */
  readonly signal?: AbortSignal;
  /** the provider every model call of this run goes to ('local' when absent) */
  readonly provider?: string;
  /** what the requester told us: facts, open assumptions, writing instructions (absent in read-only contexts) */
  human?(): HumanView;
  /** the requester's research focus (absent = none) */
  readonly focus?: Focus | null;
  /** judge items that were researched in two rounds without a new kept note and are not asked again (absent = none) */
  readonly gaveUp?: string[];
  /** the shape of the result the requester chose (absent = a full report) */
  readonly format?: ReportFormat;
  /** the requester's own documents, read when the run started (absent = none) */
  docs?: DocSet | null;
  /** a scout has finished one of its questions (the run's checkpoint records it, so a resumed run does not research it again) */
  onQuestionDone?: (agent: string, q: Question) => void;
  /** a lane of concurrent work failed: tell the other lanes to stop at once (the pool rethrows the first error) */
  cancelLanes?(e: unknown): void;
  /** the share of the run's time budget that is still left, 1 = all of it, 0 = none (absent in read-only contexts: treat as 1) */
  timeLeft?(): number;
  /** emits `followup.asked` (a scout chases a question that one of its own notes raised) */
  followupAsked?(agent: string, info: { question: string; lens: string; fromNoteId: string }): void;
}

export interface NextInput {
  /** the judge's missing list (may contain items nobody can answer; the engine filters those) */
  missing: string[];
  /** kept (not weak, not rejected) notes per lens */
  coverage: Record<string, number>;
  /** the questions of the previous round */
  previous: Question[];
  /** lenses with no kept note at all; each needs a question phrased differently from the one asked before */
  uncovered?: string[];
  /** open threads from the moderator: notes the report did not use or place, one plain line each (may be absent) */
  threads?: string[];
}

export interface GlossaryTerm {
  term: string;
  explanation: string;
}

export interface ReaderResult {
  terms: GlossaryTerm[];
  unclear: string[];
}

export interface OutlineInput {
  /** the judge's missing list from the previous round */
  missing: string[];
  /** lenses without any usable (keep or weak) note */
  uncovered: string[];
  /** assumptions the team worked with because nobody answered a question (named in "What we could not find out") */
  assumptions?: string[];
  /** judge items searched in two rounds without result: listed in "What we could not find out" as not found */
  gaveUp?: string[];
}

export interface RawOutline {
  title: string;
  sections: { heading: string; noteIds: string[] }[];
}

export interface SectionInput {
  heading: string;
  /** only the notes assigned to this section */
  notes: Note[];
  /** for "What we could not find out": the judge's last missing list and the lenses with no usable note */
  missing?: string[];
  uncovered?: string[];
  assumptions?: string[];
  /** for "What we could not find out": items searched in two rounds without a usable result */
  gaveUp?: string[];
  /** notes the moderator added to this section after the first draft; every one must be cited (see moderator.ts) */
  hints?: SectionHint[];
  /** this section is the comparison table (format "table"): the body is one Markdown table */
  table?: boolean;
}

export interface SectionHint {
  noteId: string;
  kind: 'fact' | 'contradiction' | 'consequence';
  /** the moderator's one-line reason */
  reason: string;
}

/** A follow-up question as the model proposes it (the engine validates it, see followups.ts). */
export interface RawFollowup {
  question: string;
  fromNoteId: string;
}

export interface FollowupInput {
  /** the notes this scout saved in this round */
  notes: Note[];
  /** every question asked so far in the run (rounds and follow-ups), for the model's information; the engine checks duplicates itself */
  asked: string[];
}

/** What the moderator (the skeptic) is given: the report's sections and the usable notes it does not cite. */
export interface ModerateInput {
  sections: { heading: string; opening: string }[];
  notes: Note[];
  max: number;
}

export interface RawModeration {
  picks: { noteId: string; section: string; heading?: string; kind?: string; reason: string }[];
  later: { noteId: string; reason: string }[];
}

export interface JudgeResult {
  score: number;
  missing: string[];
  lensesCovered: string[];
}

/** shortening retry of the recommendation: `previous` had items (1-based `items`) with more than `maxSentences` sentences */
export interface RecommendOpts {
  shorten?: { previous: string; items: number[]; maxSentences: number };
}

export interface Provider {
  /** round 1: questions tagged with lenses (the engine validates coverage afterwards) */
  /** the task searched as written, before anything is planned (absent or null: the provider has no first look) */
  firstLook?(ctx: Ctx): Promise<FirstLook | null>;
  /** the first questions; a provider that tells a lookup from research sets ctx.kind */
  plan(ctx: Ctx): Promise<Question[]>;
  /** later rounds: the editor writes the next questions (the engine validates afterwards) */
  next(ctx: Ctx, input: NextInput): Promise<Question[]>;
  /**
   * runs the scout's harvest of `questions`; returns a short findings summary.
   * `opts.followup`: the questions are follow-up questions (they carry `followupOf`): no lead follow-ups, no model summary.
   */
  scout(ctx: Ctx, agent: string, questions: Question[], opts?: { followup?: boolean }): Promise<string>;
  /** follow-up questions that the scout's own notes of this round raise (one call); raw, the engine validates; optional so that stub providers stay valid */
  followups?(ctx: Ctx, agent: string, input: FollowupInput): Promise<RawFollowup[]>;
  /** the moderator: which uncited usable notes would add to the report (one call); null when the reply was unusable; optional like `followups` */
  moderate?(ctx: Ctx, input: ModerateInput): Promise<RawModeration | null>;
  review(ctx: Ctx, notes: Note[]): Promise<Review[]>;
  /** report stage 1: title and sections (heading + note ids) chosen from the usable notes; null when the reply was unusable. The engine validates it. */
  outline(ctx: Ctx, notes: Note[], input: OutlineInput): Promise<RawOutline | null>;
  /** report stage 2: the body of ONE section, written from that section's notes only (no heading). May throw or return unusable text; the engine retries once. */
  section(ctx: Ctx, input: SectionInput): Promise<string>;
  /** report stage 3: the recommendation, written from the finished sections */
  recommend(ctx: Ctx, sections: { heading: string; text: string }[], notes: Note[], opts?: RecommendOpts): Promise<string>;
  /** the plain-language reader: terms a newcomer would not know and hard passages; null when the reply was unusable */
  read(ctx: Ctx, report: string): Promise<ReaderResult | null>;
  /** one editor revision of ONE section that contains unclear passages; returns the full revised section body */
  reviseSection(ctx: Ctx, input: { heading: string; text: string; notes: Note[]; unclear: string[] }): Promise<string>;
  judge(ctx: Ctx, report: string, questions: Question[]): Promise<JudgeResult>;
  /** the editor (intake, round) or the judge (verdict) proposes questions for the requester; the engine validates them */
  askHuman(ctx: Ctx, input: AskInput): Promise<RawAsked[]>;
  /** the editor decides what to do with each queued comment; the engine validates and applies the effects */
  triage(ctx: Ctx, items: TriageItem[]): Promise<RawTriage[]>;
}

export interface AskInput {
  phase: 'intake' | 'round' | 'verdict';
  /** how many new questions may be asked at most */
  room: number;
  /** every question asked so far, with its status (never repeat them) */
  asked: { question: string; status: string; answer?: string }[];
  /** the judge's missing list (round and verdict phases) */
  missing?: string[];
  score?: number;
}

export interface TriageItem {
  id: string;
  /** the note or section the comment points at, in words (title, url, a piece of its text) */
  target: string;
  tag: string | null;
  text: string;
  /** the headings of the report as it stands (for "revise") */
  headings: string[];
}
