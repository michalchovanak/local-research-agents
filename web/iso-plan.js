// Where everybody in the office belongs right now, derived from the run state only (no
// animation state): the same state always gives the same picture, so replaying a finished run
// or joining one mid-way puts everyone in the right place at once. Pure: no DOM, testable in node.
import { DESKS, SPOTS, visitSpot } from './iso-room.js';
import { getActivity, isBusy } from './office-activity.js';

export const DESIGNS = ['scoutA', 'scoutB', 'skeptic', 'editor', 'reader', 'judge'];
const BY_ID = { 'scout-a': 'scoutA', 'scout-b': 'scoutB', skeptic: 'skeptic', editor: 'editor', reader: 'reader', judge: 'judge' };

/** agent id -> character design (and so desk). Known ids first, then roles, then whatever is left. */
export function assignDesigns(agents) {
  const out = {};
  const used = new Set();
  for (const a of agents) { const d = BY_ID[a.id]; if (d && !used.has(d)) { out[a.id] = d; used.add(d); } }
  for (const a of agents) {
    if (out[a.id]) continue;
    const role = String(a.role || '');
    const cand = role === 'scout' ? ['scoutA', 'scoutB'] : DESIGNS.includes(role) ? [role] : [];
    const d = cand.find((c) => !used.has(c));
    if (d) { out[a.id] = d; used.add(d); }
  }
  for (const a of agents) {
    if (out[a.id]) continue;
    const d = DESIGNS.find((c) => !used.has(c));
    if (d) { out[a.id] = d; used.add(d); } else out[a.id] = null; // more agents than desks: they stand
  }
  return out;
}

export const deskOf = (design) => DESKS.find((d) => d.id === design) || null;

/** the five steps of a round on the board: 0 plan, 1 search, 2 review, 3 write, 4 judge, 5 finished; -1 nothing yet */
export function newFold() { return { phase: -1, verdict: null, drawerCheck: {} }; }

/** Folds one event into the office's own small view of the run (used for live and backlog events alike). */
export function foldOffice(f, ev) {
  const d = ev && ev.data && typeof ev.data === 'object' ? ev.data : {};
  const who = typeof ev.agent === 'string' ? ev.agent : null;
  switch (ev && ev.type) {
    case 'run.started': f.phase = 0; f.verdict = null; f.drawerCheck = {}; break;
    case 'round.started': f.phase = 1; if (f.verdict) f.verdict = { ...f.verdict, stale: true }; break;
    case 'agent.moved': {
      const to = d.to;
      if (who === 'editor' && to === 'board' && (f.phase === 4 || f.phase < 0)) f.phase = 0;
      else if (who === 'skeptic' && to === 'table' && f.phase >= 0 && f.phase < 2) f.phase = 2;
      else if (who === 'editor' && to === 'desk:editor' && f.phase >= 1 && f.phase < 3) f.phase = 3;
      else if (who === 'judge' && to === 'desk:judge' && f.phase >= 0 && f.phase < 4) f.phase = 4;
      break;
    }
    case 'agent.status': {
      const text = String(d.text || '');
      if (who) {
        if (/drawer/i.test(text) && /check|unused|look/i.test(text)) f.drawerCheck = { ...f.drawerCheck, [who]: true };
        else if (f.drawerCheck[who]) { const c = { ...f.drawerCheck }; delete c[who]; f.drawerCheck = c; }
      }
      if (who === 'judge' && /judg/i.test(text) && f.phase >= 0 && f.phase < 4) f.phase = 4;
      break;
    }
    case 'note.reviewed': if (f.phase >= 0 && f.phase < 2) f.phase = 2; break;
    case 'report.section': if (f.phase >= 1 && f.phase < 3) f.phase = 3; break;
    case 'notes.unused': { if (who && f.drawerCheck[who]) { const c = { ...f.drawerCheck }; delete c[who]; f.drawerCheck = c; } break; }
    case 'judge.verdict': f.phase = 4; f.verdict = { score: typeof d.score === 'number' ? d.score : null, done: d.done === true, stale: false }; break;
    case 'run.finished': f.phase = 5; f.drawerCheck = {}; break;
    default: break;
  }
  return f;
}

const SCREEN = { searching: 'search', reading: 'read', writing: 'write', planning: 'plan', reviewing: 'review', judging: 'judge', waiting: 'idle', done: 'idle' };

/**
 * Targets for every agent: { id, design, x, y, dir, seated, pose, screen, place, act }.
 * pose names are the character poses without the frame digit (sit, sitIdle, stand, idle, file, inspect, talk, page).
 * opts.speaking: Set of agent ids that spoke a moment ago (a gesture at the table).
 */
export function planTargets(state, fold, designs, opts = {}) {
  const running = state.status === 'running';
  const out = {};
  const groups = new Map();
  const placeOf = (a) => {
    if (fold && fold.drawerCheck && fold.drawerCheck[a.id] && running) return 'drawer';
    const p = (state.agentStates[a.id] && state.agentStates[a.id].place) || 'desk:' + a.id;
    if (!running) return 'desk:' + a.id; // a finished or idle run: everybody back at their desk
    return p;
  };
  for (const a of state.agents) {
    let p = placeOf(a);
    if (p === 'internet') p = 'desk:' + a.id;
    if (p.startsWith('desk:')) {
      const owner = p.slice(5);
      if (owner === a.id && !designs[a.id]) p = 'table';
      else if (owner !== a.id && !(designs[owner] && deskOf(designs[owner]))) p = 'desk:' + a.id;
    }
    if (p.startsWith('desk:') && p.slice(5) === a.id && !deskOf(designs[a.id])) p = 'table';
    if (!groups.has(p)) groups.set(p, []);
    groups.get(p).push(a);
  }
  for (const [place, list] of groups) {
    list.forEach((a, k) => {
      const act = getActivity(state, a);
      const busy = running && isBusy(act.phase);
      const t = { id: a.id, design: designs[a.id], place, act, seated: false, x: 0, y: 0, dir: 'SW', pose: 'idle', screen: 'off' };
      if (place === 'desk:' + a.id) {
        const d = deskOf(designs[a.id]);
        t.x = d.seat.x; t.y = d.seat.y; t.dir = d.seat.dir; t.seated = true;
        t.pose = busy ? 'sit' : 'sitIdle';
        t.screen = running ? SCREEN[act.phase] || 'idle' : state.status === 'finished' ? 'idle' : 'off';
      } else if (place.startsWith('desk:')) {
        const d = deskOf(designs[place.slice(5)]);
        const [x, y, dir] = visitSpot(d, k);
        Object.assign(t, { x, y, dir, pose: a.role === 'reader' || designs[a.id] === 'reader' ? 'page' : 'idle' });
      } else {
        const spots = SPOTS[place] || SPOTS.table;
        const s = spots[k % spots.length];
        const ring = Math.floor(k / spots.length);
        Object.assign(t, { x: s[0] + ring * 0.35, y: s[1] + ring * 0.2, dir: s[2] });
        if (place === 'drawer') t.pose = designs[a.id] === 'skeptic' ? 'inspect' : 'file';
        else if (place === 'board') t.pose = busy ? 'file' : 'stand';
        else if (place === 'table') t.pose = act.phase === 'reviewing' && designs[a.id] === 'skeptic' ? 'inspect' : opts.speaking && opts.speaking.has(a.id) ? 'talk' : 'idle';
      }
      out[a.id] = t;
    });
  }
  return out;
}

/** "2 questions for you", "team waits 1:42", "" */
export function humanLine(human, now = Date.now()) {
  const h = human || {};
  const open = Number.isFinite(h.openCount) ? h.openCount : 0;
  if (open > 0) return open + (open === 1 ? ' question for you' : ' questions for you');
  const until = h.waiting && h.waiting.until ? Date.parse(h.waiting.until) : NaN;
  if (Number.isFinite(until) && until > now) {
    const s = Math.ceil((until - now) / 1000);
    return 'team waits ' + Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }
  return '';
}

/** Picks at most `max` bubbles from candidates { id, text, pri, at }: highest priority, then newest. */
export function pickBubbles(cands, max = 3) {
  const seen = new Set();
  return cands
    .filter((c) => c && c.text)
    .sort((p, q) => q.pri - p.pri || (q.at || 0) - (p.at || 0))
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
    .slice(0, max);
}
