// The human in the loop: a seventh participant who adds context, answers the team's questions and comments on notes.
// This file is pure state and text helpers (no file or LLM access): the event reducer `HumanState` (the event log is the
// source of truth, the state is always `reduce(events)`), deterministic fact wording, validation of the HTTP bodies and of
// what the editor proposes. The procedures that talk to the store and the provider are in humanflow.ts.

import { splitSentences } from './report.ts';
import { canonicalHeading } from './i18n.ts';

export const HUMAN_ID = 'human';
/** the weakReasons entry of a note the requester tagged "weak-source" */
export const WEAK_FLAGGED = 'flagged by the requester';
export const MAX_OPEN_QUESTIONS = 3;
export const MAX_QUESTIONS_PER_RUN = 6;
export const MAX_CONTEXT_CHARS = 2000;
export const MAX_COMMENT_CHARS = 1000;
export const MAX_ANSWER_CHARS = 1000;
export const MAX_INTAKE_WAIT_SEC = 600;
export const COMMENT_TAGS = ['weak-source', 'important', 'disagree', 'dig-deeper'] as const;
export type CommentTag = (typeof COMMENT_TAGS)[number];
export const TRIAGE_ACTIONS = ['context', 'verify', 'question', 'revise', 'noted', 'declined'] as const;
export type TriageAction = (typeof TRIAGE_ACTIONS)[number];

export type FactOrigin = 'context' | 'answer' | 'comment';
export interface Fact {
  id: string;
  text: string;
  origin: FactOrigin;
  ref?: string;
  round: number;
}

export interface HumanQuestion {
  id: string;
  by: string;
  round: number;
  question: string;
  why: string;
  assumption: string;
  options: string[];
  /** 'lookup': a public fact the team searched for and could not find (it says so); 'you': something only the requester knows */
  kind?: 'you' | 'lookup';
  status: 'open' | 'answered' | 'skipped';
  answer?: string;
}

export type HumanTarget = { type: 'note'; id: string } | { type: 'section'; heading: string } | { type: 'run' };

export interface Effects {
  factId?: string;
  /** additive: the wording of the fact / the research question / the writing instruction the engine stored */
  fact?: string;
  question?: string;
  lens?: string;
  noteId?: string;
  section?: string;
  instruction?: string;
}

export interface Resolution {
  action: TriageAction;
  reply: string;
  effects: Effects;
}

export interface HumanInput {
  id: string;
  target: HumanTarget;
  tag: CommentTag | null;
  text: string;
  round: number;
  status: 'queued' | 'resolved';
  resolution?: Resolution;
}

/** a research question the editor added after a comment; it joins the next round's questions */
export interface ResearchItem {
  text: string;
  lens: string;
  inputId: string;
}

export interface AssumptionView {
  question: string;
  assumption: string;
}

/** what the prompt builders see */
export interface HumanView {
  facts: Fact[];
  /** questions that nobody answered (open or skipped) with the assumption the team works with */
  assumptions: AssumptionView[];
  /** writing instructions for a section heading (case-insensitive) */
  instructionsFor(heading: string): string[];
}

export interface HumanEventLike {
  type: string;
  agent?: string;
  data: Record<string, unknown>;
}

const oneLine = (s: unknown, max: number): string => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const pad3 = (n: number) => String(n).padStart(3, '0');
const idNum = (id: string) => Number(/\d+/.exec(id)?.[0] ?? 0);

// ---------- configuration ----------

/** LRA_HUMAN_NAME, default "You" (trimmed, at most 40 characters, no control characters) */
export function humanName(env: Record<string, string | undefined> = process.env): string {
  const n = String(env.LRA_HUMAN_NAME ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40).trim();
  return n || 'You';
}

/** Seconds the engine waits for the answers to the intake questions: explicit value, else LRA_INTAKE_WAIT, else 120 (0 for overnight). */
export function intakeWaitDefault(depth: string | null | undefined, env: Record<string, string | undefined> = process.env): number {
  const raw = env.LRA_INTAKE_WAIT;
  if (raw !== undefined && raw.trim() !== '') {
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.min(MAX_INTAKE_WAIT_SEC, Math.max(0, n));
  }
  return depth === 'overnight' ? 0 : 120;
}

// ---------- facts ----------

/** Fact text never contains something that looks like a citation of a note or a fact. */
export function cleanFactText(s: unknown, max = 300): string {
  const t = String(s ?? '')
    .replace(/\[([nc]\d{3,})\]/gi, '($1)')
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t;
}

/** The context the requester typed, one fact per line / sentence as given (no LLM, no rewriting). At most 20, 300 characters each. */
export function splitContext(text: string): string[] {
  const out: string[] = [];
  for (const rawLine of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/, '').trim();
    if (!line) continue;
    for (const s of splitSentences(line)) {
      const t = cleanFactText(s);
      if (t.length >= 2 && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
      if (out.length >= 20) return out;
    }
  }
  return out;
}

// ---------- topics (heuristic: what a question is about, and whether the facts or the task already say it) ----------

interface Topic {
  id: string;
  label: string;
  ask: RegExp;
  have: RegExp;
}
const TOPICS: Topic[] = [
  { id: 'budget', label: 'Budget', ask: /\b(budget|spend|afford|price range|cost limit|how much (can|do|would|are) you)\b/i, have: /\b(budget|spend|€|eur\b|euros?|usd|gbp|czk|dollars?|\$\s?\d|per month|\/\s?(mo|month|year)|free tier|afford)/i },
  { id: 'size', label: 'Size', ask: /\b(team size|how many (people|employees|staff|users|customers|orders|products|skus|seats)|company size|size of (your|the) (team|company|business|shop|store)|scale|volume)\b/i, have: /\b(\d[\d,. ]*\s*(people|employees|staff|users|customers|orders|products|skus|seats|members)|solo|freelanc|small team|team of|startup|enterprise|small business|one[- ]person|volume)/i },
  { id: 'region', label: 'Region', ask: /\b(region|countr(y|ies)|markets?\b|where (do|are|is) you|location|currency|vat\b|geograph)/i, have: /\b(europe|usa|u\.s\.|uk\b|united (states|kingdom)|germany|czech|poland|france|region|countr|currency|vat\b|worldwide|global|eu\b|north america|asia)/i },
  { id: 'existing', label: 'Tools already in use', ask: /\b(already use|currently use|existing (tool|stack|platform|system|setup|software)|current (tool|stack|platform|setup|software)|which (tool|platform)s? do you use)\b/i, have: /\b(already use|we use|i use|currently use|existing (tool|stack|platform|system|setup)|current (stack|platform|setup|tool))/i },
  { id: 'timeline', label: 'Timeline', ask: /\b(deadline|timeline|by when|how soon|time ?frame|launch date)\b/i, have: /\b(deadline|timeline|by (january|february|march|april|may|june|july|august|september|october|november|december|q[1-4])|within \d+ (weeks?|months?)|launch (date|in))/i },
];

function topicsOf(question: string): Topic[] {
  return TOPICS.filter((t) => t.ask.test(question));
}

const STOP = new Set('the and for you your are what which how does that this with from have has not can will would should about into our their they them was were there then than when who whom why any all more most some such only also very just like use used using'.split(' '));
export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOP.has(w)),
  );
}
/** two questions that ask the same thing: equal after normalisation, or a large overlap of their significant words */
export function sameQuestion(a: string, b: string): boolean {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.size || !tb.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  const inter = [...ta].filter((w) => tb.has(w)).length;
  const union = new Set([...ta, ...tb]).size;
  if (inter / union >= 0.6) return true;
  const small = ta.size <= tb.size ? ta : tb;
  return small.size >= 3 && inter / small.size >= 0.85;
}

/** True when the facts or the task already state what the question asks for (heuristic by topic). */
export function alreadyAnswered(question: string, haveTexts: string[]): boolean {
  const topics = topicsOf(question);
  if (!topics.length) return false;
  const have = haveTexts.join('\n');
  return topics.every((t) => t.have.test(have));
}

/** "Budget: up to 100 EUR per month (answer to: What is your monthly budget?)": built without the LLM. */
export function answerFactText(question: string, answer: string): string {
  const ans = cleanFactText(answer, 400).replace(/[.\s]+$/, '');
  const q = cleanFactText(question, 200);
  const topic = topicsOf(question)[0];
  const lowerFirst = (s: string) => (s.length > 1 && /[A-Z]/.test(s[0]) && !/[A-Z]/.test(s[1]) ? s[0].toLowerCase() + s.slice(1) : s);
  const upFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return topic ? `${topic.label}: ${lowerFirst(ans)} (answer to: ${q})` : `${upFirst(ans)} (answer to: ${q})`;
}

// ---------- the state, rebuilt from the event log ----------

export class HumanState {
  round = 0;
  facts: Fact[] = [];
  questions: HumanQuestion[] = [];
  inputs: HumanInput[] = [];
  waiting: { until: string; reason: string } | null = null;
  instructions: { section: string; text: string; inputId: string }[] = [];
  /** research questions waiting for the next planning (runtime only) */
  research: ResearchItem[] = [];
  /** number of "revise" resolutions so far (the acceptance gate compares it before and after the last triage) */
  revisions = 0;
  /** set by `{ kind: "continue" }` while the engine waits at intake */
  continueRequested = false;
  private waiters = new Set<() => void>();

  static fromEvents(events: Iterable<HumanEventLike>): HumanState {
    const s = new HumanState();
    for (const ev of events) s.apply(ev);
    return s;
  }

  nextFactId(): string {
    return 'c' + pad3(Math.max(0, ...this.facts.map((f) => idNum(f.id))) + 1);
  }
  nextQuestionId(): string {
    return 'q' + pad3(Math.max(0, ...this.questions.map((q) => idNum(q.id))) + 1);
  }
  nextInputId(): string {
    return 'h' + pad3(Math.max(0, ...this.inputs.map((i) => idNum(i.id))) + 1);
  }

  question(id: unknown): HumanQuestion | undefined {
    return this.questions.find((q) => q.id === id);
  }
  input(id: unknown): HumanInput | undefined {
    return this.inputs.find((i) => i.id === id);
  }
  openQuestions(): HumanQuestion[] {
    return this.questions.filter((q) => q.status === 'open');
  }
  queuedInputs(): HumanInput[] {
    return this.inputs.filter((i) => i.status === 'queued');
  }

  /** a promise that settles at the next change of the state (or when `poke` is called) */
  changed(): Promise<void> {
    return new Promise((resolve) => {
      const fn = () => {
        this.waiters.delete(fn);
        resolve();
      };
      this.waiters.add(fn);
    });
  }
  poke(): void {
    for (const fn of [...this.waiters]) fn();
  }

  /** research questions for the next planning, at most `max`; the rest stays queued */
  takeResearch(max = 3): ResearchItem[] {
    return this.research.splice(0, max);
  }

  view(): HumanView {
    const self = this;
    return {
      facts: this.facts.map((f) => ({ ...f })),
      assumptions: this.questions.filter((q) => q.status !== 'answered').map((q) => ({ question: q.question, assumption: q.assumption })),
      instructionsFor(heading: string): string[] {
        const k = heading.trim().toLowerCase();
        return self.instructions.filter((i) => i.section.trim().toLowerCase() === k).map((i) => i.text);
      },
    };
  }

  /** the read side of the run object */
  api(context: string | null): { context: string | null; facts: Fact[]; questions: HumanQuestion[]; inputs: HumanInput[]; waiting: { until: string; reason: string } | null } {
    return {
      context,
      facts: this.facts.map((f) => ({ ...f })),
      questions: this.questions.map((q) => ({ ...q, options: [...q.options] })),
      inputs: this.inputs.map((i) => ({ ...i })),
      waiting: this.waiting ? { ...this.waiting } : null,
    };
  }

  private addFact(f: Fact): void {
    if (!this.facts.some((x) => x.id === f.id)) this.facts.push(f);
  }

  apply(ev: HumanEventLike): void {
    const d = ev.data ?? {};
    switch (ev.type) {
      case 'round.started':
        this.round = Number(d.round) || this.round;
        // a research question that this round asks is no longer waiting (so a replay of the events leaves exactly the unasked ones)
        if (Array.isArray(d.questions) && this.research.length) {
          const asked = new Set(d.questions.map(String));
          this.research = this.research.filter((r) => !asked.has(r.text));
        }
        return;
      case 'human.context':
        for (const f of Array.isArray(d.facts) ? d.facts : []) {
          const o = f as Record<string, unknown>;
          if (typeof o?.id === 'string' && typeof o.text === 'string') this.addFact({ id: o.id, text: o.text, origin: 'context', round: 0 });
        }
        break;
      case 'human.carried': {
        this.facts = (Array.isArray(d.facts) ? (d.facts as Fact[]) : []).map((f) => ({ ...f }));
        this.questions = (Array.isArray(d.questions) ? (d.questions as HumanQuestion[]) : []).map((q) => ({ ...q, options: [...(q.options ?? [])] }));
        this.inputs = (Array.isArray(d.inputs) ? (d.inputs as HumanInput[]) : []).map((i) => ({ ...i, status: 'queued' as const }));
        this.instructions = (Array.isArray(d.instructions) ? (d.instructions as typeof this.instructions) : []).map((i) => ({ ...i }));
        // research questions the old run accepted from comments but never got to ask
        this.research = (Array.isArray(d.research) ? (d.research as ResearchItem[]) : []).filter((r) => r && typeof r.text === 'string' && r.text).map((r) => ({ ...r }));
        break;
      }
      case 'human.asked':
        if (typeof d.id === 'string' && !this.question(d.id)) {
          this.questions.push({
            id: d.id,
            by: String(d.by ?? ev.agent ?? 'editor'),
            round: Number(d.round) || 0,
            question: String(d.question ?? ''),
            why: String(d.why ?? ''),
            assumption: String(d.assumption ?? ''),
            options: Array.isArray(d.options) ? d.options.map(String) : [],
            ...(d.kind === 'lookup' ? { kind: 'lookup' as const } : {}),
            status: 'open',
          });
        }
        break;
      case 'human.answered': {
        const q = this.question(d.questionId);
        if (q && q.status !== 'answered') {
          q.status = 'answered';
          q.answer = String(d.answer ?? '');
          this.addFact({
            id: typeof d.factId === 'string' ? d.factId : this.nextFactId(),
            text: typeof d.fact === 'string' ? d.fact : answerFactText(q.question, q.answer),
            origin: 'answer',
            ref: q.id,
            round: Number(d.round) || this.round,
          });
        }
        break;
      }
      case 'human.skipped': {
        const q = this.question(d.questionId);
        if (q && q.status === 'open') q.status = 'skipped';
        break;
      }
      case 'human.waiting':
        this.waiting = { until: String(d.until ?? ''), reason: String(d.reason ?? 'intake') };
        break;
      case 'human.resumed':
        this.waiting = null;
        break;
      case 'human.commented':
        if (typeof d.id === 'string' && !this.input(d.id)) {
          this.inputs.push({
            id: d.id,
            target: (d.target as HumanTarget) ?? { type: 'run' },
            tag: (COMMENT_TAGS as readonly string[]).includes(String(d.tag)) ? (d.tag as CommentTag) : null,
            text: String(d.text ?? ''),
            round: Number(d.round) || 0,
            status: 'queued',
          });
        }
        break;
      case 'human.resolved': {
        const inp = this.input(d.inputId);
        if (!inp || inp.status === 'resolved') break;
        const action = (TRIAGE_ACTIONS as readonly string[]).includes(String(d.action)) ? (d.action as TriageAction) : 'noted';
        const effects = (d.effects && typeof d.effects === 'object' ? { ...(d.effects as Effects) } : {}) as Effects;
        inp.status = 'resolved';
        inp.resolution = { action, reply: String(d.reply ?? ''), effects };
        if (action === 'context' && effects.factId && effects.fact) this.addFact({ id: effects.factId, text: effects.fact, origin: 'comment', ref: inp.id, round: this.round });
        if (action === 'revise' && effects.section && effects.instruction) {
          this.instructions.push({ section: effects.section, text: effects.instruction, inputId: inp.id });
          this.revisions++;
        }
        if ((action === 'verify' || action === 'question') && effects.question) this.research.push({ text: effects.question, lens: effects.lens ?? 'research', inputId: inp.id });
        break;
      }
      default:
        return;
    }
    this.poke();
  }
}

// ---------- validation ----------

export type CommentBody = { kind: 'comment'; target: HumanTarget; tag: CommentTag | null; text: string };
export type HumanBody = { kind: 'answer'; questionId: string; answer: string } | { kind: 'skip'; questionId: string } | { kind: 'continue' } | CommentBody;

/** Validates the body of POST /api/runs/:id/human. Returns the parsed body or an error message (HTTP 400). */
export function parseHumanBody(raw: unknown): HumanBody | string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'request body must be a JSON object';
  const b = raw as Record<string, unknown>;
  if (b.kind === 'continue') return { kind: 'continue' };
  if (b.kind === 'skip' || b.kind === 'answer') {
    if (typeof b.questionId !== 'string' || !/^q\d{3,}$/.test(b.questionId)) return 'questionId must be a question id such as "q001"';
    if (b.kind === 'skip') return { kind: 'skip', questionId: b.questionId };
    if (typeof b.answer !== 'string' || !b.answer.trim()) return 'answer must be a non-empty string';
    if (b.answer.length > MAX_ANSWER_CHARS) return `answer must be at most ${MAX_ANSWER_CHARS} characters`;
    return { kind: 'answer', questionId: b.questionId, answer: b.answer.replace(/\s+/g, ' ').trim() };
  }
  if (b.kind === 'comment') {
    const t = b.target as Record<string, unknown> | undefined;
    if (!t || typeof t !== 'object' || Array.isArray(t)) return 'target must be an object';
    let target: HumanTarget;
    if (t.type === 'note') {
      if (typeof t.id !== 'string' || !/^n\d{3,}$/.test(t.id)) return 'target.id must be a note id such as "n012"';
      target = { type: 'note', id: t.id };
    } else if (t.type === 'section') {
      const heading = typeof t.heading === 'string' ? canonicalHeading(t.heading.replace(/\s+/g, ' ').trim()) : ''; // the reader shows translated headings
      if (!heading || heading.length > 200) return 'target.heading must be a non-empty string of at most 200 characters';
      target = { type: 'section', heading };
    } else if (t.type === 'run') {
      target = { type: 'run' };
    } else return 'target.type must be "note", "section" or "run"';
    let tag: CommentTag | null = null;
    if (b.tag !== undefined && b.tag !== null) {
      if (typeof b.tag !== 'string' || !(COMMENT_TAGS as readonly string[]).includes(b.tag)) return `tag must be one of ${COMMENT_TAGS.join(', ')}`;
      tag = b.tag as CommentTag;
    }
    let text = '';
    if (b.text !== undefined && b.text !== null) {
      if (typeof b.text !== 'string') return 'text must be a string';
      if (b.text.length > MAX_COMMENT_CHARS) return `text must be at most ${MAX_COMMENT_CHARS} characters`;
      text = b.text.replace(/\s+/g, ' ').trim();
    }
    if (!tag && !text) return 'a comment needs a tag or a text';
    if ((tag === 'weak-source' || tag === 'important') && target.type !== 'note') return `tag "${tag}" only applies to a note`;
    return { kind: 'comment', target, tag, text };
  }
  return 'kind must be "answer", "skip", "continue" or "comment"';
}

export interface RawAsked {
  question?: unknown;
  why?: unknown;
  assumption?: unknown;
  options?: unknown;
  kind?: unknown;
}

/**
 * The engine's check of the questions the editor (or the judge) proposed: no more than the room left (3 open at a time, 6 per
 * run), no repeat of a question asked, answered or skipped before, none whose answer is already in the facts or the task,
 * each with an assumption. Returns the clean questions in order.
 */
/** A question about the world (a price, a feature, a public number) and not about the requester: the scouts can search for it. */
export function looksPublic(question: string): boolean {
  if (/\b(you|your|yours|you're)\b/i.test(question)) return false;
  return /\b(price|prices|pricing|cost|costs|fee|fees|subscription|how much (does|do|is|are)|market share|how many (users|customers|companies))\b/i.test(question);
}

export interface CleanAsked {
  question: string;
  why: string;
  assumption: string;
  options: string[];
  kind: 'you' | 'lookup';
}

export const LOOKUP_WHY = 'We searched for this and found no reliable answer.';

export function validateAsked(raw: RawAsked[], state: HumanState, task: string, max = MAX_OPEN_QUESTIONS, phase: 'intake' | 'round' | 'verdict' = 'round'): CleanAsked[] {
  const room = Math.min(max, MAX_OPEN_QUESTIONS - state.openQuestions().length, MAX_QUESTIONS_PER_RUN - state.questions.length);
  const out: CleanAsked[] = [];
  if (room <= 0) return out;
  const have = [task, ...state.facts.map((f) => f.text)];
  for (const r of raw) {
    if (out.length >= room) break;
    const question = oneLine(r.question, 200);
    const assumption = oneLine(r.assumption, 220);
    const why = oneLine(r.why, 240);
    if (question.length < 8 || !assumption) continue;
    if (state.questions.some((q) => sameQuestion(q.question, question)) || out.some((q) => sameQuestion(q.question, question))) continue;
    if (alreadyAnswered(question, have)) continue;
    const kind: 'you' | 'lookup' = /lookup|public|search/i.test(String(r.kind ?? '')) || looksPublic(question) ? 'lookup' : 'you';
    // a public fact is the scouts' job: before the research has started nobody has searched for it yet, so it is never asked
    if (kind === 'lookup' && phase === 'intake') continue;
    const options = (Array.isArray(r.options) ? r.options : []).map((o) => oneLine(o, 60)).filter(Boolean).filter((o, i, a) => a.indexOf(o) === i).slice(0, 4);
    out.push({ question, why: why || (kind === 'lookup' ? LOOKUP_WHY : 'The answer changes which tools and steps we recommend.'), assumption, options, kind });
  }
  return out;
}

export interface RawTriage {
  inputId?: unknown;
  action?: unknown;
  reply?: unknown;
  fact?: unknown;
  question?: unknown;
  lens?: unknown;
  instruction?: unknown;
  section?: unknown;
}

/** Collects the editor's triage reply into one entry per input id; anything else is ignored. */
export function indexTriage(raw: RawTriage[], ids: string[]): Map<string, RawTriage> {
  const out = new Map<string, RawTriage>();
  for (const r of raw) {
    const id = String(r?.inputId ?? '').trim().toLowerCase();
    if (ids.includes(id) && !out.has(id)) out.set(id, r);
  }
  return out;
}

export const NEUTRAL_REPLY = 'Thanks, I noted this.';
export const DEFAULT_REPLY: Record<TriageAction, string> = {
  context: 'Thanks, I added this to what we know about you; the team will use it from now on.',
  verify: 'Thanks, the team will check this claim against sources before anyone relies on it.',
  question: 'Thanks, I added this to the research questions.',
  revise: 'Thanks, the writer will treat this differently from now on.',
  noted: NEUTRAL_REPLY,
  declined: NEUTRAL_REPLY,
};

export function cleanReply(x: unknown): string {
  const t = oneLine(String(x ?? '').replace(/^["'\s]+|["'\s]+$/g, ''), 400);
  if (!t) return '';
  const sents = splitSentences(t).map((s) => s.trim()).filter(Boolean);
  const joined = sents.slice(0, 2).join(' ');
  return joined.length > 300 ? joined.slice(0, 299).trimEnd() + '…' : joined;
}
