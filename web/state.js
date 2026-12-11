// State + pure reducer for the woa world. Everything the UI shows about a run is
// derived from the event log through applyEvent(state, event). No DOM in here.
//
// Besides the flat `feed` lines, the reducer keeps two richer views of the run (see feed.js):
//   S.log        rounds of steps for the Feed tab. Mutated in place for speed: compare S.log.v, not the reference.
//   S.activity   { [agentId]: { phase, label, detail, since, totals } } what every agent is doing right now
//   S.generating     the first agent id currently waiting on the model, or null (kept for older readers)
//   S.generatingIds  every agent id currently waiting on the model (several at once when LRA_PARALLEL > 1), in team order

export const DEFAULT_AGENTS = [
  { id: 'scout-a', name: 'Ada', role: 'scout', color: '#5cc8ff' },
  { id: 'scout-b', name: 'Bruno', role: 'scout', color: '#7ee787' },
  { id: 'skeptic', name: 'Sol', role: 'skeptic', color: '#ff7b72' },
  { id: 'editor', name: 'Edith', role: 'editor', color: '#e3b341' },
  { id: 'reader', name: 'Nora', role: 'reader', color: '#f778ba' },
  { id: 'judge', name: 'Jude', role: 'judge', color: '#d2a8ff' },
];

import { newLog, foldEvent, freshActivity, nextActivity } from './feed.js';
import { newDesk, foldHuman, deriveHuman, isHumanEvent, noteMarks, HUMAN_ID, HUMAN_COLOR } from './human-state.js';

const PLACE_RE = /^(desk:[A-Za-z0-9_-]{1,32}|internet|drawer|table|board)$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const FALLBACK_COLOR = '#8b949e';

const str = (v, max = 600) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const num = (v, d = null) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function freshAgentStates(agents) {
  const m = {};
  for (const a of agents) m[a.id] = { place: 'desk:' + a.id, status: '', said: null };
  return m;
}

export function initialState() {
  const agents = DEFAULT_AGENTS.map((a) => ({ ...a }));
  return {
    runId: null,
    task: '',
    focus: null, // run.started.focus: { lens: 'more' | 'less' } or null
    status: 'idle', // idle | running | paused | finished
    pausedAt: null, // ts of run.paused while the run is paused
    pauseReason: null, // user | interrupted | model | shutdown
    pausedMs: 0, // time spent paused so far (not counted as elapsed)
    reason: null,
    message: null,
    mock: false,
    model: '',
    provider: '',
    maxRounds: 0,
    maxMinutes: 0,
    agents,
    agentStates: freshAgentStates(agents),
    round: 0,
    questions: [],
    followups: [], // follow-up questions the scouts added in the current round: { question, lens, agent, fromNoteId }
    score: null,
    scoreRound: null,
    noteOrder: [],
    notes: {},
    notesVersion: 0,
    reportVersion: 0,
    reportChars: 0,
    startedAt: null, // ts of run.started
    finishedAt: null, // ts of run.finished
    pagesRead: 0, // fetch_page calls so far
    review: null, // latest report.reviewed: { round, terms: [{term, explanation}], unclear: [] }
    usage: null, // llm.usage totals: { model, calls, promptTokens, completionTokens, ms, lastTps }
    desk: newDesk(), // everything Your desk shows (human-state.js)
    human: deriveHuman(newDesk()), // the compact shape the office and the sidebar read
    feed: [],
    log: newLog(),
    activity: freshActivity(agents),
    generating: null,
    generatingIds: [],
    lastSeq: 0,
  };
}

export function agentOf(state, id) {
  return state.agents.find((a) => a.id === id) || null;
}
export function nameOf(state, id) {
  if (id === HUMAN_ID) return state.human ? state.human.name : 'You';
  const a = agentOf(state, id);
  return a ? a.name : id ? String(id) : '';
}
export function colorOf(state, id) {
  if (id === HUMAN_ID) return HUMAN_COLOR;
  const a = agentOf(state, id);
  return a ? a.color : FALLBACK_COLOR;
}

function ensureAgent(s, id) {
  if (!id || s.agentStates[id]) return;
  s.agents = s.agents.concat({ id, name: id, role: 'agent', color: FALLBACK_COLOR });
  s.activity = { ...s.activity, [id]: freshActivity([{ id }], s.lastSeq)[id] };
  s.agentStates = { ...s.agentStates, [id]: { place: 'desk:' + id, status: '', said: null } };
}

function patchAgent(s, id, patch) {
  ensureAgent(s, id);
  s.agentStates = { ...s.agentStates, [id]: { ...s.agentStates[id], ...patch } };
}

function placeLabel(s, place) {
  if (place.startsWith('desk:')) {
    const id = place.slice(5);
    return 'desk of ' + nameOf(s, id);
  }
  return place;
}

// Nothing on the page reads this list any more (the Feed tab is built from `log`, see feed.js); it is kept short so that
// replaying a long run does not copy an ever longer array on every event.
const FEED_KEEP = 100;
function pushFeed(s, ev, text, detail) {
  s.feed = (s.feed.length >= FEED_KEEP ? s.feed.slice(1 - FEED_KEEP) : s.feed).concat({
    seq: ev.seq,
    ts: str(ev.ts, 40),
    agent: typeof ev.agent === 'string' ? ev.agent : null,
    type: ev.type,
    text,
    detail: detail || null,
  });
}

/**
 * Pure: returns a new state, or the same object if the event was a duplicate.
 * Unknown event types advance lastSeq but change nothing else.
 */
export function applyEvent(state, ev) {
  const next = reduce(state, ev);
  if (next === state || !ev || typeof ev.type !== 'string') return next;
  // the work log and the team activity (feed.js); the fold only reads what the reducer settled
  const ctx = { round: next.round, agents: next.agents, mock: next.mock };
  if (ev.type === 'run.started') { next.log = newLog(); next.activity = freshActivity(next.agents); next.generating = null; next.generatingIds = []; }
  foldEvent(next.log, ev, ctx);
  const a = nextActivity(next.activity, next.generatingIds, ev, ctx, next.log);
  next.activity = a.activity;
  next.generating = a.generating;
  next.generatingIds = a.generatingIds;
  return next;
}

function reduce(state, ev) {
  if (!ev || typeof ev !== 'object' || !Number.isInteger(ev.seq) || ev.seq <= state.lastSeq) return state;
  const s = { ...state, lastSeq: ev.seq };
  const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
  const who = typeof ev.agent === 'string' ? ev.agent : null;

  if (isHumanEvent(ev.type) || ev.type === 'run.started' || ev.type === 'run.finished') {
    const desk = foldHuman(s.desk, ev);
    if (desk !== s.desk) {
      s.desk = desk;
      s.human = deriveHuman(desk);
      // a comment on a note changes how the drawer shows that note
      if ((ev.type === 'human.commented' || ev.type === 'human.resolved') && desk.inputs.some((x) => x.target.type === 'note')) s.notesVersion = state.notesVersion + 1;
    }
    if (isHumanEvent(ev.type)) return desk === state.desk ? s : humanFeed(s, ev);
  }

  switch (ev.type) {
    case 'run.started': {
      let agents = Array.isArray(d.agents)
        ? d.agents
            .filter((a) => a && typeof a.id === 'string' && a.id)
            .map((a) => ({
              id: str(a.id, 32),
              name: str(a.name || a.id, 24),
              role: str(a.role, 24),
              color: COLOR_RE.test(a.color) ? a.color : FALLBACK_COLOR,
            }))
        : [];
      if (!agents.length) agents = DEFAULT_AGENTS.map((a) => ({ ...a }));
      s.agents = agents;
      s.agentStates = freshAgentStates(agents);
      s.task = str(d.task, 2000);
      s.focus = d.focus && typeof d.focus === 'object' && !Array.isArray(d.focus) ? d.focus : null;
      s.status = 'running';
      s.reason = null;
      s.message = null;
      s.mock = !!d.mock;
      s.model = str(d.model, 120);
      s.provider = str(d.provider, 20);
      s.maxRounds = num(d.maxRounds, 0);
      s.maxMinutes = num(d.maxMinutes, 0);
      s.round = 0;
      s.questions = [];
      s.followups = [];
      s.score = null;
      s.scoreRound = null;
      s.review = null;
      s.usage = null;
      s.startedAt = str(ev.ts, 40) || null;
      s.finishedAt = null;
      s.pagesRead = 0;
      pushFeed(s, ev, 'Run started' + (s.mock ? ' (mock)' : s.model ? ' (' + s.model + ')' : ''), s.task);
      break;
    }
    case 'round.started': {
      s.round = num(d.round, s.round + 1);
      s.questions = Array.isArray(d.questions) ? d.questions.map((q) => str(q, 300)).slice(0, 12) : [];
      s.followups = [];
      pushFeed(s, ev, 'Round ' + s.round + ' begins with ' + s.questions.length + ' question' + (s.questions.length === 1 ? '' : 's'), s.questions);
      break;
    }
    case 'followup.asked': {
      const question = str(d.question, 300).trim();
      if (!question) return s;
      const f = { question, lens: str(d.lens, 32) || null, agent: who, fromNoteId: str(d.fromNoteId, 32) || null };
      s.followups = (state.followups || []).concat(f).slice(-12);
      pushFeed(s, ev, 'follows up' + (f.fromNoteId ? ' on ' + f.fromNoteId : '') + ': ' + question);
      break;
    }
    case 'notes.unused': {
      const picked = Array.isArray(d.picked) ? d.picked.filter((x) => x && typeof x === 'object' && typeof x.noteId === 'string').slice(0, 5) : [];
      const placed = num(d.placed, 0);
      const text = d.failed === true
        ? 'could not go through the drawer'
        : 'looked through ' + num(d.uncited, 0) + ' unused note' + (num(d.uncited, 0) === 1 ? '' : 's') + ': ' + picked.length + ' picked, ' + placed + ' now in the report';
      pushFeed(s, ev, text, picked.length ? picked.map((x) => str(x.noteId, 32) + ' → ' + (x.isNew ? 'new section: ' : '') + str(x.section, 100) + (x.reason ? ' (' + str(x.reason, 160) + ')' : '')) : null);
      break;
    }
    case 'report.deduped': {
      const removed = num(d.removed, 0);
      if (removed <= 0) return s;
      const secs = Array.isArray(d.sections) ? d.sections.filter((x) => x && typeof x.heading === 'string').slice(0, 10) : [];
      pushFeed(s, ev, 'removed ' + removed + ' repeated sentence' + (removed === 1 ? '' : 's'), secs.map((x) => str(x.heading, 100) + ': ' + num(x.removed, 0)));
      break;
    }
    case 'agent.moved': {
      const to = typeof d.to === 'string' && PLACE_RE.test(d.to) ? d.to : null;
      if (!who || !to) return s;
      patchAgent(s, who, { place: to });
      pushFeed(s, ev, 'walks to ' + placeLabel(s, to));
      break;
    }
    case 'agent.status': {
      if (!who) return s;
      const text = str(d.text, 120);
      patchAgent(s, who, { status: text });
      pushFeed(s, ev, text);
      break;
    }
    case 'agent.said': {
      if (!who) return s;
      const text = str(d.text, 2000);
      const to = str(d.to, 32) || 'all';
      patchAgent(s, who, { said: { text, to, seq: ev.seq } });
      pushFeed(s, ev, (to !== 'all' ? 'to ' + nameOf(s, to) + ': ' : '') + '“' + text + '”');
      break;
    }
    case 'tool.called': {
      if (!who) return s;
      const tool = str(d.tool, 40);
      const summary = str(d.summary, 300);
      patchAgent(s, who, { status: tool + ': ' + summary });
      if (tool === 'fetch_page') s.pagesRead = state.pagesRead + 1;
      pushFeed(s, ev, 'calls ' + tool + ' → ' + summary);
      break;
    }
    case 'tool.result': {
      if (!who) return s;
      pushFeed(s, ev, str(d.tool, 40) + (d.ok ? ' ok' : ' failed') + ' — ' + str(d.summary, 300));
      break;
    }
    case 'note.saved': {
      const id = str(d.noteId, 32);
      if (!id) return s;
      const existing = s.notes[id];
      s.notes = {
        ...s.notes,
        [id]: {
          noteId: id,
          title: str(d.title, 200) || id,
          url: str(d.url, 2000),
          summary: str(d.summary, 1000),
          vendorClaim: d.vendorClaim === true,
          lens: str(d.lens, 32) || null,
          sourceType: str(d.sourceType, 32) || null,
          published: str(d.published, 16) || null,
          quoteVerified: typeof d.quoteVerified === 'boolean' ? d.quoteVerified : null,
          followupOf: str(d.followupOf, 32) || null,
          by: who,
          round: s.round,
          verdict: existing ? existing.verdict : null,
          reason: existing ? existing.reason : null,
        },
      };
      if (!existing) s.noteOrder = s.noteOrder.concat(id);
      s.notesVersion = state.notesVersion + 1;
      pushFeed(s, ev, 'saved note ' + id + ': ' + s.notes[id].title, d.summary ? str(d.summary, 300) : null);
      break;
    }
    case 'note.reviewed': {
      const id = str(d.noteId, 32);
      const verdict = ['keep', 'weak', 'reject'].includes(d.verdict) ? d.verdict : null;
      if (!id || !verdict) return s;
      const n = s.notes[id];
      if (n) {
        s.notes = { ...s.notes, [id]: { ...n, verdict, reason: str(d.reason, 600) } };
        s.notesVersion = state.notesVersion + 1;
      }
      pushFeed(s, ev, 'reviewed ' + id + ': ' + verdict, str(d.reason, 300) || null);
      break;
    }
    case 'report.updated': {
      s.reportVersion = num(d.version, s.reportVersion + 1);
      s.reportChars = num(d.chars, 0);
      pushFeed(s, ev, 'updated the report (v' + s.reportVersion + ', ' + s.reportChars + ' chars)');
      break;
    }
    case 'report.section': {
      const heading = str(d.heading, 120);
      if (!heading) return s;
      pushFeed(s, ev, (d.cached === true ? 'reuses section: ' : 'writes section: ') + heading);
      break;
    }
    case 'report.reviewed': {
      const terms = (Array.isArray(d.terms) ? d.terms : [])
        .filter((t) => t && typeof t === 'object' && typeof t.term === 'string' && t.term)
        .slice(0, 20)
        .map((t) => ({ term: str(t.term, 80), explanation: str(t.explanation, 400) }));
      const unclear = (Array.isArray(d.unclear) ? d.unclear : []).filter((u) => typeof u === 'string' && u).slice(0, 10).map((u) => str(u, 300));
      s.review = { round: num(d.round, s.round), terms, unclear };
      pushFeed(
        s,
        ev,
        'read the report as a newcomer: ' + terms.length + ' term' + (terms.length === 1 ? '' : 's') + ' to explain, ' + unclear.length + ' unclear passage' + (unclear.length === 1 ? '' : 's'),
        [...terms.map((t) => t.term + ': ' + t.explanation), ...unclear.map((u) => 'unclear: ' + u)].slice(0, 20),
      );
      break;
    }
    case 'judge.verdict': {
      s.score = num(d.score, null);
      s.scoreRound = num(d.round, s.round);
      const missing = Array.isArray(d.missing) ? d.missing.map((m) => str(m, 300)) : [];
      pushFeed(
        s,
        ev,
        'scores the report ' + s.score + '/10' + (d.done ? ' — accepted' : ' — not yet'),
        missing.length ? missing.map((m) => 'missing: ' + m) : null,
      );
      break;
    }
    case 'llm.usage': {
      // aggregated only; deliberately no feed line
      const completion = num(d.completionTokens, 0);
      const ms = num(d.ms, 0);
      if (completion <= 0 || ms <= 0) return s;
      const u = s.usage || { model: '', calls: 0, promptTokens: 0, completionTokens: 0, ms: 0, lastTps: null };
      s.usage = {
        model: str(d.model, 120) || u.model,
        calls: u.calls + 1,
        promptTokens: u.promptTokens + Math.max(0, num(d.promptTokens, 0)),
        completionTokens: u.completionTokens + completion,
        ms: u.ms + ms,
        lastTps: num(d.tokensPerSec, completion / (ms / 1000)),
        ...(Math.max(u.peakConcurrent || 1, num(d.concurrent, 1)) > 1 ? { peakConcurrent: Math.max(u.peakConcurrent || 1, num(d.concurrent, 1)) } : {}),
      };
      break;
    }
    case 'run.paused': {
      s.status = 'paused';
      s.pausedAt = str(ev.ts, 40) || null;
      s.pauseReason = str(d.reason, 32) || 'user';
      s.message = d.message ? str(d.message, 300) : null;
      for (const a of s.agents) patchAgent(s, a.id, { status: '' });
      pushFeed(s, ev, 'Paused', s.message);
      break;
    }
    case 'run.resumed': {
      const from = Date.parse(s.pausedAt);
      const to = Date.parse(ev.ts);
      if (Number.isFinite(from) && Number.isFinite(to)) s.pausedMs += Math.max(0, to - from);
      s.status = 'running';
      s.pausedAt = null;
      s.pauseReason = null;
      s.message = null;
      pushFeed(s, ev, 'Resumed', null);
      break;
    }
    case 'run.finished': {
      if (s.status === 'paused') { // stopped while it was paused
        const from = Date.parse(s.pausedAt);
        const to = Date.parse(ev.ts);
        if (Number.isFinite(from) && Number.isFinite(to)) s.pausedMs += Math.max(0, to - from);
        s.pausedAt = null;
      }
      s.status = 'finished';
      s.finishedAt = str(ev.ts, 40) || null;
      s.reason = str(d.reason, 32) || 'done';
      s.message = d.message ? str(d.message, 300) : null;
      pushFeed(s, ev, 'Run finished: ' + s.reason, s.message);
      break;
    }
    default:
      return s; // unknown type: ignored
  }
  return s;
}

function humanFeed(s, ev) {
  const d = ev.data && typeof ev.data === 'object' ? ev.data : {};
  const text = ({
    'human.context': 'You added context',
    'human.asked': (nameOf(s, d.by || ev.agent) || 'The team') + ' asked you: ' + str(d.question, 200),
    'human.waiting': 'Waiting for you',
    'human.resumed': 'The team went on',
    'human.answered': 'You answered: ' + str(d.answer, 200),
    'human.skipped': 'You skipped a question',
    'human.commented': 'You commented' + (d.text ? ': ' + str(d.text, 200) : ''),
    'human.resolved': 'The editor replied: ' + str(d.reply, 200),
  })[ev.type];
  if (text) pushFeed(s, ev, text);
  return s;
}

/** The marks the person put on a note, for the drawer: { count, tags, pinned }. */
export const marksOf = (state, noteId) => noteMarks(state.desk, noteId);

/** Compact speed line for the header, or '' when the run has no usage data. */
export function speedLine(usage) {
  if (!usage || usage.calls <= 0 || usage.ms <= 0) return '';
  const avg = usage.completionTokens / (usage.ms / 1000);
  const total = usage.promptTokens + usage.completionTokens;
  const tokens = total >= 1000 ? (total >= 10000 ? Math.round(total / 1000) : (total / 1000).toFixed(1)) + 'k' : String(total);
  const parts = [];
  if (usage.model) parts.push(usage.model);
  parts.push(avg.toFixed(1) + ' tok/s avg' + (usage.peakConcurrent > 1 ? ' per request' : ''));
  if (usage.lastTps != null) parts.push('last ' + usage.lastTps.toFixed(1));
  parts.push(tokens + ' tokens');
  return parts.join(' · ');
}

export const SPEED_TITLE = 'Output tokens divided by total call time, including the time the model spends reading the prompt. Counted per request: when several requests share the model at once, each one is slower than it would be alone, but together they produce more.';
