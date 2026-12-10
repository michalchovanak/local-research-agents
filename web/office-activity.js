// What is each agent doing right now? Reads state.activity[id] (phase, label, detail, since,
// totals) when the reducer provides it and derives a best guess from the older fields
// (agentStates status/place) otherwise, so the office never depends on the new fields.

export const PHASES = ['idle', 'planning', 'searching', 'reading', 'writing', 'reviewing', 'judging', 'waiting', 'done'];
const PHASE_SET = new Set(PHASES);
const BUSY = new Set(['planning', 'searching', 'reading', 'writing', 'reviewing', 'judging']);
export const isBusy = (p) => BUSY.has(p);

const WORD = {
  idle: 'idle', planning: 'planning', searching: 'searching', reading: 'reading', writing: 'writing',
  reviewing: 'reviewing', judging: 'judging', waiting: 'waiting', done: 'done',
};

function derivePhase(state, a) {
  if (state.status === 'finished') return 'done';
  if (state.status !== 'running') return 'idle';
  const st = state.agentStates[a.id] || {};
  const s = String(st.status || '').toLowerCase();
  const place = st.place || '';
  if (/^wait|waiting/.test(s)) return 'waiting';
  if (/web_search|search/.test(s)) return 'searching';
  if (/fetch_page|read|page|extract/.test(s)) return 'reading';
  if (/review|stamp|verdict on/.test(s)) return 'reviewing';
  if (/scor|judg/.test(s)) return 'judging';
  if (/writ|section|report|draft|polish|revis/.test(s)) return 'writing';
  if (/plan|question|split|break/.test(s)) return 'planning';
  if (/save_note|filing|note/.test(s)) return 'reading';
  if (place === 'internet') return a.role === 'scout' ? 'searching' : 'reading';
  if (a.role === 'skeptic' && place === 'table') return 'reviewing';
  if (a.role === 'judge' && place !== 'desk:' + a.id) return 'judging';
  return s ? 'planning' : 'idle';
}

function parseSince(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === 'string' && v) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}

const ZERO = { notes: 0, pages: 0, searches: 0, sections: 0, reviewed: 0 };

/** Always returns { phase, label, detail, since (ms|null), totals, derived }. `override` is the debug hook. */
export function getActivity(state, a, override) {
  const raw = (override && override[a.id]) || (state.activity && state.activity[a.id]) || null;
  const st = state.agentStates[a.id] || {};
  let phase, label, detail, since, totals, derived = false;
  if (raw && typeof raw === 'object') {
    phase = PHASE_SET.has(raw.phase) ? raw.phase : 'idle';
    label = typeof raw.label === 'string' ? raw.label : '';
    detail = typeof raw.detail === 'string' ? raw.detail : '';
    since = parseSince(raw.since);
    totals = { ...ZERO, ...(raw.totals && typeof raw.totals === 'object' ? raw.totals : {}) };
    // "Done for this round" only when it is true: before the first round nobody is done (the scouts
    // wait for the questions), and the skeptic is not done while no note of this round has a verdict yet
    if (state.status === 'running' && /^done for this round$/i.test(label)) {
      const roundNotes = (state.noteOrder || []).map((id) => state.notes[id]).filter((n) => n && n.round === state.round);
      if (!state.round) { phase = 'waiting'; label = a.role === 'scout' ? 'Waiting for questions' : 'Getting ready'; detail = ''; }
      else if (a.role === 'skeptic' && !roundNotes.some((n) => n.verdict)) { phase = 'waiting'; label = 'Up next: review notes'; detail = ''; }
      else if (a.role === 'scout' && !roundNotes.some((n) => n.by === a.id || n.verdict)) { phase = 'waiting'; label = 'Waiting for questions'; detail = ''; }
    }
  } else {
    derived = true;
    phase = derivePhase(state, a);
    const s = String(st.status || '');
    const m = /^([a-z_]+):\s*(.*)$/i.exec(s);
    label = m ? (m[1] === 'web_search' ? 'searching' : m[1] === 'fetch_page' ? 'reading' : m[1] === 'save_note' ? 'saving note' : m[1]) : s;
    detail = m ? m[2] : '';
    since = null;
    let notes = 0, reviewed = 0;
    for (const id of state.noteOrder || []) {
      const n = state.notes[id];
      if (!n) continue;
      if (n.by === a.id) notes++;
    }
    if (a.role === 'skeptic') for (const id of state.noteOrder || []) if (state.notes[id] && state.notes[id].verdict) reviewed++;
    totals = { ...ZERO, notes, reviewed, pages: a.role === 'scout' ? 0 : 0 };
  }
  return { phase, label, detail, since, totals, derived };
}

const hostRe = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9][a-z0-9.-]*\.[a-z]{2,})(?:[/?#:].*)?$/i;
export function hostOrText(s) {
  const t = String(s || '').trim();
  const m = !/\s/.test(t) && hostRe.exec(t);
  return m ? m[1].toLowerCase() : t;
}

/** One short line for the name plate: "reading mckinsey.com", "waiting for the report". */
export function plateText(act) {
  const label = (act.label || '').trim();
  const detail = hostOrText(act.detail);
  let t;
  if (label && detail) t = detail.toLowerCase().startsWith(label.toLowerCase()) ? detail : label + ' ' + detail;
  else t = label || detail || WORD[act.phase] || '';
  return t.replace(/\s+/g, ' ').trim();
}

/** Who is this agent waiting for? An agent id or null. */
export function waitTarget(state, a, act) {
  const text = (act.label + ' ' + act.detail).toLowerCase();
  for (const o of state.agents) {
    if (o.id === a.id) continue;
    const nm = String(o.name || '').toLowerCase();
    if (text.includes(o.id.toLowerCase()) || (nm.length > 2 && new RegExp('\\b' + nm.replace(/[^a-z0-9]/g, '') + '\\b').test(text))) return o.id;
  }
  const byRole = (role) => { const o = state.agents.find((x) => x.role === role && x.id !== a.id); return o ? o.id : null; };
  let t = null;
  if (/report|section|draft|plan|question|board/.test(text)) t = byRole('editor');
  else if (/review|skeptic|keep|weak|reject/.test(text)) t = byRole('skeptic');
  else if (/score|judge|verdict/.test(text)) t = byRole('judge');
  else if (/reader|clarity|newcomer/.test(text)) t = byRole('reader');
  else if (/note|search|source|page|finding|scout/.test(text)) t = byRole('scout');
  if (t) return t;
  if (state.generating && state.generating !== a.id) return state.generating;
  return null;
}

export function fmtElapsed(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + String(s % 60).padStart(2, '0') + 's';
  return Math.floor(m / 60) + 'h ' + String(m % 60).padStart(2, '0') + 'm';
}

/** Summary lines of the totals, only the numbers that mean something for the role. */
export function totalsLine(role, t) {
  const parts = [];
  if (role === 'scout') parts.push(t.searches + ' searches', t.pages + ' pages', t.notes + ' notes');
  else if (role === 'skeptic') parts.push(t.reviewed + ' reviewed');
  else if (role === 'editor') parts.push(t.sections + ' sections', t.notes ? t.notes + ' notes' : '');
  else parts.push(t.notes || t.pages || t.reviewed || t.sections ? [t.notes && t.notes + ' notes', t.pages && t.pages + ' pages', t.sections && t.sections + ' sections', t.reviewed && t.reviewed + ' reviewed'].filter(Boolean).join(' ') : '');
  return parts.filter(Boolean).join('  ');
}
