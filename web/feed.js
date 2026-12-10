// Pure logic behind the Feed tab and the team activity. No DOM in here.
//
//   foldEvent(log, ev, ctx)       folds the raw event stream into rounds of "steps" (one step = one
//                                 meaningful piece of work: a question researched, notes reviewed, ...)
//   nextActivity(prev, genIds, ev, ctx, log)  derives S.activity (what every agent does right now), S.generatingIds (every agent
//                                 waiting on the model) and S.generating (the first of them, kept for older readers)
//   describe(step, o)             plain-English title and chips of a step
//   phaseStates(round, o)         the Plan -> ... -> Verdict stepper of a round
//
// The log is mutated in place (it can grow to thousands of steps over an overnight run); log.v is
// bumped on every change, and a step's `rev` on every change of that step.
import { hostOf, lensLabel } from './core.js';
import { HUMAN_ID, TAG_LABEL, ACTION_LABEL, normTarget } from './human-state.js';

export const PHASES = [
  { id: 'plan', label: 'Plan' },
  { id: 'research', label: 'Research' },
  { id: 'review', label: 'Review' },
  { id: 'write', label: 'Write' },
  { id: 'read', label: 'Read-through' },
  { id: 'verdict', label: 'Verdict' },
];
/** Round 1 of a run that gave the person a moment at the start has one more phase in front. */
export const PHASES_INTAKE = [{ id: 'ask', label: 'Questions for you' }, ...PHASES];

const KIND_PHASE = { plan: 'plan', research: 'research', lead: 'research', summary: 'research', review: 'review', outline: 'write', section: 'write', draft: 'write', unused: 'write', readthrough: 'read', revise: 'read', verdict: 'verdict' };
const ROLE_PHASE = { scout: 'research', skeptic: 'review', editor: 'write', reader: 'read', judge: 'verdict' };

const NB = '\u00a0';
const str = (v, max = 400) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, one, many) => `${n}${NB}${n === 1 ? one : many || one + 's'}`;
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

// ---------- formatting ----------

/** 0.4 s -> "<1 s", 12 s -> "12 s", 192 s -> "3 min 12 s", 4000 s -> "1 h 6 min". */
export function fmtDur(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const s = Math.round(ms / 1000);
  if (s < 1) return '<1' + NB + 's';
  if (s < 60) return s + NB + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + NB + 'min' + (s % 60 && m < 10 ? ' ' + (s % 60) + NB + 's' : '');
  const hr = Math.floor(m / 60);
  return hr + NB + 'h' + (m % 60 ? ' ' + (m % 60) + NB + 'min' : '');
}

/** "just now", "3 min ago", "2 h ago", "4 d ago". */
export function relTime(ms, now = Date.now()) {
  const d = now - ms;
  if (!Number.isFinite(d)) return '';
  if (d < 10_000) return 'just now';
  if (d < 60_000) return Math.floor(d / 1000) + NB + 's ago';
  if (d < 3_600_000) return Math.floor(d / 60_000) + NB + 'min ago';
  if (d < 86_400_000) return Math.floor(d / 3_600_000) + NB + 'h ago';
  return Math.floor(d / 86_400_000) + NB + 'd ago';
}

export function fmtChars(n) {
  if (!Number.isFinite(n)) return '';
  return n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
}

/** Why a page could not be opened, in words. */
export function plainFetchFailure(summary) {
  const s = str(summary, 200).trim();
  let m;
  if ((m = /^HTTP (\d{3})/i.exec(s))) {
    const c = Number(m[1]);
    if (c === 401 || c === 403) return `the site refused access (HTTP ${c})`;
    if (c === 404 || c === 410) return `the page no longer exists (HTTP ${c})`;
    if (c === 429) return 'the site asked to slow down (HTTP 429)';
    if (c >= 500) return `the site had an error (HTTP ${c})`;
    return `the site answered HTTP ${c}`;
  }
  if ((m = /unsupported content type:\s*(\S+)/i.exec(s))) return /pdf/i.test(m[1]) ? 'PDF files cannot be read yet' : `cannot read this kind of file (${m[1]})`;
  if (/time(d)? ?out/i.test(s)) return 'the page took too long to load';
  return s ? s[0].toLowerCase() + s.slice(1) : 'it did not load';
}

/** Why a page that was read produced no note, in words. Input is the tool summary "no note: ... (host)". */
export function plainSkip(summary) {
  let s = str(summary, 400).replace(/^no note:\s*/i, '').replace(/\s*\([a-z0-9.-]+\.[a-z]{2,}\)\s*$/i, '').trim();
  let m;
  if ((m = /^page has nothing on the question\s*\((.*)\)$/i.exec(s))) return m[1] ? 'not relevant (' + m[1].replace(/[.\s]+$/, '') + ')' : 'not relevant to the question';
  if (/^page has nothing on the question/i.test(s)) return 'not relevant to the question';
  if (/almost no readable text/i.test(s)) return 'almost no readable text';
  if (/invalid json/i.test(s)) return 'the reader’s answer could not be used';
  if ((m = /a note on this page already exists\s*\((n\d+)\)/i.exec(s))) return `already saved as ${m[1]}`;
  if (/repeats an existing note/i.test(s)) return 'it repeats an existing note';
  return s || 'no usable facts';
}

// ---------- log ----------

export function newLog() {
  // parallel: WOA_PARALLEL of the run (run.started.parallel; 0 = a log from before it existed, which is strictly sequential)
  // sections: section steps that are being written right now (several at once when the editor writes sections concurrently)
  // human: the person's own steps (human-state.js); questions/inputs index them so a later event can update the step it belongs to;
  // wait is the open "Questions for you" step; intake is true once the run gave the person a moment at the start
  // chasing: scouts that are researching their follow-up questions right now; dedup: the last repeated-sentence result, shown on the next saved draft
  return { v: 0, rounds: [], open: {}, sections: [], parallel: 0, lastTs: 0, finished: null, questions: {}, inputs: {}, wait: null, intake: false, chasing: {}, dedup: null };
}

function getRound(log, n, ts) {
  let r = log.rounds.find((x) => x.n === n);
  if (!r) {
    r = { n, start: ts, end: null, steps: [], questions: [], claimed: [], score: null, done: null };
    log.rounds.push(r);
    log.rounds.sort((a, b) => a.n - b.n);
  }
  return r;
}

const roleOf = (ctx, id) => {
  const a = ctx && ctx.agents && ctx.agents.find((x) => x.id === id);
  return a && a.role ? a.role : String(id || '').split('-')[0];
};

/** A step ends when whatever follows it starts (an LLM-only step has no events of its own to say when it ended). */
function closeStep(log, st, ts) {
  if (!st || !st.open) return;
  st.open = false;
  st.end = Math.max(st.start, st.last, Number.isFinite(ts) ? ts : 0);
  st.rev++;
  if (log.open[st.agent] === st) delete log.open[st.agent];
  if (st.kind === 'section' && log.sections.includes(st)) log.sections = log.sections.filter((x) => x !== st);
}

/** Closes every open step except `except` and those `keep` says run alongside (the other scout's lane). Sections go too unless `sections` is false. */
function closeAll(log, except, ts, keep, sections = true) {
  for (const id of Object.keys(log.open)) {
    const st = log.open[id];
    if (st !== except && !(keep && keep(st))) closeStep(log, st, ts);
  }
  if (sections) for (const st of [...log.sections]) if (st !== except && !(keep && keep(st))) closeStep(log, st, ts);
}

const LANE_KINDS = new Set(['research', 'lead', 'summary']);

function openStep(log, ev, ts, kind, who, round, props) {
  // with one lane agents act one at a time: starting a step ends whatever the others were doing, and this agent's previous step.
  // With two lanes (WOA_PARALLEL > 1) the other scout's research steps keep running.
  const alongside = log.parallel > 1 && LANE_KINDS.has(kind) ? (o) => LANE_KINDS.has(o.kind) && o.agent !== who : null;
  closeAll(log, null, ts, alongside, !(kind === 'section' && log.parallel >= 1)); // concurrent sections are ended by report.section.done, not by the next one starting
  const r = getRound(log, round, ts);
  const phase = kind === 'draft' && r.steps.some((s) => s.kind === 'readthrough') ? 'read' : KIND_PHASE[kind] || 'write';
  const st = { id: 's' + ev.seq, kind, agent: who, round, phase, start: ts, last: ts, end: null, open: true, rev: 1, quote: '', ...props };
  r.steps.push(st);
  log.open[who] = st;
  return st;
}

/** An open step of this kind for this agent in this round, or a fresh one. */
function ensure(log, ev, ts, kind, who, round, props) {
  const cur = log.open[who];
  if (cur && cur.kind === kind && cur.round === round) return cur;
  return openStep(log, ev, ts, kind, who, round, props);
}

function instant(log, ev, ts, kind, who, round, props) {
  const st = openStep(log, ev, ts, kind, who, round, props);
  closeStep(log, st, ts);
  return st;
}

const PLAN_RE = /splitting the task|planning the next|^planning the questions/i;
const SCOUT_STEPS = new Set(['research', 'lead']);

function pickQuestion(round, lens, who, chasing) {
  const qs = round.questions;
  if (chasing) {
    // a scout that is chasing follow-ups takes its own follow-up questions, in the order they were asked
    const k = qs.findIndex((q, j) => q.followup && q.agent === who && !round.claimed[j]);
    if (k >= 0) { round.claimed[k] = true; return qs[k]; }
  }
  let i = qs.findIndex((q, k) => !round.claimed[k] && q.lens && q.lens === lens);
  if (i < 0) i = qs.findIndex((q, k) => q.lens === lens && lens);
  if (i < 0) return null;
  round.claimed[i] = true;
  return qs[i];
}

function scoutStep(log, ev, ts, who, round) {
  const cur = log.open[who];
  if (cur && SCOUT_STEPS.has(cur.kind) && cur.round === round) return cur;
  return openStep(log, ev, ts, 'research', who, round, { lens: null, question: '', queries: [], pages: [], noteIds: [], replaced: 0, notes: [] });
}

/** A step of the person's (or one the editor answers them with). Never closes the team's open steps and is never closed by them. */
function humanStep(log, ev, ts, kind, who, round, props) {
  const r = getRound(log, round, ts);
  const st = { id: 's' + ev.seq, kind, agent: who, round, phase: 'human', start: ts, last: ts, end: ts, open: false, rev: 1, quote: '', ...props };
  r.steps.push(st);
  return st;
}

function endWait(log, ts, outcome) {
  const st = log.wait;
  if (!st || !st.open) return;
  st.open = false;
  st.end = Math.max(st.start, ts);
  st.outcome = outcome;
  st.rev++;
  log.wait = null;
}

/** The engine's "Requester input: ..." reads as what it is: another round because of what the person said. */
const kindly = (m) => (/^requester input:?/i.test(m) ? 'Another round because of your comments: ' + m.replace(/^requester input:?\s*/i, '') : m);

const lastWhere = (arr, f) => { for (let i = arr.length - 1; i >= 0; i--) if (f(arr[i])) return arr[i]; return null; };

/**
 * Folds one event into the log. ctx = { round, agents } after the state reducer has handled the event.
 * Returns the same log object (mutated); compare log.v to see whether anything changed.
 */
export function foldEvent(log, ev, ctx) {
  const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
  const who = typeof ev.agent === 'string' ? ev.agent : null;
  const t = Date.parse(ev.ts);
  const ts = Number.isFinite(t) ? t : log.lastTs || 0;
  log.lastTs = ts;
  const round = Math.max(1, ctx.round || 1);
  const role = who ? roleOf(ctx, who) : '';
  let changed = false;
  const touch = (st) => { if (st) { st.last = ts; st.rev++; } changed = true; };

  switch (ev.type) {
    case 'run.started': {
      log.parallel = Number.isInteger(d.parallel) && d.parallel >= 1 ? d.parallel : 0;
      changed = true;
      break;
    }

    case 'agent.status': {
      if (!who) break;
      const text = str(d.text, 200);
      if (role === 'editor' && PLAN_RE.test(text)) {
        const st = ensure(log, ev, ts, 'plan', who, ctx.round + 1, { questions: [] });
        touch(st);
        break;
      }
      if (role === 'scout') {
        let m;
        if ((m = /^planning searches for an? (\S+) question/i.exec(text))) {
          const r = getRound(log, round, ts);
          const q = pickQuestion(r, m[1], who, !!log.chasing[who]);
          const st = openStep(log, ev, ts, 'research', who, round, { lens: m[1], question: q ? q.text : '', queries: [], pages: [], noteIds: [], replaced: 0, notes: [], followup: !!(q && q.followup), fromNoteId: q && q.followup ? q.fromNoteId : null });
          touch(st);
        } else if ((m = /^following (?:up )?a lead:\s*(.+)/i.exec(text))) {
          const st = openStep(log, ev, ts, 'lead', who, round, { lens: null, name: m[1].trim(), queries: [], pages: [], noteIds: [], replaced: 0, notes: [] });
          touch(st);
        } else if (/^summing up/i.test(text)) {
          touch(ensure(log, ev, ts, 'summary', who, round, {}));
        } else if (/^telling the team/i.test(text)) {
          // the words follow in agent.said and join the summary above
        } else if (log.open[who]) touch(log.open[who]);
        break;
      }
      if (role === 'skeptic') {
        if (/nothing new/i.test(text)) { const st = instant(log, ev, ts, 'review', who, round, { expected: 0, items: [] }); touch(st); break; }
        const m = /^reviewing (\d+)/i.exec(text);
        if (m || /review/i.test(text)) { touch(ensure(log, ev, ts, 'review', who, round, { expected: m ? Number(m[1]) : 0, items: [] })); break; }
      }
      if (role === 'editor') {
        let m;
        if (/^outlining/i.test(text)) { touch(ensure(log, ev, ts, 'outline', who, round, { sections: 0 })); break; }
        if ((m = /^revising:\s*(.+)/i.exec(text))) {
          const st = ensure(log, ev, ts, 'revise', who, round, { headings: [] });
          if (!st.headings.includes(m[1])) st.headings.push(m[1].trim());
          touch(st);
          break;
        }
        if (/^revising/i.test(text)) { touch(ensure(log, ev, ts, 'revise', who, round, { headings: [] })); break; }
      }
      if (role === 'reader') {
        if (/could not review/i.test(text)) {
          const st = ensure(log, ev, ts, 'readthrough', who, round, { terms: [], unclear: [], failed: false });
          st.failed = true;
          touch(st);
          closeStep(log, st, ts);
          break;
        }
        touch(ensure(log, ev, ts, 'readthrough', who, round, { terms: [], unclear: [], failed: false }));
        break;
      }
      if (role === 'judge') {
        if (/^(judging|scoring|reading the report)/i.test(text)) { touch(ensure(log, ev, ts, 'verdict', who, round, { score: null, done: null, missing: [] })); break; }
      }
      if (log.open[who]) touch(log.open[who]);
      break;
    }

    case 'round.started': {
      const n = Number.isInteger(d.round) ? d.round : round;
      const qs = (Array.isArray(d.questions) ? d.questions : []).slice(0, 12).map((q, i) => ({ text: str(q, 300), lens: Array.isArray(d.lenses) && typeof d.lenses[i] === 'string' ? d.lenses[i] : null }));
      let plan = log.open.editor && log.open.editor.kind === 'plan' ? log.open.editor : null;
      if (plan && plan.round !== n) {
        const old = log.rounds.find((r) => r.n === plan.round);
        if (old) { old.steps = old.steps.filter((s) => s !== plan); if (!old.steps.length && n !== old.n) log.rounds = log.rounds.filter((r) => r !== old); }
        plan.round = n;
        getRound(log, n, ts).steps.push(plan);
      }
      closeAll(log, plan, ts);
      const r = getRound(log, n, ts);
      r.questions = qs;
      r.claimed = [];
      log.chasing = {};
      if (!plan) plan = lastWhere(r.steps, (s) => s.kind === 'plan') || instant(log, ev, ts, 'plan', 'editor', n, { questions: [] });
      plan.questions = qs;
      plan.last = ts;
      if (plan.open) closeStep(log, plan, ts); else plan.rev++;
      changed = true;
      break;
    }

    case 'followup.asked': {
      const text = str(d.question, 300).trim();
      if (!who || !text) break;
      const r = getRound(log, round, ts);
      const q = { text, lens: typeof d.lens === 'string' ? d.lens : null, followup: true, agent: who, fromNoteId: str(d.fromNoteId, 32) || null };
      r.questions.push(q);
      const plan = lastWhere(r.steps, (x) => x.kind === 'plan');
      if (plan) { plan.questions = r.questions; plan.rev++; }
      log.chasing[who] = true;
      changed = true;
      break;
    }

    case 'notes.unused': {
      const picked = (Array.isArray(d.picked) ? d.picked : [])
        .filter((x) => x && typeof x === 'object' && typeof x.noteId === 'string')
        .slice(0, 5)
        .map((x) => ({ noteId: str(x.noteId, 32), section: str(x.section, 120), isNew: x.isNew === true, kind: str(x.kind, 20), reason: str(x.reason, 240), placed: x.placed === true }));
      const st = instant(log, ev, ts, 'unused', who || 'skeptic', round, { uncited: Number.isFinite(d.uncited) ? d.uncited : 0, picked, placed: Number.isFinite(d.placed) ? d.placed : 0, failed: d.failed === true });
      touch(st);
      break;
    }

    case 'report.deduped': {
      log.dedup = { removed: Number.isFinite(d.removed) ? d.removed : 0, sections: (Array.isArray(d.sections) ? d.sections : []).filter((x) => x && typeof x.heading === 'string').slice(0, 10).map((x) => ({ heading: str(x.heading, 120), removed: Number.isFinite(x.removed) ? x.removed : 0 })) };
      changed = true;
      break;
    }

    case 'tool.called': {
      if (!who || role !== 'scout') break;
      const st = scoutStep(log, ev, ts, who, round);
      const tool = str(d.tool, 40);
      const summary = str(d.summary, 600);
      if (tool === 'web_search') {
        const m = /^(arXiv|OpenAlex|HN):\s*(.*)$/.exec(summary);
        st.queries.push({ text: m ? m[2] : summary, source: m ? m[1] : '', results: null, ok: null, note: '' });
      } else if (tool === 'fetch_page') {
        st.pages.push({ url: summary, host: hostOf(summary), title: '', state: 'reading', outcome: null, noteId: null, reason: '', chars: null });
      }
      touch(st);
      break;
    }

    case 'tool.result': {
      if (!who || role !== 'scout') break;
      const st = scoutStep(log, ev, ts, who, round);
      const tool = str(d.tool, 40);
      const summary = str(d.summary, 600);
      const ok = d.ok !== false;
      if (tool === 'web_search') {
        const q = st.queries.find((x) => x.results == null && x.ok == null);
        const m = /^(\d+) results?\b(.*)$/i.exec(summary);
        if (m && q) {
          q.results = Number(m[1]);
          const extra = /\(([^)]*unavailable[^)]*)\)/i.exec(m[2]);
          if (extra) q.note = cap(extra[1]);
        } else if (!ok) {
          if (q) { q.ok = false; q.note = cap(summary); } else st.notes.push(cap(summary));
        } else st.notes.push(cap(summary)); // a transient message such as "waiting 2 s and trying again"
      } else if (tool === 'fetch_page') {
        if (/^taking the next candidate instead/i.test(summary)) st.replaced++;
        else {
          const p = lastWhere(st.pages, (x) => x.state === 'reading');
          if (p) {
            if (ok) {
              const m = /\s*\(([\d,.]+k?) chars\)\s*$/.exec(summary);
              p.state = 'read';
              p.title = summary.replace(/\s*\([\d,.]+k? chars\)\s*$/, '').trim();
              p.chars = m ? m[1] : null;
            } else { p.state = 'failed'; p.reason = plainFetchFailure(summary); }
          }
        }
      } else if (tool === 'save_note' && !ok) {
        const p = lastWhere(st.pages, (x) => x.state === 'read' && !x.outcome);
        if (p) { p.outcome = 'skipped'; p.reason = plainSkip(summary); }
      }
      touch(st);
      break;
    }

    case 'note.saved': {
      const noteId = str(d.noteId, 32);
      if (!who || !noteId) break;
      const st = scoutStep(log, ev, ts, who, round);
      let p = lastWhere(st.pages, (x) => x.state === 'read' && !x.outcome);
      if (!p) { p = { url: str(d.url, 600), host: hostOf(d.url), title: str(d.title, 200), state: 'read', outcome: null, noteId: null, reason: '', chars: null }; st.pages.push(p); }
      p.outcome = 'note';
      p.noteId = noteId;
      if (!st.noteIds.includes(noteId)) st.noteIds.push(noteId);
      touch(st);
      break;
    }

    case 'note.reviewed': {
      const noteId = str(d.noteId, 32);
      const verdict = ['keep', 'weak', 'reject'].includes(d.verdict) ? d.verdict : null;
      if (!noteId || !verdict) break;
      const rev = who || 'skeptic';
      const st = ensure(log, ev, ts, 'review', rev, round, { expected: 0, items: [] });
      st.items.push({ noteId, verdict, reason: str(d.reason, 400), weakReasons: Array.isArray(d.weakReasons) ? d.weakReasons.filter((x) => typeof x === 'string').slice(0, 4) : [] });
      touch(st);
      break;
    }

    case 'report.section': {
      const heading = str(d.heading, 160);
      if (!heading) break;
      const outline = lastWhere(getRound(log, round, ts).steps, (x) => x.kind === 'outline');
      if (outline) { outline.sections++; outline.rev++; }
      const props = { heading, noteIds: Array.isArray(d.noteIds) ? d.noteIds.filter((x) => typeof x === 'string').slice(0, 60) : [], cached: d.cached === true, failed: false };
      const st = openStep(log, ev, ts, 'section', 'editor', round, props);
      if (st.cached) closeStep(log, st, ts);
      else if (log.parallel >= 1) {
        // the engine says when a section is finished (report.section.done), so several can be open at once
        delete log.open.editor;
        log.sections.push(st);
      }
      touch(st);
      break;
    }

    case 'report.section.done': {
      const heading = str(d.heading, 160);
      const st = log.sections.find((x) => x.heading === heading && x.round === round) || log.sections.find((x) => x.heading === heading);
      if (!st) break;
      st.failed = d.ok === false;
      touch(st);
      closeStep(log, st, ts);
      break;
    }

    case 'report.updated': {
      closeAll(log, null, ts);
      const st = instant(log, ev, ts, 'draft', 'editor', round, { version: Number.isInteger(d.version) ? d.version : null, chars: Number.isFinite(d.chars) ? d.chars : null, dedup: log.dedup });
      log.dedup = null;
      touch(st);
      break;
    }

    case 'report.reviewed': {
      const terms = (Array.isArray(d.terms) ? d.terms : []).filter((x) => x && typeof x.term === 'string' && x.term).slice(0, 20).map((x) => ({ term: str(x.term, 80), explanation: str(x.explanation, 400) }));
      const unclear = (Array.isArray(d.unclear) ? d.unclear : []).filter((u) => typeof u === 'string' && u).slice(0, 10).map((u) => str(u, 300));
      const st = ensure(log, ev, ts, 'readthrough', who || 'reader', round, { terms: [], unclear: [], failed: false });
      st.terms = terms;
      st.unclear = unclear;
      st.failed = false;
      touch(st);
      closeStep(log, st, ts);
      break;
    }

    case 'judge.verdict': {
      const st = ensure(log, ev, ts, 'verdict', who || 'judge', round, { score: null, done: null, missing: [] });
      st.score = Number.isFinite(d.score) ? d.score : null;
      st.done = d.done === true;
      st.missing = (Array.isArray(d.missing) ? d.missing : []).filter((m) => typeof m === 'string' && m).slice(0, 12).map((m) => kindly(str(m, 400)));
      const r = getRound(log, round, ts);
      r.score = st.score;
      r.done = st.done;
      touch(st);
      closeStep(log, st, ts);
      break;
    }

    case 'agent.said': {
      if (!who) break;
      const text = str(d.text, 2000).trim();
      if (!text) break;
      const to = str(d.to, 32) || 'all';
      const cur = log.open[who];
      // lines that only repeat what a structured step already shows
      if (role === 'scout' && /^reading \d+ of \d+ candidates/i.test(text)) {
        const m = /^reading (\d+) of (\d+)/i.exec(text);
        if (cur && SCOUT_STEPS.has(cur.kind) && m) { cur.picked = Number(m[1]); cur.candidates = Number(m[2]); touch(cur); }
        break;
      }
      if (role === 'editor' && /^(questions for round \d+|report version \d+|removed \d+ repeated|added notes from the drawer)/i.test(text)) break;
      if (role === 'editor' && /^revised \d+ section/i.test(text)) {
        if (cur && cur.kind === 'revise') {
          const m = /:\s*(.+?)\.?$/.exec(text);
          if (m && !cur.headings.length) cur.headings = m[1].split(/;\s*/).map((x) => x.trim()).filter(Boolean);
          touch(cur);
          closeStep(log, cur, ts);
        }
        break;
      }
      if (role === 'skeptic' && /^n\d+ (keep|weak|reject)/i.test(text)) { if (cur && cur.kind === 'review') { touch(cur); closeStep(log, cur, ts); } break; }
      if (role === 'reader' && /^\d+ term\(s\) to explain/i.test(text)) break;
      if (role === 'reader' && /^i could not review/i.test(text)) break;
      if (role === 'judge' && /^score \d+\/10/i.test(text)) break;
      if (!cur && role === 'scout') {
        const sm = lastWhere(getRound(log, round, ts).steps, (x) => x.kind === 'summary' && x.agent === who && !x.quote);
        if (sm) { sm.quote = text; touch(sm); break; }
      }
      if (cur) {
        cur.quote = cur.quote ? cur.quote + '\n\n' + text : text;
        touch(cur);
        if (cur.kind === 'summary' || cur.kind === 'review') closeStep(log, cur, ts);
        break;
      }
      // spoken with nothing going on: a short entry of its own
      const st = instant(log, ev, ts, 'said', who, round, { to, quote: text });
      st.phase = ROLE_PHASE[role] || 'write';
      touch(st);
      break;
    }

    case 'human.context': {
      const facts = (Array.isArray(d.facts) ? d.facts : []).filter((f) => f && typeof f.id === 'string' && typeof f.text === 'string' && f.text.trim()).map((f) => ({ id: str(f.id, 32), text: str(f.text, 600) }));
      if (!facts.length) break;
      humanStep(log, ev, ts, 'human-context', HUMAN_ID, round, { facts });
      changed = true;
      break;
    }

    case 'human.asked': {
      const id = str(d.id, 32);
      const question = str(d.question, 600).trim();
      if (!id || !question || log.questions[id]) break;
      const by = str(d.by || who, 32) || 'editor';
      const rn = Number.isInteger(d.round) ? d.round : round;
      const item = { id, question, why: str(d.why, 600), assumption: str(d.assumption, 600), options: Array.isArray(d.options) ? d.options.filter((x) => typeof x === 'string').slice(0, 8) : [], status: 'open', answer: null };
      const prev = lastWhere(getRound(log, rn, ts).steps, () => true);
      // questions asked in one go (the same agent, seconds apart) read as one step: "Edith asked you 2 questions"
      let st = prev && prev.kind === 'human-asked' && prev.agent === by && ts - prev.start < 30000 ? prev : null;
      if (st) { st.items.push(item); st.last = ts; st.rev++; } else st = humanStep(log, ev, ts, 'human-asked', by, rn, { items: [item] });
      log.questions[id] = { step: st, item };
      changed = true;
      break;
    }

    case 'human.waiting': {
      const until = str(d.until, 40);
      if (!Number.isFinite(Date.parse(until))) break;
      log.intake = true;
      if (log.wait && log.wait.open) { log.wait.until = until; log.wait.rev++; changed = true; break; }
      const st = humanStep(log, ev, ts, 'wait', HUMAN_ID, round, { until, reason: str(d.reason, 20) || 'intake', outcome: null });
      st.open = true;
      st.phase = 'ask';
      log.wait = st;
      changed = true;
      break;
    }

    case 'human.resumed': {
      endWait(log, ts, ['answered', 'timeout', 'skipped'].includes(d.reason) ? d.reason : 'answered');
      changed = true;
      break;
    }

    case 'human.answered':
    case 'human.skipped': {
      const id = str(d.questionId, 32);
      const q = log.questions[id];
      if (!q || q.item.status !== 'open') break;
      const answered = ev.type === 'human.answered';
      q.item.status = answered ? 'answered' : 'skipped';
      q.item.answer = answered ? str(d.answer, 2000) : null;
      q.step.rev++;
      humanStep(log, ev, ts, answered ? 'human-answer' : 'human-skip', HUMAN_ID, q.step.round, { questionId: id, question: q.item.question, answer: q.item.answer || '', asker: q.step.agent });
      changed = true;
      break;
    }

    case 'human.commented': {
      const id = str(d.id, 32);
      if (!id || log.inputs[id]) break;
      const target = normTarget(d.target);
      const tag = Object.keys(TAG_LABEL).includes(d.tag) ? d.tag : null;
      const text = str(d.text, 2000).trim();
      const st = humanStep(log, ev, ts, 'human-comment', HUMAN_ID, Number.isInteger(d.round) ? d.round : round, { inputId: id, target, tag, text });
      st.quote = text;
      log.inputs[id] = { step: st, target, tag, text };
      changed = true;
      break;
    }

    case 'human.resolved': {
      const id = str(d.inputId, 32);
      const mine = log.inputs[id];
      if (!mine || mine.resolved) break;
      mine.resolved = true;
      const action = Object.keys(ACTION_LABEL).includes(d.action) ? d.action : 'noted';
      const e = d.effects && typeof d.effects === 'object' ? d.effects : {};
      const effects = { factId: str(e.factId, 32) || null, question: str(e.question, 600) || null, noteId: str(e.noteId, 32) || null, section: str(e.section, 160) || null };
      mine.step.rev++;
      const st = humanStep(log, ev, ts, 'human-resolved', str(d.by, 32) || 'editor', mine.step.round, { inputId: id, action, effects, target: mine.target, tag: mine.tag });
      st.quote = str(d.reply, 1200).trim();
      changed = true;
      break;
    }

    case 'run.finished': {
      closeAll(log, null, ts);
      if (log.wait && log.wait.open) endWait(log, ts, null);
      log.finished = { reason: str(d.reason, 32) || 'done', ts };
      const lastRound = log.rounds[log.rounds.length - 1];
      if (lastRound) lastRound.end = ts;
      changed = true;
      break;
    }

    default:
      break;
  }

  if (changed) log.v++;
  return log;
}

// ---------- activity ----------

export const PHASE_NAMES = ['idle', 'planning', 'searching', 'reading', 'writing', 'reviewing', 'judging', 'waiting', 'done'];
const blankTotals = () => ({ notes: 0, pages: 0, searches: 0, sections: 0, reviewed: 0 });

export function freshActivity(agents, since = 0) {
  const m = {};
  for (const a of agents) m[a.id] = { phase: 'idle', label: '', detail: '', since, totals: blankTotals() };
  return m;
}

/** The phase, a short sentence and a detail for one status line. role picks the fallback. */
export function statusActivity(role, text) {
  const t = str(text, 200).trim();
  let m;
  if (/splitting the task|planning the next/i.test(t)) return { phase: 'planning', label: 'Planning the questions', detail: '' };
  if (role === 'scout') {
    if ((m = /^researching (\d+)/i.exec(t))) return { phase: 'searching', label: 'Picking up the questions', detail: plural(Number(m[1]), 'question') };
    if ((m = /^planning searches for an? (\S+) question/i.exec(t))) return { phase: 'searching', label: 'Planning searches', detail: lensLabel(m[1]) + ' question' };
    if ((m = /^choosing pages from (\d+)/i.exec(t))) return { phase: 'searching', label: 'Choosing pages to read', detail: 'from ' + plural(Number(m[1]), 'result') };
    if (/^reading the page for facts/i.test(t)) return { phase: 'reading', label: 'Taking notes from a page', detail: '' };
    if ((m = /^no note from (.+)/i.exec(t))) return { phase: 'reading', label: 'Skipped a page', detail: m[1] };
    if ((m = /^reading (\S+)/i.exec(t))) return { phase: 'reading', label: 'Reading a page', detail: hostOf('https://' + m[1]) || m[1] };
    if ((m = /^following (?:up )?a lead:\s*(.+)/i.exec(t))) return { phase: 'searching', label: 'Following up a lead', detail: m[1] };
    if (/^looking for follow-up questions/i.test(t)) return { phase: 'searching', label: 'Looking for follow-up questions', detail: '' };
    if (/^(summing up|telling the team)/i.test(t)) return { phase: 'writing', label: 'Summing up what was found', detail: '' };
    if ((m = /^searching:\s*(.+)/i.exec(t))) return { phase: 'searching', label: 'Searching the web', detail: m[1] };
    if (/^saving a note|^asking for a more specific/i.test(t)) return { phase: 'reading', label: cap(t), detail: '' };
    return { phase: 'searching', label: cap(t), detail: '' };
  }
  if (role === 'skeptic') {
    if ((m = /^reviewing (\d+)/i.exec(t))) return { phase: 'reviewing', label: 'Reviewing notes', detail: plural(Number(m[1]), 'note') };
    if (/nothing new/i.test(t)) return { phase: 'reviewing', label: 'Nothing new to review', detail: '' };
    if (/^checking the drawer/i.test(t)) return { phase: 'reviewing', label: 'Looking for notes the report left out', detail: '' };
    return { phase: 'reviewing', label: cap(t), detail: '' };
  }
  if (role === 'editor') {
    if ((m = /^writing:\s*(.+)/i.exec(t))) return { phase: 'writing', label: 'Writing a section', detail: m[1] };
    if (/^writing the recommendation/i.test(t)) return { phase: 'writing', label: 'Writing the recommendation', detail: '' };
    if (/^writing the report/i.test(t)) return { phase: 'writing', label: 'Starting the report', detail: '' };
    if (/^outlining/i.test(t)) return { phase: 'writing', label: 'Outlining the report', detail: '' };
    if ((m = /^revising:\s*(.+)/i.exec(t))) return { phase: 'writing', label: 'Revising a section', detail: m[1] };
    if (/^revising/i.test(t)) return { phase: 'writing', label: 'Revising for clarity', detail: '' };
    if (/^adding notes from the drawer/i.test(t)) return { phase: 'writing', label: 'Adding notes from the drawer', detail: '' };
    return { phase: 'writing', label: cap(t), detail: '' };
  }
  if (role === 'reader') {
    if (/could not review/i.test(t)) return { phase: 'idle', label: 'Could not read the report', detail: '' };
    return { phase: 'reviewing', label: 'Reading the report as a newcomer', detail: '' };
  }
  if (role === 'judge') {
    if (/accepted/i.test(t)) return { phase: 'judging', label: 'Accepting the report', detail: '' };
    if (/needs more work/i.test(t)) return { phase: 'judging', label: 'Sending the report back', detail: '' };
    return { phase: 'judging', label: 'Judging the report', detail: '' };
  }
  return { phase: 'reading', label: cap(t), detail: '' };
}

const LLM_FREE_RE = /^(reading (?!the )|no note from|following (up )?a lead|searching:)/i;

/**
 * Derives S.activity and S.generatingIds from one event. `log` must already contain the event (foldEvent ran first).
 * `generating` is the previous list of agent ids that wait on the model (an id, null or an array is accepted).
 * Returns { activity, generating (the first id or null), generatingIds }; the previous objects when nothing changed.
 */
export function nextActivity(prev, generating, ev, ctx, log) {
  const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
  const who = typeof ev.agent === 'string' ? ev.agent : null;
  const t = Date.parse(ev.ts);
  const ts = Number.isFinite(t) ? t : log.lastTs || 0;
  let act = prev;
  const prevIds = Array.isArray(generating) ? generating : generating ? [generating] : [];
  const gen = new Set(prevIds);
  const cur = (id) => (act[id] || { phase: 'idle', label: '', detail: '', since: ts, totals: blankTotals() });
  const set = (id, patch, totals) => {
    const c = cur(id);
    const phase = patch.phase || c.phase;
    const next = { phase, label: patch.label != null ? patch.label : c.label, detail: patch.detail != null ? patch.detail : c.detail, since: phase !== c.phase ? ts : c.since, totals: totals || c.totals };
    if (next.phase === c.phase && next.label === c.label && next.detail === c.detail && next.totals === c.totals && act[id]) return;
    if (act === prev) act = { ...prev };
    act[id] = next;
  };
  const bump = (id, key, n = 1) => set(id, {}, { ...cur(id).totals, [key]: cur(id).totals[key] + n });
  const role = who ? roleOf(ctx, who) : '';
  const stop = (id) => { if (id) gen.delete(id); };

  switch (ev.type) {
    case 'run.started': {
      act = freshActivity(ctx.agents, ts);
      for (const a of ctx.agents) act[a.id] = { ...act[a.id], label: 'Getting ready' };
      gen.clear();
      break;
    }
    case 'agent.status': {
      if (!who) break;
      const text = str(d.text, 200);
      set(who, statusActivity(role, text));
      if (ctx.mock || LLM_FREE_RE.test(text)) gen.delete(who);
      else gen.add(who);
      break;
    }
    case 'tool.called': {
      if (!who) break;
      const tool = str(d.tool, 40);
      const summary = str(d.summary, 300);
      if (tool === 'web_search') { set(who, { phase: 'searching', label: 'Searching the web', detail: clip(summary, 80) }); bump(who, 'searches'); }
      else if (tool === 'fetch_page') set(who, { phase: 'reading', label: 'Fetching a page', detail: hostOf(summary) });
      else if (tool === 'save_note') set(who, { phase: 'reading', label: 'Saving a note', detail: '' });
      stop(who);
      break;
    }
    case 'tool.result': {
      if (!who) break;
      if (str(d.tool, 40) === 'fetch_page' && d.ok !== false && !/^taking the next candidate/i.test(str(d.summary, 200))) bump(who, 'pages');
      stop(who);
      break;
    }
    case 'note.saved': { if (who) bump(who, 'notes'); stop(who); break; }
    case 'note.reviewed': {
      const id = who || 'skeptic';
      bump(id, 'reviewed');
      const rev = log.open[id];
      if (rev && rev.kind === 'review') set(id, { phase: 'reviewing', label: 'Reviewing notes', detail: rev.expected ? `${rev.items.length} of ${rev.expected}` : plural(rev.items.length, 'note') });
      stop(id);
      break;
    }
    case 'report.section': {
      if (who && d.cached !== true && typeof d.heading === 'string') bump(who, 'sections');
      break;
    }
    case 'report.updated': { if (who) set(who, { phase: 'writing', label: 'Saved a report draft', detail: Number.isInteger(d.version) ? 'version ' + d.version : '' }); stop(who); break; }
    case 'report.reviewed': {
      const id = who || 'reader';
      const n = Array.isArray(d.terms) ? d.terms.length : 0;
      set(id, { phase: 'reviewing', label: 'Listing terms to explain', detail: plural(n, 'term') }, { ...cur(id).totals, reviewed: cur(id).totals.reviewed + n });
      stop(id);
      break;
    }
    case 'judge.verdict': {
      const id = who || 'judge';
      set(id, { phase: 'idle', label: d.done ? 'Accepted the report' : 'Scored the report', detail: Number.isFinite(d.score) ? d.score + '/10' : '' }, { ...cur(id).totals, reviewed: cur(id).totals.reviewed + 1 });
      stop(id);
      break;
    }
    case 'round.started': {
      set('editor', { phase: 'idle', label: 'Handed out the questions', detail: '' });
      gen.clear();
      break;
    }
    case 'llm.usage': {
      // a skeptic review call finished but the batch is not answered yet (more calls may follow): still waiting on the model
      const rev = who ? log.open[who] : null;
      if (!(rev && rev.kind === 'review' && rev.expected && !rev.items.length)) stop(who);
      break;
    }
    case 'run.finished': {
      const reason = str(d.reason, 32) || 'done';
      const label = reason === 'done' ? 'Finished' : reason === 'stopped' ? 'Stopped' : reason === 'error' ? 'Stopped by an error' : 'Run ended';
      for (const a of ctx.agents) set(a.id, { phase: 'done', label, detail: '' });
      gen.clear();
      break;
    }
    default:
      break;
  }

  // sections written at the same time: the editor is waiting on the model for as long as one of them is open
  const secs = log.sections || [];
  if (!ctx.mock) for (const st of secs) gen.add(st.agent);
  if (secs.length >= 2) set(secs[0].agent, { phase: 'writing', label: `Writing ${secs.length} sections at once`, detail: secs.map((x) => x.heading).join(' · ') });
  else if (secs.length === 1 && ev.type === 'report.section.done') set(secs[0].agent, { phase: 'writing', label: 'Writing a section', detail: secs[0].heading });

  // the others: what are they waiting for, or are they done for this round
  if (ev.type !== 'run.started' && ev.type !== 'run.finished' && ev.type !== 'llm.usage') waitingLabels(ctx, log, who, cur, set);

  const ids = ctx.agents.map((a) => a.id).filter((id) => gen.has(id)).concat([...gen].filter((id) => !ctx.agents.some((a) => a.id === id)));
  const same = ids.length === prevIds.length && ids.every((id, i) => id === prevIds[i]);
  const out = same ? (Array.isArray(generating) ? generating : prevIds) : ids;
  return { activity: act, generating: out[0] || null, generatingIds: out };
}

const STAGE = { plan: 0, research: 1, review: 2, write: 3, read: 4, verdict: 5 };

/**
 * Labels of the agents that are not working at this moment, from the stage the round has reached:
 * what they are waiting for, in terms of the work (not "waiting for <whoever works now>", which was wrong for five agents at once),
 * or "Done for this round". The names of the agents they depend on go in `detail`, only when that is a single agent.
 */
function waitingLabels(ctx, log, actor, cur, set) {
  const r = log.rounds[log.rounds.length - 1];
  if (!r) return;
  let hi = -1;
  const done = new Set();
  for (const s of r.steps) {
    const i = STAGE[s.phase];
    if (i != null && i > hi) hi = i;
    if (!s.open && (s.kind === 'summary' || s.kind === 'said' || s.kind === 'review' || s.kind === 'readthrough' || s.kind === 'verdict')) done.add(s.agent);
  }
  const busy = new Set([...Object.values(log.open).filter((st) => st && st.open).map((st) => st.agent), ...log.sections.map((st) => st.agent)]);
  const nameOf = (id) => ((ctx.agents.find((a) => a.id === id) || {}).name) || id;
  for (const a of ctx.agents) {
    if (a.id === actor || busy.has(a.id) || cur(a.id).phase === 'done') continue;
    const others = [...busy].filter((id) => id !== a.id);
    const detail = others.length === 1 ? nameOf(others[0]) : '';
    const wait = (label) => set(a.id, { phase: 'waiting', label, detail });
    const finished = () => set(a.id, { phase: 'idle', label: 'Done for this round', detail: '' });
    switch (a.role || roleOf(ctx, a.id)) {
      case 'scout':
        if (done.has(a.id) || hi >= STAGE.review) finished(); else wait('Waiting for questions');
        break;
      case 'skeptic':
        if (hi <= STAGE.research) wait('Up next: review notes'); else if (hi >= STAGE.write || done.has(a.id)) finished();
        break;
      case 'editor':
        if (hi === STAGE.research || hi === STAGE.review) wait('Up next: write the report');
        else if (hi === STAGE.read) { if (busy.has('reader')) wait('Waiting for the read-through'); else finished(); }
        else if (hi >= STAGE.verdict) finished();
        break;
      case 'reader':
        if (hi < STAGE.read) wait('Up next: read-through'); else if (hi > STAGE.read || done.has(a.id)) finished();
        break;
      case 'judge':
        if (hi < STAGE.verdict) wait('Up next: verdict');
        break;
      default:
        break;
    }
  }
}

// ---------- describing steps ----------

const verdictCounts = (items) => {
  const c = { keep: 0, weak: 0, reject: 0 };
  for (const i of items) if (c[i.verdict] != null) c[i.verdict]++;
  return c;
};

export const researchCounts = (st) => ({
  searches: st.queries.length,
  read: st.pages.filter((p) => p.state === 'read').length,
  saved: st.pages.filter((p) => p.outcome === 'note').length,
  skipped: st.pages.filter((p) => p.outcome === 'skipped').length,
  failed: st.pages.filter((p) => p.state === 'failed').length,
});

/**
 * Words for a verdict outcome. o = { running, hasLater, reason }.
 * Never says "another round" for the last verdict of a run that ended.
 */
export function verdictOutcome(st, o) {
  if (st.done) return 'accepted';
  if (o.hasLater || (o.running && !o.reason)) return 'another round';
  switch (o.reason) {
    case 'max_rounds': return 'round limit reached';
    case 'max_time': return 'time limit reached';
    case 'stopped': return 'stopped';
    case 'error': return 'run ended with an error';
    default: return 'another round';
  }
}

/**
 * Title and chips of a step. o = { name(id), running, hasLater, reason }.
 * chip = { text, tone } with tone in gray | green | orange | red | blue | purple.
 */
export function describe(st, o) {
  const open = st.open;
  const chips = [];
  const chip = (text, tone = 'gray') => chips.push({ text, tone });
  let title = '';
  switch (st.kind) {
    case 'plan': {
      const n = st.questions.length;
      title = open || !n ? 'Planning the questions' : `Planned ${plural(n, 'question')}`;
      break;
    }
    case 'research':
    case 'lead': {
      const c = researchCounts(st);
      const subject = st.kind === 'lead' ? st.name : st.question || (st.lens ? `a ${lensLabel(st.lens).toLowerCase()} question` : 'the web');
      if (st.kind === 'lead') title = (open ? 'Following up a lead: ' : 'Followed a lead: ') + subject;
      else if (st.followup) title = (open ? 'Following up: ' : 'Followed up: ') + (st.question || subject);
      else title = st.question ? (open ? 'Researching: ' : 'Researched: ') + subject : (open ? 'Researching ' : 'Researched ') + subject;
      if (st.followup) chip(st.fromNoteId ? 'follow-up on ' + st.fromNoteId : 'follow-up', 'blue');
      if (st.lens) chip(lensLabel(st.lens));
      if (c.searches) chip(plural(c.searches, 'search', 'searches'));
      if (c.read) chip(plural(c.read, 'page') + ' read');
      if (c.saved) chip(plural(c.saved, 'note') + ' saved', 'green');
      else if (c.read && !open) chip('no notes saved');
      if (c.skipped) chip(c.skipped + NB + 'skipped');
      if (c.failed) chip(c.failed + NB + 'could not open', 'orange');
      break;
    }
    case 'summary':
      title = open ? 'Summing up what was found' : 'Summed up what was found';
      break;
    case 'review': {
      const n = st.items.length;
      if (!n && !open) { title = 'Nothing new to review'; break; }
      title = open ? `Reviewing ${st.expected ? plural(st.expected, 'note') : 'notes'}` : `Reviewed ${plural(n, 'note')}`;
      const c = verdictCounts(st.items);
      if (open && st.expected) chip(`${n} of ${st.expected}`, 'blue');
      if (c.keep) chip(c.keep + NB + 'kept', 'green');
      if (c.weak) chip(c.weak + NB + 'weak', 'orange');
      if (c.reject) chip(c.reject + NB + 'rejected', 'red');
      break;
    }
    case 'outline':
      title = open ? 'Outlining the report' : 'Outlined the report';
      if (st.sections) chip(plural(st.sections, 'section'));
      break;
    case 'section': {
      const rec = /^recommendation$/i.test(st.heading);
      if (rec) title = open ? 'Writing the recommendation' : 'Wrote the recommendation';
      else title = (st.cached ? 'Reused section: ' : open ? 'Writing section: ' : st.failed ? 'Could not write section: ' : 'Wrote section: ') + st.heading;
      if (st.noteIds.length) chip('from ' + plural(st.noteIds.length, 'note'));
      if (st.cached) chip('cached', 'blue');
      if (st.failed) chip('left as a placeholder', 'orange');
      break;
    }
    case 'draft':
      title = st.version ? `Saved report version ${st.version}` : 'Saved the report';
      if (st.chars != null) chip(fmtChars(st.chars) + NB + 'characters');
      if (st.dedup && st.dedup.removed) chip(plural(st.dedup.removed, 'repeated sentence') + ' removed', 'blue');
      break;
    case 'unused':
      if (st.failed) { title = 'Could not go through the drawer'; break; }
      title = st.picked.length ? `Went through the drawer: ${plural(st.picked.length, 'unused note')} picked` : 'Went through the drawer: nothing worth adding';
      chip(plural(st.uncited, 'note') + ' not used');
      if (st.picked.length) chip(`${st.placed}${NB}now in the report`, st.placed === st.picked.length ? 'green' : 'orange');
      break;
    case 'revise': {
      const n = st.headings.length;
      title = open ? 'Revising sections for clarity' : n ? `Revised ${plural(n, 'section')} for clarity` : 'Revised sections for clarity';
      break;
    }
    case 'readthrough': {
      if (st.failed) { title = 'Could not read the report through'; break; }
      title = open ? 'Reading the report as a newcomer' : 'Read through the report';
      if (!open) {
        chip(plural(st.terms.length, 'term') + ' explained');
        chip(plural(st.unclear.length, 'unclear passage'), st.unclear.length ? 'orange' : 'gray');
      }
      break;
    }
    case 'verdict': {
      if (open || st.score == null) { title = 'Judging the report'; break; }
      title = `Verdict ${st.score}/10 — ${verdictOutcome(st, o)}`;
      break;
    }
    case 'said':
      title = st.to && st.to !== 'all' ? 'Told ' + o.name(st.to) : 'Told the team';
      break;
    case 'human-context':
      title = 'You added context';
      break;
    case 'human-asked': {
      const n = st.items.length;
      title = `${o.name(st.agent)} asked you ${plural(n, 'question')}`;
      const c = { open: 0, answered: 0, skipped: 0 };
      for (const it of st.items) c[it.status]++;
      if (c.open) chip(`${c.open}${NB}waiting for you`, 'orange');
      if (c.answered) chip(`${c.answered}${NB}answered`, 'green');
      if (c.skipped) chip(`${c.skipped}${NB}skipped`);
      break;
    }
    case 'human-answer':
      title = 'You answered: “' + clip(st.answer, 90) + '”';
      break;
    case 'human-skip':
      title = 'You skipped a question';
      break;
    case 'human-comment':
      title = commentTitle(st);
      break;
    case 'human-resolved': {
      const who = o.name(st.agent);
      title = st.action === 'declined' ? `${who} did not act on your comment` : st.action === 'noted' ? `${who} noted your comment` : `${who} used your comment`;
      chip(ACTION_LABEL[st.action] || 'Noted', st.action === 'declined' ? 'gray' : 'blue');
      break;
    }
    case 'wait': {
      if (st.open) {
        title = 'The team is waiting for your answers';
        chip('continues by itself at ' + clockOf(st.until), 'blue');
      } else if (st.outcome === 'answered') title = 'You answered, so the team started';
      else if (st.outcome === 'skipped') title = 'You told the team to start';
      else if (st.outcome === 'timeout') title = 'No answer came, so the team went on with its own assumptions';
      else title = 'The team stopped waiting for you';
      break;
    }
    default:
      title = 'Worked';
  }
  return { title, chips };
}

const clockOf = (iso) => {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

/** "You flagged n012 as a weak source", "You asked the team to dig deeper into “Costs”", "You told the team something". */
export function commentTitle(st) {
  const t = st.target || { type: 'run' };
  const subject = t.type === 'note' ? t.id : t.type === 'section' ? '“' + clip(t.heading, 60) + '”' : '';
  if (!subject) return st.tag ? 'You told the team: ' + (TAG_LABEL[st.tag] || '').toLowerCase() : 'You told the team something';
  switch (st.tag) {
    case 'weak-source': return `You flagged ${subject} as a weak source`;
    case 'important': return `You marked ${subject} as important`;
    case 'disagree': return `You disagreed with ${subject}`;
    case 'dig-deeper': return `You asked the team to dig deeper into ${subject}`;
    default: return `You commented on ${subject}`;
  }
}

/** True when a step has details worth opening. */
export function isExpandable(st) {
  switch (st.kind) {
    case 'human-context': return st.facts.length > 0;
    case 'human-asked': return st.items.length > 0;
    case 'human-answer':
    case 'human-skip': return !!st.question;
    case 'human-resolved': return !!(st.effects && (st.effects.factId || st.effects.question || st.effects.noteId || st.effects.section));
    case 'plan': return st.questions.length > 0;
    case 'research':
    case 'lead': return st.queries.length > 0 || st.pages.length > 0 || st.notes.length > 0;
    case 'review': return st.items.length > 0;
    case 'section': return st.noteIds.length > 0;
    case 'revise': return st.headings.length > 0;
    case 'readthrough': return st.terms.length > 0 || st.unclear.length > 0;
    case 'verdict': return st.missing.length > 0;
    case 'unused': return st.picked.length > 0;
    case 'draft': return !!(st.dedup && st.dedup.sections.length);
    default: return false;
  }
}

/**
 * The strip of a round: [{id, label, state: 'done' | 'current' | 'halted' | 'todo'}]. o = { running, isLast, intake }.
 * With o.intake (round 1 of a run that gave the person a moment at the start) "Questions for you" stands in front of Plan.
 */
export function phaseStates(round, o) {
  const list = o.intake && round.n === 1 ? PHASES_INTAKE : PHASES;
  const index = Object.fromEntries(list.map((p, i) => [p.id, i]));
  let hi = -1;
  let anyOpen = false;
  for (const s of round.steps) {
    const i = index[s.phase];
    if (i != null && i > hi) hi = i;
  }
  for (const s of round.steps) if (s.open && index[s.phase] === hi) anyOpen = true;
  const live = o.running && o.isLast;
  return list.map((p, i) => {
    let state = 'todo';
    if (i < hi) state = 'done';
    else if (i === hi) {
      if (live) state = p.id === 'verdict' && round.score != null ? 'done' : 'current';
      else state = anyOpen || (o.isLast && round.score == null) ? 'halted' : 'done';
    }
    return { id: p.id, label: p.label, state };
  });
}
