// The person in the loop: pure state, no DOM. The run's event log is the only source of truth
// (human.* events, see docs/PROTOCOL.md); applyEvent in state.js calls foldHuman for every event.
//
//   S.desk   everything Your desk shows: { present, name, context, facts, questions, inputs, waiting, resumed, lastEvent }
//   S.human  the compact shape other views read (the office, the sidebar): deriveHuman(desk)
//              { name, questions: [{ id, by, question, status }], openCount,
//                inputs: [{ id, status, action? }], queuedCount,
//                waiting: { until (ISO string), reason } | null,
//                lastEvent: { type, at (epoch ms), by?, id? } | null }
//
// Wording lives here too (labels for the editor's actions and for the four quick tags), so the desk, the
// feed, the note panel and the report all say the same thing.

export const HUMAN_ID = 'human';
export const HUMAN_COLOR = '#30b0c7';

export const TAGS = ['weak-source', 'important', 'disagree', 'dig-deeper'];
export const TAG_LABEL = { 'weak-source': 'Weak source', important: 'Important', disagree: 'I disagree', 'dig-deeper': 'Dig deeper' };

/** What happened to a comment, in plain words. Never "triage", never "inputs". */
export const ACTION_LABEL = {
  context: 'Added to what we know about you',
  verify: 'Being checked by the scouts',
  question: 'Added as a new question',
  revise: 'The report will be revised',
  noted: 'Noted',
  declined: 'Declined',
};
export const QUEUED_LABEL = 'Queued — the editor reads it at the next checkpoint';

const str = (v, max = 600) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

export function newDesk() {
  return { present: false, name: 'You', context: '', facts: [], questions: [], inputs: [], waiting: null, resumed: null, lastEvent: null };
}

/** { type: 'note', id } | { type: 'section', heading } | { type: 'run' }; anything else is the run. */
export function normTarget(t) {
  if (isObj(t) && t.type === 'note' && typeof t.id === 'string' && t.id) return { type: 'note', id: str(t.id, 32) };
  if (isObj(t) && t.type === 'section' && typeof t.heading === 'string' && t.heading) return { type: 'section', heading: str(t.heading, 160) };
  return { type: 'run' };
}

export const sameTarget = (a, b) => a.type === b.type && (a.type === 'run' || (a.type === 'note' ? a.id === b.id : a.heading === b.heading));

const tagOf = (t) => (TAGS.includes(t) ? t : null);
const optionsOf = (o) => (Array.isArray(o) ? o.filter((x) => typeof x === 'string' && x.trim()).slice(0, 8).map((x) => str(x, 120)) : []);

export const isHumanEvent = (type) => typeof type === 'string' && type.startsWith('human.');

/**
 * Folds one event into the desk. Pure: returns a new desk when something changed, the same one otherwise.
 * ev = { type, ts, agent?, data }.
 */
export function foldHuman(desk, ev) {
  const d = isObj(ev.data) ? ev.data : {};
  const at = Date.parse(ev.ts);
  const when = Number.isFinite(at) ? at : 0;
  const last = (extra) => ({ type: ev.type, at: when, ...extra });
  switch (ev.type) {
    case 'run.started': {
      const hm = isObj(d.human) ? d.human : null;
      return { ...newDesk(), present: !!hm, name: hm && typeof hm.name === 'string' && hm.name.trim() ? str(hm.name, 40) : 'You' };
    }
    case 'run.finished':
      return desk.waiting ? { ...desk, waiting: null } : desk;
    case 'human.context': {
      const facts = (Array.isArray(d.facts) ? d.facts : []).filter((f) => isObj(f) && typeof f.id === 'string' && typeof f.text === 'string' && f.text.trim()).map((f) => ({ id: str(f.id, 32), text: str(f.text, 600), at: when }));
      const fresh = facts.filter((f) => !desk.facts.some((x) => x.id === f.id));
      if (!fresh.length) return desk;
      return { ...desk, present: true, facts: desk.facts.concat(fresh), lastEvent: last({ id: fresh[0].id }) };
    }
    case 'human.asked': {
      const id = str(d.id, 32);
      const question = str(d.question, 600).trim();
      if (!id || !question || desk.questions.some((q) => q.id === id)) return desk;
      const by = str(d.by || ev.agent, 32);
      const q = { id, by, round: Number.isInteger(d.round) ? d.round : 1, question, why: str(d.why, 600), assumption: str(d.assumption, 600), options: optionsOf(d.options), kind: d.kind === 'lookup' ? 'lookup' : 'you', status: 'open', answer: null, at: when };
      return { ...desk, present: true, questions: desk.questions.concat(q), lastEvent: last({ by, id }) };
    }
    case 'human.waiting': {
      const until = str(d.until, 40);
      if (!Number.isFinite(Date.parse(until))) return desk;
      return { ...desk, present: true, waiting: { until, reason: str(d.reason, 20) || 'intake' }, resumed: null, lastEvent: last() };
    }
    case 'human.resumed': {
      return { ...desk, present: true, waiting: null, resumed: { reason: ['answered', 'timeout', 'skipped'].includes(d.reason) ? d.reason : 'answered', at: when }, lastEvent: last() };
    }
    case 'human.carried': {
      // a continued run takes over what the old one knew: merge by id, never duplicate
      const c = deskFromRun({ facts: d.facts, questions: d.questions, inputs: d.inputs });
      const facts = desk.facts.concat(c.facts.filter((f) => !desk.facts.some((x) => x.id === f.id)));
      const questions = desk.questions.concat(c.questions.filter((q) => !desk.questions.some((x) => x.id === q.id)));
      const inputs = desk.inputs.concat(c.inputs.filter((x) => !desk.inputs.some((y) => y.id === x.id)));
      return { ...desk, present: true, facts, questions, inputs, lastEvent: last() };
    }
    case 'human.answered':
    case 'human.skipped': {
      const id = str(d.questionId, 32);
      const answered = ev.type === 'human.answered';
      const i = desk.questions.findIndex((q) => q.id === id);
      if (i < 0 || desk.questions[i].status !== 'open') return desk;
      const questions = desk.questions.slice();
      questions[i] = { ...questions[i], status: answered ? 'answered' : 'skipped', answer: answered ? str(d.answer, 2000) : null, answeredAt: when };
      // an answer becomes a fact the report may cite as [c001]
      const fid = str(d.factId, 32);
      const facts = answered && fid && typeof d.fact === 'string' && !desk.facts.some((f) => f.id === fid) ? desk.facts.concat({ id: fid, text: str(d.fact, 600), at: when }) : desk.facts;
      return { ...desk, present: true, questions, facts, lastEvent: last({ id }) };
    }
    case 'human.commented': {
      const id = str(d.id, 32);
      if (!id || desk.inputs.some((x) => x.id === id)) return desk;
      const input = { id, target: normTarget(d.target), tag: tagOf(d.tag), text: str(d.text, 2000), round: Number.isInteger(d.round) ? d.round : 1, status: 'queued', action: null, resolution: null, effect: d.effect === 'pinned' || d.effect === 'flagged' ? d.effect : null, at: when };
      return { ...desk, present: true, inputs: desk.inputs.concat(input), lastEvent: last({ id }) };
    }
    case 'human.resolved': {
      const id = str(d.inputId, 32);
      const i = desk.inputs.findIndex((x) => x.id === id);
      if (i < 0 || desk.inputs[i].status === 'resolved') return desk;
      const action = Object.keys(ACTION_LABEL).includes(d.action) ? d.action : 'noted';
      const e = isObj(d.effects) ? d.effects : {};
      const resolution = {
        action,
        by: str(d.by, 32) || 'editor',
        reply: str(d.reply, 1200),
        effects: { factId: str(e.factId, 32) || null, question: str(e.question, 600) || null, noteId: str(e.noteId, 32) || null, section: str(e.section, 160) || null },
        at: when,
      };
      const inputs = desk.inputs.slice();
      inputs[i] = { ...inputs[i], status: 'resolved', action, resolution };
      return { ...desk, present: true, inputs, lastEvent: last({ by: resolution.by, id }) };
    }
    default:
      return desk;
  }
}

/** The compact shape other views read (S.human). */
export function deriveHuman(desk) {
  const questions = desk.questions.map((q) => ({ id: q.id, by: q.by, question: q.question, status: q.status }));
  const inputs = desk.inputs.map((x) => (x.action ? { id: x.id, status: x.status, action: x.action } : { id: x.id, status: x.status }));
  return {
    name: desk.name,
    questions,
    openCount: questions.filter((q) => q.status === 'open').length,
    inputs,
    queuedCount: inputs.filter((x) => x.status === 'queued').length,
    waiting: desk.waiting ? { until: desk.waiting.until, reason: desk.waiting.reason } : null,
    lastEvent: desk.lastEvent ? { ...desk.lastEvent } : null,
  };
}

/** What the person has done to one note: tags they gave it, and whether it is pinned for them. */
export function noteMarks(desk, noteId) {
  const mine = desk.inputs.filter((x) => x.target.type === 'note' && x.target.id === noteId);
  const tags = [...new Set(mine.map((x) => x.tag).filter(Boolean))];
  const pinned = mine.some((x) => x.tag === 'important'); // the server pins at once; no event but the comment itself
  return { count: mine.length, tags, pinned };
}

export function inputsOn(desk, target) {
  return desk.inputs.filter((x) => sameTarget(x.target, target));
}

/** One sentence for the status of a comment: the label, or the queued line. */
export function statusLine(input) {
  return input.status === 'resolved' ? ACTION_LABEL[input.action] || 'Noted' : QUEUED_LABEL;
}

/** "continues by itself in 1:42"; null once the time is up. */
export function countdown(until, now = Date.now()) {
  const t = Date.parse(until);
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.ceil((t - now) / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/** The sentence of the attention banner above the tabs, or null when nobody waits for the person. */
export function bannerText(human, now = Date.now()) {
  if (!human.waiting) return null;
  const n = human.openCount;
  const left = countdown(human.waiting.until, now);
  const tail = left ? ' · continues by itself in ' + left : '';
  if (n > 0) return `The team has ${n} ${n === 1 ? 'question' : 'questions'} before it starts${tail}`;
  return 'The team gives you a moment to add context before it starts' + tail;
}

/** GET /api/runs/:id (or the payload of human.carried) -> a desk. Tolerant: anything malformed is dropped. */
export function deskFromRun(run) {
  const desk = newDesk();
  desk.present = !!(run.human || (run.facts && run.facts.length) || (run.questions && run.questions.length) || (run.inputs && run.inputs.length));
  desk.name = run.human && typeof run.human.name === 'string' ? run.human.name : 'You';
  desk.context = typeof run.context === 'string' ? run.context : '';
  desk.facts = (Array.isArray(run.facts) ? run.facts : []).filter((f) => f && typeof f.id === 'string').map((f) => ({ id: f.id, text: String(f.text || ''), at: 0 }));
  desk.questions = (Array.isArray(run.questions) ? run.questions : []).filter((q) => q && typeof q.id === 'string').map((q) => ({
    id: q.id, by: String(q.by || ''), round: q.round || 1, question: String(q.question || ''), why: String(q.why || ''), assumption: String(q.assumption || ''), kind: q.kind === 'lookup' ? 'lookup' : 'you',
    options: optionsOf(q.options), status: ['open', 'answered', 'skipped'].includes(q.status) ? q.status : 'open', answer: q.answer == null ? null : String(q.answer), at: 0,
  }));
  desk.inputs = (Array.isArray(run.inputs) ? run.inputs : []).filter((x) => x && typeof x.id === 'string').map((x) => {
    const res = isObj(x.resolution) ? x.resolution : null;
    const action = res && Object.keys(ACTION_LABEL).includes(res.action) ? res.action : null;
    const e = res && isObj(res.effects) ? res.effects : {};
    return {
      id: x.id, target: normTarget(x.target), tag: tagOf(x.tag), text: String(x.text || ''), round: x.round || 1, at: 0, effect: null,
      status: x.status === 'resolved' ? 'resolved' : 'queued', action,
      resolution: res ? { action: action || 'noted', by: String(res.by || 'editor'), reply: String(res.reply || ''), effects: { factId: e.factId || null, question: e.question || null, noteId: e.noteId || null, section: e.section || null }, at: 0 } : null,
    };
  });
  desk.waiting = run.waiting && typeof run.waiting.until === 'string' ? { until: run.waiting.until, reason: run.waiting.reason || 'intake' } : null;
  return desk;
}
