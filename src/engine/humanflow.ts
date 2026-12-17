// The human in the loop, engine side: emitting the requester's context, asking questions, waiting at intake, applying the
// requester's inputs, and the editor's triage of comments. The model only chooses (an action, a reply, the wording of a
// question or an instruction); this file validates every choice and applies every effect itself.

import { RunAbort } from './abort.ts';
import { MAX_QUESTIONS, normLens, sortByLens } from './lenses.ts';
import {
  DEFAULT_REPLY,
  MAX_OPEN_QUESTIONS,
  MAX_QUESTIONS_PER_RUN,
  NEUTRAL_REPLY,
  TRIAGE_ACTIONS,
  answerFactText,
  cleanFactText,
  cleanReply,
  indexTriage,
  splitContext,
  validateAsked,
} from './human.ts';
import type { Effects, HumanBody, HumanInput, RawTriage, ResearchItem, Resolution, TriageAction } from './human.ts';
import { flagNote, humanOf, pinNote, readEvents, readNote, readReportCanonical, reopenRun } from './store.ts';
import type { RunHandle } from './store.ts';
import type { Ctx, Provider, Question, TriageItem, WoaEvent } from './types.ts';

export class HumanError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const pad3 = (n: number) => String(n).padStart(3, '0');
const oneLine = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------- context ----------

/** `human.context`: the requester's own words turned into facts, one per line / sentence, without the LLM. */
export function emitContext(h: RunHandle): void {
  const text = h.run.context;
  if (!text) return;
  const facts = splitContext(text).map((t, i) => ({ id: 'c' + pad3(i + 1), text: t }));
  if (facts.length) h.emit('human.context', undefined, { facts });
}

/** `human.carried`: what a continued run takes over from the old one (facts, questions, unresolved inputs, writing instructions, research questions not asked yet). */
export function emitCarried(h: RunHandle, fromId: string): void {
  const old = humanOf(fromId);
  h.emit('human.carried', undefined, {
    from: fromId,
    facts: old.facts,
    questions: old.questions,
    inputs: old.inputs.filter((i) => i.status === 'queued').map(({ resolution: _r, ...rest }) => rest),
    instructions: old.instructions,
    research: old.research,
  });
}

// ---------- questions to the human ----------

/** Asks the editor (or, after the verdict, the judge) for questions; the engine validates and emits `human.asked`. Returns the new ids. */
export async function askHumanQuestions(h: RunHandle, ctx: Ctx, p: Provider, phase: 'intake' | 'round' | 'verdict', o: { missing?: string[]; score?: number } = {}): Promise<string[]> {
  const hs = h.human;
  const room = Math.min(MAX_OPEN_QUESTIONS - hs.openQuestions().length, MAX_QUESTIONS_PER_RUN - hs.questions.length);
  if (room <= 0) return [];
  const agent = phase === 'verdict' ? 'judge' : 'editor';
  ctx.checkpoint();
  let raw: Awaited<ReturnType<Provider['askHuman']>> = [];
  try {
    raw = await p.askHuman(ctx, { phase, room, asked: hs.questions.map((q) => ({ question: q.question, status: q.status, ...(q.answer ? { answer: q.answer } : {}) })), ...(o.missing ? { missing: o.missing } : {}), ...(o.score !== undefined ? { score: o.score } : {}) });
  } catch (e) {
    if (e instanceof RunAbort) throw e;
    console.error('woa: asking the requester failed:', e instanceof Error ? e.message : e);
    return [];
  }
  const clean = validateAsked(Array.isArray(raw) ? raw : [], hs, ctx.task, room, phase);
  const ids: string[] = [];
  for (const q of clean) {
    const id = hs.nextQuestionId();
    h.emit('human.asked', agent, { id, by: agent, round: ctx.round, question: q.question, why: q.why, assumption: q.assumption, options: q.options, ...(q.kind === 'lookup' ? { kind: 'lookup' } : {}) });
    ids.push(id);
  }
  if (clean.length) {
    ctx.say(agent, `${clean.length === 1 ? 'A question' : 'Questions'} for you (answer whenever you like; until then we work with an assumption):\n` + clean.map((q) => `- ${q.question} (${q.kind === 'lookup' ? 'we searched for this and could not find it; ' : ''}if nobody answers, we assume: ${q.assumption})`).join('\n'), 'all');
  }
  return ids;
}

type Sleeper = (ms: number, signal: AbortSignal) => Promise<void>;
const realSleep: Sleeper = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, Math.max(0, ms));
    t.unref?.();
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
let sleeper: Sleeper = realSleep;
/** Tests replace the timer of the intake wait so that nothing sleeps for real; call with no argument to restore it. */
export function setIntakeSleeper(fn?: Sleeper): void {
  sleeper = fn ?? realSleep;
}

/**
 * Waits for the answers to `ids`. Ends early when every one is answered or skipped, or when the requester says "continue";
 * otherwise after `ms`. A stop request or the time limit ends it at once (the caller's next checkpoint throws).
 */
export async function waitForAnswers(h: RunHandle, ids: string[], ms: number): Promise<'answered' | 'timeout' | 'skipped'> {
  const hs = h.human;
  hs.continueRequested = false;
  const timeout = new AbortController();
  const stop = AbortSignal.any([timeout.signal, h.abort.signal]);
  let timedOut = false;
  const slept = sleeper(ms, stop).then(() => {
    if (!stop.aborted) timedOut = true;
  });
  const aborted = new Promise<void>((r) => stop.addEventListener('abort', () => r(), { once: true }));
  try {
    for (;;) {
      const mine = hs.questions.filter((q) => ids.includes(q.id));
      if (mine.every((q) => q.status !== 'open')) return mine.some((q) => q.status === 'answered') ? 'answered' : 'skipped';
      if (hs.continueRequested) return 'skipped';
      if (timedOut) return 'timeout';
      if (h.stopRequested || h.pauseRequested || h.abort.signal.aborted) return 'timeout';
      await Promise.race([hs.changed(), slept, aborted]);
    }
  } finally {
    timeout.abort();
  }
}

/** Right after the task is read: the editor may ask; the engine waits up to `intakeWaitSec` for the answers. */
export async function humanIntake(h: RunHandle, ctx: Ctx, p: Provider, onAsked?: () => void): Promise<void> {
  const ids = await askHumanQuestions(h, ctx, p, 'intake');
  onAsked?.(); // from here on a paused run does not ask its first questions again
  const wait = h.run.intakeWaitSec ?? 0;
  if (!ids.length || wait <= 0) return;
  const until = new Date(Date.now() + wait * 1000).toISOString();
  h.emit('human.waiting', undefined, { until, reason: 'intake' });
  ctx.say('editor', `I will wait up to ${wait >= 60 ? Math.round(wait / 60) + ' min' : wait + ' s'} for your answers before I plan the research. Answer, skip, or press continue.`);
  ctx.status('editor', 'Waiting for your answers');
  const reason = await waitForAnswers(h, ids, wait * 1000);
  h.emit('human.resumed', undefined, { reason });
  ctx.checkpoint();
}

// ---------- the requester's inputs (HTTP) ----------

/**
 * Applies one POST /api/runs/:id/human body to a run: appends the event and its deterministic effects. `h` is the live handle
 * or a reopened finished run (`running: false`: only comments are accepted, they stay queued). Returns the created event,
 * or a small object for "continue".
 */
export function applyHumanBody(h: RunHandle, body: HumanBody, running: boolean): WoaEvent | { kind: 'continue'; ok: true; waiting: boolean } {
  const hs = h.human;
  if (!running && body.kind !== 'comment') throw new HumanError(409, 'the run is finished; only comments are accepted');
  if (body.kind === 'continue') {
    hs.continueRequested = true;
    hs.poke();
    return { kind: 'continue', ok: true, waiting: !!hs.waiting };
  }
  if (body.kind === 'answer' || body.kind === 'skip') {
    const q = hs.question(body.questionId);
    if (!q) throw new HumanError(404, 'question not found');
    if (q.status === 'answered') throw new HumanError(409, 'the question is already answered');
    if (body.kind === 'skip') {
      if (q.status === 'skipped') throw new HumanError(409, 'the question is already skipped');
      return h.emit('human.skipped', undefined, { questionId: q.id, by: 'human' });
    }
    return h.emit('human.answered', undefined, { questionId: q.id, answer: body.answer, factId: hs.nextFactId(), fact: answerFactText(q.question, body.answer), round: hs.round, by: 'human' });
  }
  // comment
  if (body.target.type === 'note' && !readNote(h.run.id, body.target.id)) throw new HumanError(404, 'note not found');
  const id = hs.nextInputId();
  let effect: string | null = null;
  let review: { noteId: string; verdict: string; reason: string; weakReasons: string[] } | null = null;
  if (body.target.type === 'note' && body.tag === 'weak-source') {
    const r = flagNote(h.run.id, body.target.id);
    effect = 'flagged';
    if (r?.changed && r.verdict) review = { noteId: body.target.id, verdict: r.verdict, reason: r.reason ?? 'flagged by the requester', weakReasons: r.weakReasons };
  } else if (body.target.type === 'note' && body.tag === 'important') {
    if (pinNote(h.run.id, body.target.id)) effect = 'pinned';
  }
  const ev = h.emit('human.commented', undefined, { id, target: body.target, tag: body.tag, text: body.text, round: hs.round, by: 'human', ...(effect ? { effect } : {}) });
  if (review) h.emit('note.reviewed', 'skeptic', { noteId: review.noteId, verdict: review.verdict, reason: review.reason, weakReasons: review.weakReasons });
  return ev;
}

/** Applies a comment to a finished run: it is stored as queued for a continuation. */
export function commentOnFinished(runId: string, body: HumanBody): WoaEvent {
  const h = reopenRun(runId);
  if (!h) throw new HumanError(404, 'run not found');
  if (h.run.status === 'running') throw new HumanError(409, 'the run is active');
  return applyHumanBody(h, body, false) as WoaEvent;
}

// ---------- research questions that came from the requester ----------

/** Adds the requester's research questions (at most 3 per round, the rest stays queued) without losing them to the cap of 8. */
export function injectResearch(questions: Question[], extras: ResearchItem[]): Question[] {
  if (!extras.length) return questions;
  const added = extras.map((e) => ({ text: e.text, lens: normLens(e.lens) ?? 'research' }));
  const mine = new Set(added.map((q) => q.text));
  const out = [...questions.filter((q) => !mine.has(q.text)), ...added];
  const own = (q: Question) => mine.has(q.text);
  // a focus that goes deeper may plan more than 8 (two questions for each deeper lens): the requester's questions then come
  // on top, because trimming back would take exactly those second questions away
  const cap = questions.length > MAX_QUESTIONS ? out.length : MAX_QUESTIONS;
  while (out.length > cap) {
    const count = (l: string) => out.filter((q) => q.lens === l).length;
    let idx = -1;
    for (let i = out.length - 1; i >= 0; i--) if (!own(out[i]) && count(out[i].lens) > 1) { idx = i; break; }
    if (idx < 0) for (let i = out.length - 1; i >= 0; i--) if (!own(out[i])) { idx = i; break; }
    if (idx < 0) break;
    out.splice(idx, 1);
  }
  return sortByLens(out);
}

// ---------- triage ----------

function headingsOf(report: string): string[] {
  const out: string[] = [];
  for (const m of report.matchAll(/^##\s+(\S.*?)\s*#*\s*$/gm)) if (!/^(sources|terms explained)$/i.test(m[1])) out.push(m[1]);
  return out;
}

function sectionText(report: string, heading: string, max = 500): string {
  const lines = report.split('\n');
  const k = heading.trim().toLowerCase();
  const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim().toLowerCase() === k);
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s+\S/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join(' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function describeTarget(h: RunHandle, inp: HumanInput, report: string): string {
  const t = inp.target;
  if (t.type === 'note') {
    const n = readNote(h.run.id, t.id);
    return n ? `note ${n.noteId} "${n.title}" (${n.url}): ${n.body.replace(/\s+/g, ' ').slice(0, 300)}` : `note ${t.id} (not found)`;
  }
  if (t.type === 'section') {
    const body = sectionText(report, t.heading);
    return `section "${t.heading}"${body ? `: ${body}` : ''}`;
  }
  return 'the report as a whole';
}

/** the heading a "revise" applies to: the section the comment points at, or the one holding the note, else one the editor named, else the recommendation */
function sectionFor(h: RunHandle, inp: HumanInput, named: unknown, headings: string[]): string {
  const find = (x: string) => headings.find((s) => s.toLowerCase() === x.trim().toLowerCase());
  if (inp.target.type === 'section') return find(inp.target.heading) ?? inp.target.heading;
  if (inp.target.type === 'note') {
    const id = inp.target.id;
    const report = readReportCanonical(h.run.id);
    for (const hd of headings) {
      const lines = report.split('\n');
      const start = lines.findIndex((l) => /^##\s+/.test(l) && l.replace(/^##\s+/, '').trim() === hd);
      if (start < 0) continue;
      let end = lines.findIndex((l, i) => i > start && /^#{1,2}\s+\S/.test(l));
      if (end < 0) end = lines.length;
      if (lines.slice(start, end).join('\n').toLowerCase().includes(`[${id}]`)) return hd;
    }
  }
  const n = typeof named === 'string' ? find(named) : undefined;
  return n ?? find('Recommendation') ?? 'Recommendation';
}

const EXTRA_AT_END = ' No round is left in this run, so this will only be taken up if you continue the run.';

/**
 * Resolves every queued input of the run, at most 10 per editor call (more rounds of the loop for more inputs). Every input
 * gets exactly one `human.resolved`. A malformed reply never throws: the input becomes "noted" with a neutral reply.
 * `roundsLeft` is the number of rounds after this one (for the reply text at the last checkpoint).
 */
export async function triageInputs(h: RunHandle, ctx: Ctx, p: Provider, o: { at: 'planning' | 'report' | 'verdict'; roundsLeft: number }): Promise<number> {
  const hs = h.human;
  let resolved = 0;
  for (let pass = 0; pass < 5; pass++) {
    const batch = hs.queuedInputs().slice(0, 10);
    if (!batch.length) break;
    ctx.checkpoint();
    ctx.move('editor', 'board');
    ctx.status('editor', `Reading ${batch.length === 1 ? 'your comment' : batch.length + ' comments from you'}`);
    const report = readReportCanonical(h.run.id);
    const headings = headingsOf(report);
    const items: TriageItem[] = batch.map((i) => ({ id: i.id, target: describeTarget(h, i, report), tag: i.tag, text: i.text, headings }));
    let raw: Awaited<ReturnType<Provider['triage']>> = [];
    try {
      raw = await p.triage(ctx, items);
    } catch (e) {
      if (e instanceof RunAbort) throw e;
      console.error('woa: triage failed:', e instanceof Error ? e.message : e);
    }
    const idx = indexTriage(Array.isArray(raw) ? raw : [], batch.map((i) => i.id));
    for (const inp of batch) {
      if (hs.input(inp.id)?.status !== 'queued') continue;
      const res = decide(h, inp, idx.get(inp.id) ?? {}, headings, o);
      h.emit('human.resolved', 'editor', { inputId: inp.id, action: res.action, by: 'editor', reply: res.reply, effects: res.effects });
      resolved++;
    }
    const lines = batch.map((i) => `${i.id}: ${hs.input(i.id)?.resolution?.reply ?? ''}`);
    ctx.say('editor', lines.join('\n'));
  }
  return resolved;
}

/** One input, one decision: validates what the model chose and builds the resolution (the engine applies the effects when the event is applied). */
function decide(h: RunHandle, inp: HumanInput, r: RawTriage, headings: string[], o: { at: string; roundsLeft: number }): Resolution {
  const hs = h.human;
  const effects: Effects = {};
  if (inp.target.type === 'note') effects.noteId = inp.target.id;
  const noted = (reply?: string): Resolution => ({ action: 'noted', reply: reply || NEUTRAL_REPLY, effects });
  let action = String(r.action ?? '').trim().toLowerCase() as TriageAction;
  if (!(TRIAGE_ACTIONS as readonly string[]).includes(action)) return noted();
  const reply = cleanReply(r.reply);
  const note = inp.target.type === 'note' ? readNote(h.run.id, inp.target.id) : null;
  const subject = inp.text || (note ? `the claim in note ${note.noteId} (${note.title})` : '');

  if (action === 'context') {
    const fact = cleanFactText(r.fact || inp.text);
    if (!fact || !inp.text) return noted();
    if (hs.facts.some((f) => f.text.toLowerCase() === fact.toLowerCase())) return noted('Thanks, we already have that on record.');
    effects.factId = hs.nextFactId();
    effects.fact = fact;
    return { action, reply: reply || DEFAULT_REPLY.context, effects };
  }
  if (action === 'verify' || action === 'question') {
    if (!subject && !r.question) return noted();
    let q = oneLine(r.question, 300);
    if (q.length < 15) {
      q =
        action === 'verify'
          ? `Is it true that ${oneLine(subject, 200).replace(/[.?!]+$/, '')}? Find a primary source that confirms or contradicts it.`
          : oneLine(inp.text || `What more can be found on ${note?.title ?? 'this'}? Look for named sources with concrete figures.`, 300);
    }
    effects.question = q;
    effects.lens = normLens(r.lens) ?? (action === 'question' && note?.lens ? note.lens : 'research');
    let rep = reply || DEFAULT_REPLY[action];
    if (o.at === 'verdict' && o.roundsLeft <= 0) rep += EXTRA_AT_END;
    return { action, reply: rep, effects };
  }
  if (action === 'revise') {
    const instruction = cleanFactText(r.instruction || inp.text, 300);
    if (!instruction) return noted();
    effects.section = sectionFor(h, inp, r.section, headings);
    effects.instruction = instruction;
    let rep = reply || DEFAULT_REPLY.revise;
    if (o.at === 'verdict' && o.roundsLeft <= 0) rep += EXTRA_AT_END;
    return { action, reply: rep, effects };
  }
  if (action === 'declined') {
    if (!reply) return noted();
    return { action, reply, effects };
  }
  action = 'noted';
  return { action, reply: reply || NEUTRAL_REPLY, effects };
}

/** The `missing` list of the last judge verdict in the log of a run (used by a continuation as its starting point). */
export function lastJudgeMissing(runId: string): string[] {
  const evs = readEvents(runId).filter((e) => e.type === 'judge.verdict');
  const last = evs.at(-1);
  return last && Array.isArray(last.data.missing) ? last.data.missing.map(String) : [];
}
