// Follow-up questions that build on answers: after a scout has finished its assigned questions of a round, ONE model call looks
// at the notes it saved and proposes up to LRA_FOLLOWUPS questions that those notes raise. This module holds everything that is
// not the model: the setting, the budget rule, the validation, the deterministic duplicate check and the orchestration.
// The research of a follow-up goes through the same scout path as every other question (Provider.scout).

import { RunAbort } from './abort.ts';
import { looksUnanswerable } from './lenses.ts';
import type { Ctx, FollowupInput, Note, Provider, Question, RawFollowup } from './types.ts';

/** follow-up questions per scout and round at most (setting LRA_FOLLOWUPS, 0 = off) */
export const DEFAULT_FOLLOWUPS = 2;
export const MAX_FOLLOWUPS = 2;
/** no follow-ups when less than this share of the run's time budget is left (a follow-up costs a model call plus a harvest) */
export const FOLLOWUP_MIN_TIME_LEFT = 0.25;
/** a question shorter or longer than this (characters) is not a usable question */
export const FOLLOWUP_MIN_CHARS = 15;
export const FOLLOWUP_MAX_CHARS = 300;
/**
 * Two questions are near-duplicates when, after stopwords and the words of the task are removed, at least this share of the
 * shorter one's content words appears in the other one (and at least 2 words are shared). 0.6: "What is the price of the Team
 * plan?" against "How much does the Team plan cost per seat?" shares plan/team/price-ish words and is rejected, while two
 * questions that merely share the topic of the run (those words are removed first) or one generic word are not.
 */
export const DUPLICATE_OVERLAP = 0.6;
/** a question that keeps fewer content words than this carries nothing of its own */
export const MIN_CONTENT_WORDS = 2;

/** LRA_FOLLOWUPS (env, or lra.config in managed mode): 0 to 2, default 2, read on every call. */
export function followupLimit(env: Record<string, string | undefined> = process.env): number {
  const raw = env.LRA_FOLLOWUPS;
  if (raw === undefined || raw.trim() === '') return DEFAULT_FOLLOWUPS;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? Math.min(MAX_FOLLOWUPS, Math.max(0, n)) : DEFAULT_FOLLOWUPS;
}

const STOP = new Set(
  ('a an the of to in on at for by with from and or but is are was were be been being it its this that these those as per than then also which who whom ' +
    'has have had do does did can could will would should may might there their they them we our you your so such into about over under up out ' +
    'what how why when where which whose do does any each other another named specific exactly really').split(/\s+/),
);

/** content words of a question: lower case, stopwords and `drop` removed, a plural s cut off */
export function contentWords(text: string, drop: Set<string> = new Set()): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}%.-]*/gu) ?? []) {
    let w = raw.replace(/[.-]+$/, '');
    if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') && /^\p{L}+$/u.test(w)) w = w.slice(0, -1);
    if (w.length < 2 || STOP.has(w) || drop.has(w)) continue;
    out.add(w);
  }
  return out;
}

/** true when `q` repeats any question of `others` (see DUPLICATE_OVERLAP); questions that keep too few content words count as repeats too */
export function repeatsQuestion(q: string, others: string[], task = ''): boolean {
  const drop = contentWords(task);
  const a = contentWords(q, drop);
  if (a.size < MIN_CONTENT_WORDS) return true;
  for (const o of others) {
    const b = contentWords(o, drop);
    if (b.size < MIN_CONTENT_WORDS) continue;
    let shared = 0;
    for (const w of a) if (b.has(w)) shared++;
    if (shared >= 2 && shared / Math.min(a.size, b.size) >= DUPLICATE_OVERLAP) return true;
  }
  return false;
}

/** the model's reply: an array of {fromNote, question} (or an object with such an array); [] is a valid answer */
export function validateFollowups(v: unknown): RawFollowup[] | null {
  const arr = Array.isArray(v) ? v : v && typeof v === 'object' ? (v as Record<string, unknown>).followups ?? (v as Record<string, unknown>).questions : null;
  if (!Array.isArray(arr)) return null;
  const out: RawFollowup[] = [];
  for (const e of arr) {
    if (!e || typeof e !== 'object') continue;
    const o = e as Record<string, unknown>;
    const question = String(o.question ?? o.text ?? '').replace(/\s+/g, ' ').trim();
    const from = String(o.fromNote ?? o.fromNoteId ?? o.note ?? o.noteId ?? '').trim().toLowerCase();
    if (question && /^n\d{3,}$/.test(from)) out.push({ question, fromNoteId: from });
  }
  return out.length || arr.length === 0 ? out : null;
}

export interface FollowupPick {
  question: string;
  lens: string;
  fromNoteId: string;
}

/**
 * Turns the model's proposals into the follow-ups that are really asked: the triggering note must be one of the scout's notes of
 * this round, the question must have a sensible length, must not look unanswerable by web search, must not repeat any question
 * asked before in the run (`asked`) or another proposal, and at most `max` are kept, in the model's order. The lens is the
 * triggering note's lens (else `fallbackLens`), whatever the model said.
 */
export function selectFollowups(raw: RawFollowup[], o: { notes: Note[]; asked: string[]; task: string; max: number; fallbackLens: string }): FollowupPick[] {
  const mine = new Map(o.notes.map((n) => [n.noteId, n]));
  const out: FollowupPick[] = [];
  const seen = [...o.asked];
  for (const r of raw) {
    if (out.length >= Math.max(0, Math.min(o.max, MAX_FOLLOWUPS))) break;
    const note = mine.get(r.fromNoteId);
    const question = r.question.replace(/\s+/g, ' ').trim();
    if (!note || question.length < FOLLOWUP_MIN_CHARS || question.length > FOLLOWUP_MAX_CHARS) continue;
    if (looksUnanswerable(question)) continue;
    if (repeatsQuestion(question, seen, o.task)) continue;
    seen.push(question);
    out.push({ question, lens: note.lens || o.fallbackLens, fromNoteId: note.noteId });
  }
  return out;
}

/** The budget rule: follow-ups only while at least FOLLOWUP_MIN_TIME_LEFT of the run's time is left. */
export function followupBudgetOk(ctx: Pick<Ctx, 'timeLeft'>): boolean {
  return (ctx.timeLeft?.() ?? 1) >= FOLLOWUP_MIN_TIME_LEFT;
}

/**
 * After a scout's questions: asks the model for follow-ups, announces each one (`followup.asked`) and lets the same scout
 * research them in this round (one level only: the follow-up run proposes nothing new). Returns a sentence for the scout's
 * report to the table, or null when nothing was asked. Never throws except for run aborts.
 * `asked` is the run's list of every question so far; the accepted follow-ups are appended to it (synchronously, so the two
 * lanes cannot both ask the same thing).
 */
export async function chaseFollowups(ctx: Ctx, p: Provider, agent: string, assigned: Question[], asked: string[], limit = followupLimit()): Promise<string | null> {
  if (limit <= 0 || typeof p.followups !== 'function') return null;
  const notes = ctx.notes().filter((n) => n.by === agent && n.round === ctx.round && !n.followupOf);
  if (!notes.length) return null; // nothing saved this round: nothing to build on
  if (!followupBudgetOk(ctx)) return null;
  ctx.checkpoint();
  ctx.status(agent, 'Looking for follow-up questions');
  let raw: RawFollowup[] = [];
  try {
    const input: FollowupInput = { notes, asked: [...asked] };
    raw = await p.followups(ctx, agent, input);
  } catch (e) {
    if (e instanceof RunAbort) throw e;
    console.error('woa: follow-up questions failed:', e instanceof Error ? e.message : e);
    return null;
  }
  const picks = selectFollowups(raw, { notes, asked, task: ctx.task, max: limit, fallbackLens: assigned[0]?.lens ?? '' });
  if (!picks.length) return null;
  for (const pk of picks) {
    asked.push(pk.question);
    ctx.followupAsked?.(agent, pk);
  }
  const qs: Question[] = picks.map((pk) => ({ text: pk.question, lens: pk.lens, followupOf: pk.fromNoteId }));
  const summary = await p.scout(ctx, agent, qs, { followup: true });
  return `Follow-up${picks.length > 1 ? 's' : ''}: ${summary}`;
}
