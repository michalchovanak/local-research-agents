// What the person has said to one run, shared by every view that shows or changes it: Your desk, the note panel
// and the report. The live view publishes the desk it folds from the event stream; the report reader (which has no
// stream) loads it from GET /api/runs/:id. Comments the person just sent show at once as "queued" until the
// server's own record of them arrives.
import { api } from './core.js';
import { newDesk, normTarget, deskFromRun } from './human-state.js';

const runs = new Map(); // runId -> { desk, status, live, names, pending: [{ input, base }] }
const listeners = new Set();
let localSeq = 0;

export function onHuman(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Listeners that belong to an element (a comment panel, the continue bar). They end when the element has left the page:
// checked on every human event and whenever another one is registered, so re-drawing a report many times cannot pile them up.
const owned = new Set();
const gone = (o) => !o.el.isConnected && (o.seen || Date.now() - o.born > 5000);
function sweep() { for (const o of [...owned]) if (gone(o)) o.off(); }
export function onHumanFor(el, fn) {
  sweep();
  const o = { el, seen: el.isConnected, born: Date.now(), off: () => { owned.delete(o); listeners.delete(run); } };
  const run = () => {
    if (el.isConnected) { o.seen = true; fn(); }
    else if (gone(o)) o.off();
  };
  owned.add(o);
  listeners.add(run);
  return o.off;
}
/** Tests: how many element-owned listeners are registered. */
export const ownedCount = () => owned.size;
const emit = () => { for (const fn of listeners) fn(); };

const entry = (runId) => {
  let e = runs.get(runId);
  if (!e) { e = { desk: newDesk(), status: 'idle', live: false, names: {}, pending: [] }; runs.set(runId, e); }
  return e;
};

/** The live view hands over the desk it folds from events. Authoritative: replaces what was loaded. */
export function publish(runId, desk, status, agents) {
  if (!runId) return;
  const e = entry(runId);
  if (Array.isArray(agents)) for (const a of agents) e.names[a.id] = a.name;
  if (e.desk === desk && e.status === status && e.live) return;
  e.desk = desk;
  e.status = status;
  e.live = true;
  settle(e);
  emit();
}

/** Drops the local "queued" copies the server has caught up with (same id, or more inputs than when they were sent). */
function settle(e) {
  e.pending = e.pending.filter((p) => !e.desk.inputs.some((x) => x.id === p.input.id) && e.desk.inputs.length <= p.base && Date.now() - p.at < 60000);
}

/** The desk as every view should draw it: the authoritative inputs plus the ones still on their way. */
export function viewOf(runId) {
  const e = runs.get(runId);
  if (!e) return { ...newDesk(), status: 'idle' };
  if (!e.pending.length) return e.desk;
  return { ...e.desk, inputs: e.desk.inputs.concat(e.pending.map((p) => p.input)) };
}

/** agent id -> name, for "Edith: ..." lines; the editor is "The editor" until the run says who it is. */
export function nameFor(runId) {
  const e = runs.get(runId);
  return (id) => (e && e.names[id]) || (id === 'editor' || !id ? 'The editor' : id[0].toUpperCase() + id.slice(1));
}

export const statusOf = (runId) => (runs.get(runId) ? runs.get(runId).status : 'idle');

/** Reads the run from the server (for views that have no event stream). */
export async function load(runId) {
  const e = entry(runId);
  if (e.live) return viewOf(runId);
  const run = await (await api('/runs/' + encodeURIComponent(runId))).json();
  e.status = run.status || 'idle';
  e.desk = fromServer(run);
  settle(e);
  emit();
  return viewOf(runId);
}

export const fromServer = deskFromRun;

// ---------- sending ----------

async function post(runId, body) {
  const res = await api(`/runs/${encodeURIComponent(runId)}/human`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try { return await res.json(); } catch { return {}; }
}

export const answer = (runId, questionId, text) => post(runId, { kind: 'answer', questionId, answer: text });
export const skip = (runId, questionId) => post(runId, { kind: 'skip', questionId });
export const startNow = (runId) => post(runId, { kind: 'continue' });

/** A comment on a note, a section of the report, or the run. tag is one of TAGS or null. Resolves with the new input. */
export async function comment(runId, target, tag, text) {
  const body = { kind: 'comment', target };
  if (tag) body.tag = tag;
  if (text && text.trim()) body.text = text.trim();
  const e = entry(runId);
  const res = await post(runId, body);
  const input = {
    id: typeof res.id === 'string' && res.id ? res.id : 'local-' + ++localSeq,
    target: normTarget(target), tag: tag || null, text: (text || '').trim(), round: res.round || 1, at: Date.now(), status: 'queued', action: null, resolution: null,
  };
  if (!e.desk.inputs.some((x) => x.id === input.id)) e.pending.push({ input, base: e.desk.inputs.length, at: Date.now() });
  emit();
  return input;
}

/** After a comment on a view without a stream, read the server's record of it. */
export async function refresh(runId) {
  const e = entry(runId);
  if (e.live) return;
  try { await load(runId); } catch { /* the local copy stays */ }
}

/**
 * POST /api/runs/:id/continue. Resolves { ok: true, id } when a continuation run started, or { ok: false, unavailable: true }
 * when the server cannot do it yet (501), else throws.
 */
export async function continueRun(runId) {
  try {
    const res = await api(`/runs/${encodeURIComponent(runId)}/continue`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    let j = {};
    try { j = await res.json(); } catch { /* no body */ }
    return { ok: true, id: typeof j.id === 'string' ? j.id : typeof j.runId === 'string' ? j.runId : null };
  } catch (e) {
    if (e.status === 501 || e.status === 404 || e.status === 405) return { ok: false, unavailable: true };
    throw e;
  }
}

export const queuedCount = (runId) => viewOf(runId).inputs.filter((x) => x.status === 'queued').length;
