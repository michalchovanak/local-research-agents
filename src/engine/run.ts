// The round loop. The engine drives the structure; providers (LLM or mock) fill in content.

import { AGENTS } from './types.ts';
import { namedAgents } from './config.ts';
import type { Ctx, DepthPreset, FinishReason, Note, NoteInput, Provider, Question, ReaderResult, ToolOutcome } from './types.ts';
import { RunAbort, RunPause } from './abort.ts';
import { loadDocs } from './docs.ts';
import type { DocSet } from './docs.ts';
import { searchOutage } from './outage.ts';
import { DONE_SCORE, activeLenses, applyAcceptanceGate, coverageOf, ensureLensCoverage, finalizeNext, isUsable, rephraseForUncovered, shapeByFocus, uncoveredLenses } from './lenses.ts';
import type { Focus } from './lenses.ts';
import type { ReportFormat } from './format.ts';
import { GapTracker, giveUpLine } from './gaps.ts';
import { appendGlossary, appendSources, cleanTerms, stripGlossaryCitations, stripSources } from './report.ts';
import { guessLang, localizeQuestion } from './i18n.ts';
import type { Lang } from './i18n.ts';
import { NOT_FOUND_HEADING, assemble, buildDraft, dedupDoc, isGateReason, notFoundText, reviseSections } from './compose.ts';
import type { ComposeEnv, DedupResult } from './compose.ts';
import { chaseFollowups } from './followups.ts';
import { finishModeration, moderate } from './moderator.ts';
import { createLlmProvider } from './agents.ts';
import { createMockProvider } from './mock.ts';
import { mapPool, parallelism } from './parallel.ts';
import { deriveVerdict } from './verdict.ts';
import { probeModels, llmUrl } from './llm.ts';
import { localServer, localServerManaged, notRunningMessage } from './local-server.ts';
import { PROVIDERS, isCloud, resolveKey } from './providers.ts';
import { addNote, createRun, getRun, listNotes, readNote, readRunState, readSectionCache, reviveRun, seedFromRun, setVerdict, writeReport, writeRunState, writeSectionCache } from './store.ts';
import type { RunHandle, RunStage, RunState } from './store.ts';
import { LOOKUP_MAX_QUESTIONS, firstLookSummary } from './firstlook.ts';
import type { FirstLook, TaskKind } from './firstlook.ts';
import { HUMAN_ID, humanName, intakeWaitDefault } from './human.ts';
import type { HumanView } from './human.ts';
import { askHumanQuestions, emitCarried, emitContext, humanIntake, injectResearch, lastJudgeMissing, triageInputs } from './humanflow.ts';

function clip(s: string, n: number): string {
  const t = String(s).trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

class RunCtx implements Ctx {
  handle: RunHandle;
  task: string;
  round = 0;
  positions = new Map<string, string>();
  roundNotes: string[] = [];
  /** web searches of the current round: how many ran and how many the search engines blocked (see searchOutage) */
  searches = { total: 0, blocked: 0 };
  docs: DocSet | null = null;
  firstLook: FirstLook | null = null;
  kind?: TaskKind;
  lang?: Lang;
  /** set by the round loop: a scout reports each question it has finished, for the checkpoint */
  onQuestionDone?: (agent: string, q: Question) => void;
  /** aborted when one lane of concurrent work fails, so its siblings stop at their next call (and in-flight requests end) */
  private lanes = new AbortController();
  readonly signal: AbortSignal;
  /** judge items that keep coming back without a new kept note (see gaps.ts) */
  readonly gaps = new GapTracker();

  get focus(): Focus | null {
    return this.handle.run.focus ?? null;
  }

  get format(): ReportFormat | undefined {
    return this.handle.run.format;
  }

  get gaveUp(): string[] {
    return this.gaps.gaveUp();
  }

  constructor(handle: RunHandle) {
    this.handle = handle;
    this.signal = AbortSignal.any([handle.abort.signal, this.lanes.signal]);
    this.task = handle.run.task;
    for (const a of AGENTS) this.positions.set(a.id, `desk:${a.id}`);
  }

  cancelLanes(e: unknown): void {
    if (e instanceof RunPause) return; // a pause lets the other lanes finish the call they are in; they stop at their own next checkpoint
    if (!this.lanes.signal.aborted) this.lanes.abort(e instanceof RunAbort ? e : new RunAbort('error', 'Another lane of the run failed'));
  }

  checkpoint(): void {
    const h = this.handle;
    if (this.lanes.signal.aborted && this.lanes.signal.reason instanceof RunAbort) throw this.lanes.signal.reason;
    if (h.stopRequested) throw new RunAbort('stopped', 'Stopped by request');
    if (h.pauseRequested) throw new RunPause();
    if (Date.now() - h.startMs > h.run.maxMinutes * 60_000) {
      throw new RunAbort('max_time', `Time limit of ${h.run.maxMinutes} minutes reached`);
    }
  }

  /** the share of the run's time budget that is still left (1 = all, 0 = none) */
  timeLeft(): number {
    const h = this.handle;
    const total = h.run.maxMinutes * 60_000;
    return total > 0 ? Math.max(0, Math.min(1, 1 - (Date.now() - h.startMs) / total)) : 0;
  }

  followupAsked(agent: string, info: { question: string; lens: string; fromNoteId: string }): void {
    this.handle.emit('followup.asked', agent, { round: this.round, question: clip(info.question, 300), lens: info.lens, fromNoteId: info.fromNoteId });
  }

  move(agent: string, to: string): void {
    if (this.positions.get(agent) === to) return;
    this.positions.set(agent, to);
    this.handle.emit('agent.moved', agent, { to });
  }

  status(agent: string, text: string): void {
    this.handle.emit('agent.status', agent, { text: clip(text.replace(/\s+/g, ' '), 80) });
  }

  say(agent: string, text: string, to = 'all'): void {
    this.handle.emit('agent.said', agent, { text: clip(text, 900), to });
  }

  async callTool(agent: string, tool: string, callSummary: string, fn: () => Promise<ToolOutcome>): Promise<ToolOutcome> {
    this.checkpoint();
    if (tool === 'web_search' || tool === 'fetch_page') this.move(agent, 'internet');
    this.handle.emit('tool.called', agent, { tool, summary: clip(callSummary, 200) });
    let out: ToolOutcome;
    try {
      out = await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      out = { ok: false, summary: clip(msg, 200), text: `Error: ${msg}` };
    }
    this.handle.emit('tool.result', agent, { tool, ok: out.ok, summary: clip(out.summary, 200) });
    return out;
  }

  toolResult(agent: string, tool: string, ok: boolean, summary: string): void {
    this.handle.emit('tool.result', agent, { tool, ok, summary: clip(summary, 200) });
  }

  sectionEvent(info: { heading: string; noteIds: string[]; cached: boolean; moderator?: boolean }): void {
    this.handle.emit('report.section', 'editor', { round: this.round, heading: info.heading, noteIds: info.noteIds, cached: info.cached, ...(info.moderator ? { moderator: true } : {}) });
  }

  sectionDone(info: { heading: string; ok: boolean }): void {
    this.handle.emit('report.section.done', 'editor', { round: this.round, heading: info.heading, ok: info.ok });
  }

  saveNote(agent: string, n: NoteInput): Note {
    this.move(agent, 'drawer');
    this.handle.emit('tool.called', agent, { tool: 'save_note', summary: clip(n.title, 200) });
    const note = addNote(this.handle, { ...n, by: agent, round: this.round });
    this.roundNotes.push(note.noteId);
    this.handle.emit('note.saved', agent, {
      noteId: note.noteId,
      title: note.title,
      url: note.url,
      summary: clip(note.body, 300),
      lens: note.lens,
      sourceType: note.sourceType,
      published: note.published,
      vendorClaim: !!note.vendorClaim,
      quoteVerified: note.quoteVerified !== false,
      ...(note.followupOf ? { followupOf: note.followupOf } : {}),
    });
    this.handle.emit('tool.result', agent, { tool: 'save_note', ok: true, summary: `saved ${note.noteId}` });
    return note;
  }

  notes(): Note[] {
    return listNotes(this.handle.run.id);
  }

  human(): HumanView {
    return this.handle.human.view();
  }

  get provider(): string | undefined {
    return this.handle.run.provider;
  }

  usage(agent: string, u: { model: string; promptTokens?: number; completionTokens?: number; ms: number; concurrent?: number }): void {
    this.handle.addUsage(u.promptTokens, u.completionTokens);
    if (!u.completionTokens || u.completionTokens <= 0) return;
    // tokensPerSec is PER REQUEST (completion tokens over this request's own wall time); with parallel lanes the sum of the
    // requests that overlapped is the combined throughput, and `concurrent` says how many shared the model while this one ran
    const tokensPerSec = u.ms > 0 ? Math.round((u.completionTokens / (u.ms / 1000)) * 10) / 10 : 0;
    this.handle.emit('llm.usage', agent, { model: u.model, promptTokens: u.promptTokens ?? 0, completionTokens: u.completionTokens, ms: u.ms, tokensPerSec, ...(u.concurrent && u.concurrent > 1 ? { concurrent: u.concurrent } : {}) });
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const end = Date.now() + ms;
      const step = () => {
        if (this.handle.stopRequested || this.handle.pauseRequested || Date.now() >= end) return resolve();
        setTimeout(step, Math.min(50, Math.max(1, end - Date.now())));
      };
      step();
    });
  }
}

/** Alternates the lens-ordered questions between the scouts so that each one gets a mix of lenses. */
export function splitForScouts(questions: Question[]): [string, Question[]][] {
  const a: Question[] = [];
  const b: Question[] = [];
  questions.forEach((q, i) => (i % 2 === 0 ? a : b).push(q));
  const out: [string, Question[]][] = [['scout-a', a]];
  if (b.length) out.push(['scout-b', b]);
  return out;
}

async function loop(ctx: RunCtx, p: Provider, resumed = false): Promise<FinishReason> {
  const h = ctx.handle;
  let questions: Question[] = [];
  const continued = !!h.run.continuedFrom;
  const focus = ctx.focus;
  let missing: string[] = continued ? ctx.gaps.update(lastJudgeMissing(h.run.continuedFrom!)) : [];
  const cache = readSectionCache(h.run.id);
  /** every question asked so far in this run (planned and follow-up), for the follow-up duplicate check */
  const asked: string[] = [];
  /** open threads from the moderator of the previous round, for the next planning */
  let threads: string[] = [];
  // The checkpoint (state.json): written at the start of every stage and after every question a scout finishes, so a
  // paused or interrupted run goes on from the stage it was in. `saved` is what a resumed run starts from.
  const saved = resumed ? readRunState(h.run.id) : null;
  if (!h.run.lang) h.run.lang = guessLang(ctx.task); // the plan may correct it; a run from before this field keeps what its task looks like
  let intakeAsked = saved?.intakeAsked ?? false;
  let doneQs: Record<string, string[]> = {};
  let toldSummaries: Record<string, string> = {};
  if (saved) {
    questions = saved.questions;
    missing = saved.missing;
    asked.push(...saved.asked);
    threads = saved.threads;
    ctx.gaps.restore(saved.gaps);
    ctx.firstLook = saved.firstLook ?? null;
    ctx.kind = saved.kind ?? h.run.kind;
    ctx.lang = h.run.lang;
  }
  const STAGES: RunStage[] = ['plan', 'scout', 'review', 'write'];
  for (let n = saved ? saved.n : 1; n <= h.run.maxRounds; n++) {
    const round = h.baseRound + n; // a continued run numbers its rounds on from the run it continues
    const roundsLeft = h.run.maxRounds - n;
    const from: RunStage = saved && n === saved.n ? saved.stage : 'plan'; // the stage a resumed round goes on from
    const runs = (stage: RunStage) => STAGES.indexOf(stage) >= STAGES.indexOf(from);
    ctx.round = round;
    // a resumed round keeps the notes it already saved and its search counts
    ctx.roundNotes = from === 'plan' ? [] : ctx.notes().filter((x) => x.round === round).map((x) => x.noteId);
    ctx.searches = from === 'plan' ? { total: 0, blocked: 0 } : { ...(saved?.searches ?? { total: 0, blocked: 0 }) };
    doneQs = from === 'scout' ? { ...(saved?.done ?? {}) } : {};
    toldSummaries = from === 'scout' ? { ...(saved?.summaries ?? {}) } : {};
    const save = (stage: RunStage, at = n) => {
      const s: RunState = { version: 1, n: at, stage, intakeAsked, firstLook: ctx.firstLook, ...(ctx.kind ? { kind: ctx.kind } : {}), questions, missing, asked: [...asked], threads, gaps: ctx.gaps.toJSON(), done: doneQs, summaries: toldSummaries, searches: ctx.searches, startedMs: h.startMs };
      writeRunState(h, s);
    };
    ctx.checkpoint();

    if (runs('plan')) {
    save('plan');
    // 0. the human: intake questions (first round of a new run), the requester's comments, a question for later rounds
    ctx.move('editor', 'board');
    // the task is searched as it was written before anybody plans or asks: the plan and the first questions come from what the web shows
    if (n === 1 && !continued && !intakeAsked && !ctx.firstLook && p.firstLook) {
      ctx.firstLook = await p.firstLook(ctx);
      if (ctx.firstLook) ctx.say('editor', firstLookSummary(ctx.firstLook));
      save('plan');
    }
    if (n === 1 && !continued && !intakeAsked) await humanIntake(h, ctx, p, () => { intakeAsked = true; save('plan'); });
    await triageInputs(h, ctx, p, { at: 'planning', roundsLeft });
    if (n > 1 || continued) await askHumanQuestions(h, ctx, p, 'round', { missing });

    // 1. board
    ctx.move('editor', 'board');
    if (n === 1 && !continued) {
      ctx.status('editor', 'Splitting the task into questions');
      const raw = await p.plan(ctx);
      if (ctx.lang && ctx.lang !== h.run.lang) {
        h.run.lang = ctx.lang;
        h.saveRun();
      }
      if (ctx.kind === 'lookup') {
        // one named thing to identify: a few questions about it, and no question per lens
        h.run.kind = 'lookup';
        h.saveRun();
        questions = raw.slice(0, LOOKUP_MAX_QUESTIONS).map((q) => ({ text: q.text, lens: q.lens || 'practice' }));
        ctx.say('editor', 'This is a lookup of one subject, so I keep to a few questions about it and skip the usual six angles.');
      } else questions = shapeByFocus(ensureLensCoverage(raw.map((q) => ({ text: q.text, lens: q.lens })), ctx.task, activeLenses(focus)), focus, ctx.task, true);
    } else {
      ctx.status('editor', 'Planning the next questions');
      const coverage = coverageOf(ctx.notes());
      const none = uncoveredLenses(ctx.notes(), focus);
      const raw = await p.next(ctx, { missing, coverage, previous: questions, uncovered: none, ...(threads.length ? { threads } : {}) });
      if (ctx.kind === 'lookup') {
        const pool = raw.length ? raw : missing.filter((m) => !isGateReason(m)).map((m) => ({ text: m, lens: '' }));
        questions = pool.filter((q) => !asked.includes(q.text)).slice(0, LOOKUP_MAX_QUESTIONS).map((q) => ({ text: q.text, lens: q.lens || 'practice' }));
        if (!questions.length) questions = [{ text: ctx.task, lens: 'practice' }];
      } else {
        const next = finalizeNext(raw.map((q) => ({ text: q.text, lens: q.lens })), { missing, coverage, focus }, ctx.task);
        // lenses without a single kept note: never ask the same question again
        questions = shapeByFocus(rephraseForUncovered(next, questions, none, ctx.task), focus, ctx.task, false);
      }
    }
    // the requester's own research questions ("verify", "question"): at most 3 a round, they are never cut by the cap
    questions = questions.map((q) => ({ ...q, text: localizeQuestion(q.text, h.run.lang) })); // the lens questions the engine adds are English
    questions = injectResearch(questions, h.human.takeResearch(3));
    ctx.say('editor', `Questions for round ${round}:\n` + questions.map((q, i) => `${i + 1}. [${q.lens}] ${q.text}`).join('\n'));
    h.emit('round.started', undefined, { round, questions: questions.map((q) => q.text), lenses: questions.map((q) => q.lens) });
    for (const q of questions) asked.push(q.text);
    }

    if (runs('scout')) {
    save('scout');
    // 2. internet (a resumed round: only the questions no scout has finished yet)
    const assignments = splitForScouts(questions);
    // the scouts are two lanes (LRA_PARALLEL=1: one after the other, as before); summaries come back in assignment order
    const par = parallelism();
    const told = new Set<string>();
    const tell = (agent: string, summary: string) => {
      ctx.checkpoint();
      ctx.move(agent, 'table');
      ctx.status(agent, 'Telling the team what I found');
      ctx.say(agent, summary);
      told.add(agent);
    };
    ctx.onQuestionDone = (who, q) => {
      (doneQs[who] ??= []).push(q.text);
      save('scout');
    };
    const summaries = await mapPool(
      assignments,
      par,
      async ([agent, all]): Promise<[string, string]> => {
        ctx.checkpoint();
        if (toldSummaries[agent] !== undefined) {
          told.add(agent); // this scout finished and told the team before the pause
          return [agent, toldSummaries[agent]];
        }
        const finished = new Set(doneQs[agent] ?? []);
        const qs = all.filter((q) => !finished.has(q.text));
        ctx.move(agent, 'internet');
        ctx.status(agent, `Researching ${qs.length} question(s)`);
        let summary = qs.length ? await p.scout(ctx, agent, qs) : 'I had finished my questions before the pause; the notes are in the drawer.';
        // follow-up questions that this scout's own notes raise, researched by the same scout in this round (one level, see followups.ts)
        const more = await chaseFollowups(ctx, p, agent, all, asked);
        if (more) summary = `${summary} ${more}`.slice(0, 1200);
        if (par > 1) tell(agent, summary); // with two lanes a scout tells the team as soon as it is done, not after the other one
        toldSummaries[agent] = summary;
        save('scout');
        return [agent, summary];
      },
      (e) => ctx.cancelLanes(e),
    );

    // 3. table
    for (const [agent, summary] of summaries) if (!told.has(agent)) tell(agent, summary);
    // the search engines stopped answering: carrying on would burn the remaining rounds and write a report from almost nothing
    const outage = searchOutage(ctx.searches, ctx.roundNotes.length);
    if (outage) {
      ctx.say('editor', outage, 'all');
      throw new RunAbort('error', outage);
    }
    }

    if (runs('review')) {
    save('review');
    ctx.checkpoint();
    ctx.move('skeptic', 'table');
    // every note without a verdict, not only this round's: a round that was stopped or timed out leaves notes the
    // continued run would otherwise never review (and never use, since only reviewed notes reach the report)
    const fresh = ctx.notes().filter((n) => n.verdict === null);
    if (!fresh.length) {
      ctx.status('skeptic', 'Nothing new to review');
      ctx.say('skeptic', 'No new notes this round, nothing to review.');
    } else {
      ctx.status('skeptic', `Reviewing ${fresh.length} note(s)`);
      const reviews = await p.review(ctx, fresh);
      const lines: string[] = [];
      const byId = new Map(fresh.map((n) => [n.noteId, n]));
      for (const rv of reviews) {
        const note = readNote(h.run.id, rv.noteId) ?? byId.get(rv.noteId); // re-read: the requester may have flagged it meanwhile
        if (!note) continue;
        const d = deriveVerdict(note, rv);
        setVerdict(h, rv.noteId, d.verdict, d.reason, d.weakReasons);
        h.emit('note.reviewed', 'skeptic', { noteId: rv.noteId, verdict: d.verdict, reason: clip(d.reason, 300), weakReasons: d.weakReasons });
        lines.push(`${rv.noteId} ${d.verdict}: ${clip(d.reason, 80)}`);
      }
      ctx.say('skeptic', lines.join('\n'));
    }

    // an item the judge keeps asking for, researched in two rounds without a new kept note, is not asked again
    const gone = ctx.gaps.recordRound(ctx.notes().filter((n) => ctx.roundNotes.includes(n.noteId) && n.verdict === 'keep'));
    if (gone.length) ctx.say('editor', giveUpLine(gone));
    }

    save('write');
    // 4. desk: editor (outline -> sections -> recommendation, then the engine assembles the markdown)
    ctx.checkpoint();
    // the requester's comments are read before the report is written
    await triageInputs(h, ctx, p, { at: 'report', roundsLeft });
    ctx.move('editor', 'desk:editor');
    ctx.status('editor', 'Writing the report');
    const usable = ctx.notes().filter(isUsable);
    const hv = ctx.human();
    const validIds = new Set([...ctx.notes().map((x) => x.noteId), ...hv.facts.map((f) => f.id)]);
    const env: ComposeEnv = { ctx, p, round, cache, saveCache: () => writeSectionCache(h, cache), facts: hv.facts };
    const outlineInput = { missing: ctx.gaps.filterOpen(missing).filter((m) => !isGateReason(m)), uncovered: ctx.kind === 'lookup' ? [] : uncoveredLenses(ctx.notes(), focus), assumptions: hv.assumptions.map((a) => a.assumption), gaveUp: ctx.gaps.gaveUp() };
    const doc = await buildDraft(env, usable, outlineInput);
    let dedupShown = 0;
    const showDedup = (stage: 'draft' | 'moderated' | 'revised', d: DedupResult | undefined) => {
      if (!d || !d.removed || d.removed === dedupShown) return;
      dedupShown = d.removed;
      h.emit('report.deduped', 'editor', { round, stage, removed: d.removed, sections: d.sections });
      ctx.say('editor', `Removed ${d.removed} repeated sentence${d.removed === 1 ? '' : 's'} (${d.sections.map((x) => x.heading).join('; ')}).`);
    };
    showDedup('draft', doc.dedup);
    // 4a. moderator: the skeptic looks for usable notes the draft does not cite; the editor rewrites only the sections they go to
    let moderation = null as Awaited<ReturnType<typeof moderate>>;
    try {
      moderation = await moderate(env, doc, usable, outlineInput, validIds);
      if (moderation?.rewritten.length) {
        showDedup('moderated', dedupDoc(doc));
        ctx.say('editor', `Added notes from the drawer to ${moderation.rewritten.length} section(s): ${moderation.rewritten.join('; ')}.`);
      }
    } catch (e) {
      if (e instanceof RunAbort) throw e;
      console.error('woa: moderator step failed:', e instanceof Error ? e.message : e);
      moderation = null;
    }
    const withSources = (t: string) => appendSources(t, ctx.notes(), { facts: ctx.human().facts, assumptions: ctx.human().assumptions });
    let text = withSources(assemble(doc, validIds));
    if (moderation) {
      const fin = finishModeration(moderation, round, assemble(doc, validIds), ctx.notes());
      h.emit('notes.unused', 'skeptic', fin.event);
      threads = fin.threads;
      if (fin.event.picked.length) ctx.say('skeptic', `${fin.event.placed} of ${fin.event.picked.length} picked note${fin.event.picked.length === 1 ? ' is' : 's are'} now in the report.`, 'editor');
    } else threads = [];
    const rep = writeReport(h, text);
    h.emit('report.updated', 'editor', rep);
    ctx.say('editor', `Report version ${rep.version} is ready (${rep.chars} characters).`);

    // 4b. reader: Nora reads it as a newcomer; the editor revises only the sections with unclear passages; the engine appends the glossary
    ctx.checkpoint();
    ctx.move('reader', 'desk:editor');
    ctx.status('reader', 'Reading the report as a newcomer');
    let review: ReaderResult | null = null;
    try {
      review = await p.read(ctx, stripSources(text));
    } catch (e) {
      if (e instanceof RunAbort) throw e;
      review = null;
      console.error('woa: reader failed:', e instanceof Error ? e.message : e);
    }
    if (!review) {
      ctx.status('reader', 'Could not review the report');
      ctx.say('reader', 'I could not review the report this round, so it goes to the judge as it is.');
    } else {
      const terms = cleanTerms(review.terms);
      const unclear = review.unclear.map((u) => clip(u, 240)).slice(0, 6);
      h.emit('report.reviewed', 'reader', { round, terms, unclear });
      ctx.say('reader', `${terms.length} term(s) to explain, ${unclear.length} unclear passage(s).` + (unclear.length ? '\n' + unclear.map((u) => `- ${u}`).join('\n') : ''), 'editor');
      if (unclear.length) {
        ctx.checkpoint();
        ctx.move('editor', 'desk:editor');
        ctx.status('editor', 'Revising the unclear sections');
        try {
          const revised = await reviseSections(env, doc, unclear, usable);
          if (revised.length) ctx.say('editor', `Revised ${revised.length} section(s): ${revised.join('; ')}.`);
          if (revised.length) showDedup('revised', dedupDoc(doc));
        } catch (e) {
          if (e instanceof RunAbort) throw e;
          console.error('woa: revision failed:', e instanceof Error ? e.message : e);
        }
      }
      text = stripGlossaryCitations(appendGlossary(withSources(assemble(doc, validIds)), terms), terms);
      const rep2 = writeReport(h, text);
      h.emit('report.updated', 'editor', rep2);
      ctx.say('editor', `Report version ${rep2.version} is revised (${rep2.chars} characters).`);
    }
    ctx.move('reader', 'desk:reader');

    // 5. judge
    ctx.checkpoint();
    ctx.move('judge', 'desk:judge');
    ctx.status('judge', 'Judging the report');
    const verdict = await p.judge(ctx, stripSources(text), questions);
    const judged = ctx.gaps.update([...verdict.missing]); // items given up in earlier rounds are dropped, rewordings keep their strikes
    const gate = applyAcceptanceGate({ score: verdict.score, missing: judged, round, notes: ctx.notes(), report: stripSources(text), lensesCovered: verdict.lensesCovered, focus, lookup: ctx.kind === 'lookup' });
    verdict.score = gate.score;
    verdict.missing = gate.missing;
    let done = gate.done;
    // the requester's comments are read after the verdict; the run cannot be accepted while they ask for more work
    const revisionsBefore = h.human.revisions;
    await triageInputs(h, ctx, p, { at: 'verdict', roundsLeft });
    const owed = h.human.research.length > 0 || h.human.revisions > revisionsBefore;
    if (done && owed && roundsLeft > 0) {
      done = false;
      verdict.score = Math.min(verdict.score, DONE_SCORE - 1);
      verdict.missing = [...verdict.missing, 'Requester input: your comments add research that is not done yet'];
    }
    ctx.move('judge', 'board');
    ctx.status('judge', done ? 'Report accepted' : 'Report needs more work');
    ctx.say(
      'judge',
      done
        ? `Score ${verdict.score}/10. The report is accepted.`
        : `Score ${verdict.score}/10. Still missing:\n` + (verdict.missing.length ? verdict.missing.map((m) => `- ${m}`).join('\n') : '- (more depth)'),
    );
    h.emit('judge.verdict', 'judge', { round, score: verdict.score, done, missing: done ? [] : verdict.missing, lensesCovered: verdict.lensesCovered });
    if (done) return 'done';
    missing = judged; // the judge's own list (before the engine's gate reasons were added)
    if (roundsLeft <= 0) {
      // the last round: the report still lists what the round before left open. The engine's own list is rewritten from
      // this verdict, so the reader sees what is open now. A list the editor wrote from notes is left as it is.
      const nf = doc.sections.find((s) => s.heading === NOT_FOUND_HEADING && s.source === 'static');
      const fresh = notFoundText(ctx.gaps.filterOpen(missing).filter((m) => !isGateReason(m)), outlineInput.uncovered, outlineInput.assumptions, ctx.gaps.gaveUp());
      if (nf && nf.text !== fresh && text.includes(nf.text)) {
        text = text.replace(nf.text, () => fresh);
        nf.text = fresh;
        h.emit('report.updated', 'editor', writeReport(h, text));
      }
    }
    if (roundsLeft > 0) {
      save('plan', n + 1); // the round is over: a pause from here on goes on with the next one
      await askHumanQuestions(h, ctx, p, 'verdict', { missing, score: verdict.score });
    }
  }
  return 'max_rounds';
}

/** Reads the requester's folder of documents and says in the feed what was found. A folder that cannot be read never fails the run. */
async function readOwnDocs(ctx: RunCtx, dir: string): Promise<DocSet | null> {
  ctx.status('editor', 'Reading your documents');
  try {
    const set = await loadDocs(dir);
    const skipped = set.skipped.length ? ` ${set.skipped.length} could not be used: ${set.skipped.slice(0, 5).map((s) => `${s.rel} (${s.why})`).join('; ')}${set.skipped.length > 5 ? '; ...' : ''}.` : '';
    ctx.say('editor', set.files ? `I read ${set.files} of your documents (${set.passages.length} passages). The scouts look in them first and cite them like any other source.${skipped}` : `Your folder has no document I can read (Markdown, text, HTML or PDF).${skipped}`);
    return set.files ? set : null;
  } catch (e) {
    ctx.say('editor', `I could not read your documents: ${e instanceof Error ? e.message : String(e)}. The research goes on with the web only.`);
    return null;
  }
}

async function execute(h: RunHandle, resumed = false): Promise<void> {
  const run = h.run;
  let provider: Provider | null = null;
  let startupError = '';
  const cloud = !run.mock && isCloud(run.provider);
  if (run.mock) {
    provider = createMockProvider();
  } else if (cloud) {
    // a cloud run never touches the local server: no probe, no load
    if (!run.model) startupError = 'no model chosen';
    else if (!(await resolveKey(run.provider as 'openai'))) startupError = `No API key for ${PROVIDERS[run.provider as 'openai'].label}. Add one under Providers.`;
    else provider = createLlmProvider(run.model);
  } else {
    if (!run.model) {
      startupError = 'no model loaded';
    } else if (!(await probeModels(5000)).reachable) {
      startupError = localServer() === 'splash'
        ? `LLM unreachable at ${llmUrl()}. Splash is not running. Start it in Terminal with \`splash serve --model <model>\`, or set LRA_LLM_URL.`
        : localServerManaged()
          ? `LLM unreachable at ${llmUrl()}. Start LM Studio's server or set LRA_LLM_URL.`
          : `LLM unreachable at ${llmUrl()}. ${notRunningMessage(localServer())}`;
    } else {
      provider = createLlmProvider(run.model);
    }
  }
  if (resumed) {
    const st = readRunState(run.id);
    h.emit('run.resumed', undefined, { round: h.baseRound + (st?.n ?? 1), stage: st?.stage ?? 'plan' });
  } else h.emit('run.started', undefined, {
    task: run.task,
    maxRounds: run.maxRounds + h.baseRound, // a continued run counts its rounds on, so the total shown must too
    maxMinutes: run.maxMinutes,
    mock: run.mock,
    model: run.model,
    provider: run.mock ? 'mock' : run.provider ?? 'local',
    agents: namedAgents(AGENTS, process.env.LRA_AGENT_NAMES),
    parallel: parallelism(),
    human: { id: HUMAN_ID, name: humanName() },
    ...(run.intakeWaitSec ? { intakeWaitSec: run.intakeWaitSec } : {}),
    ...(run.continuedFrom ? { continuedFrom: run.continuedFrom } : {}),
    ...(run.focus ? { focus: run.focus } : {}),
    ...(run.format ? { format: run.format } : {}),
    ...(run.docsDir ? { docsDir: run.docsDir } : {}),
  });
  if (resumed) {
    if (!provider) {
      // nothing to work with yet: it stays paused, with the reason, and can be resumed again
      h.pause('model', startupError || 'no provider');
      return;
    }
  } else if (run.continuedFrom) emitCarried(h, run.continuedFrom);
  else emitContext(h);
  if (!provider) {
    h.finish('error', startupError || 'no provider');
    return;
  }
  // the time limit also cancels requests that are in flight (checkpoints only run between calls)
  const left = Math.max(0, Math.min(2 ** 31 - 1, run.maxMinutes * 60_000 - (Date.now() - h.startMs)));
  const timer = setTimeout(() => h.abort.abort(new RunAbort('max_time', `Time limit of ${run.maxMinutes} minutes reached`)), left);
  timer.unref();
  try {
    const ctx = new RunCtx(h);
    if (run.docsDir) ctx.docs = await readOwnDocs(ctx, run.docsDir);
    const reason = await loop(ctx, provider, resumed);
    h.finish(reason, reason === 'max_rounds' ? `Reached ${run.maxRounds} rounds without the judge accepting the report` : undefined);
  } catch (e) {
    if (h.run.status !== 'running') return; // already paused by the shutdown, which then cut the request off
    if (e instanceof RunPause && !h.stopRequested) h.pause(h.pauseReason, h.pauseReason === 'shutdown' ? 'The app was closed while this run was working' : undefined);
    else if (e instanceof RunAbort) h.finish(e.reason, e.message);
    else if (!run.mock && !cloud && readRunState(run.id) && !(await probeModels(3000)).reachable) {
      // the model server went away in the middle of the work: the run keeps its checkpoint and can go on when it is back
      h.pause('model', `The model server stopped answering (${clip(e instanceof Error ? e.message : String(e), 160)})`);
    } else h.finish('error', e instanceof Error ? e.message : String(e));
  } finally {
    clearTimeout(timer);
  }
}

export function startRun(o: { model?: string; provider?: string; task: string; maxRounds: number; maxMinutes: number; mock: boolean; depth?: DepthPreset | null; context?: string | null; intakeWaitSec?: number; continuedFrom?: string; focus?: Focus | null; format?: ReportFormat | null; docsDir?: string | null }): RunHandle {
  const mock = o.mock || process.env.LRA_MOCK === '1';
  const h = createRun({
    task: o.task,
    maxRounds: o.maxRounds,
    maxMinutes: o.maxMinutes,
    mock,
    model: mock ? 'mock' : o.model || '',
    provider: mock ? 'mock' : o.provider || 'local',
    depth: o.depth ?? null,
    context: o.context ?? null,
    intakeWaitSec: o.intakeWaitSec ?? intakeWaitDefault(o.depth ?? null),
    continuedFrom: o.continuedFrom,
    focus: o.focus ?? null,
    format: o.format ?? null,
    docsDir: o.docsDir ?? null,
  });
  if (o.continuedFrom) {
    // a continuation starts from the old drawer (notes with verdicts, flags and pins) and numbers its rounds on
    seedFromRun(h, o.continuedFrom);
    h.baseRound = getRun(o.continuedFrom)?.round ?? 0;
  }
  execute(h).catch((e) => {
    try {
      h.finish('error', e instanceof Error ? e.message : String(e));
    } catch {
      /* nothing more we can do */
    }
  });
  return h;
}

/**
 * Goes on with a paused run from its checkpoint: the same run id, folder, event log and notes. Returns null when the run
 * is not paused. `model` replaces the run's local model when another one is loaded now.
 */
export function resumeRun(id: string, o: { model?: string } = {}): RunHandle | null {
  const h = reviveRun(id);
  if (!h) return null;
  if (o.model && !h.run.mock && !isCloud(h.run.provider)) h.run.model = o.model;
  if (h.run.continuedFrom) h.baseRound = getRun(h.run.continuedFrom)?.round ?? 0;
  execute(h, true).catch((e) => {
    try {
      h.finish('error', e instanceof Error ? e.message : String(e));
    } catch {
      /* nothing more we can do */
    }
  });
  return h;
}
