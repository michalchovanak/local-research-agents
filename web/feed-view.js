// The Feed tab: a team strip on top and the work log underneath (rounds -> steps).
// All text is set through textContent (h()); run content is untrusted. The data comes from state.js
// (S.log, S.activity, S.generatingIds); the folding itself lives in feed.js.
// o.openDesk() opens the Your desk tab; the person's own steps and the seventh team card come from S.human.
import { h, icon, lensLabel, verdictTag, fmtClock } from './core.js';
import { colorOf } from './state.js';
import { describe, isExpandable, phaseStates, fmtDur, relTime } from './feed.js';
import { HUMAN_ID, ACTION_LABEL } from './human-state.js';

const STEP_CAP = 500; // rendered steps; older ones are dropped from the DOM (the log keeps them)
const NB = '\u00a0';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const plural = (n, one, many) => `${n}${NB}${n === 1 ? one : many || one + 's'}`;

/** One short line per role for the totals on a team card. */
export function totalsText(role, t) {
  const parts = [];
  switch (role) {
    case 'scout':
      if (t.notes) parts.push(plural(t.notes, 'note'));
      if (t.pages) parts.push(plural(t.pages, 'page'));
      if (!parts.length && t.searches) parts.push(plural(t.searches, 'search', 'searches'));
      break;
    case 'skeptic': if (t.reviewed) parts.push(t.reviewed + NB + 'reviewed'); break;
    case 'editor': if (t.sections) parts.push(plural(t.sections, 'section')); break;
    case 'reader': if (t.reviewed) parts.push(plural(t.reviewed, 'term')); break;
    case 'judge': if (t.reviewed) parts.push(plural(t.reviewed, 'verdict')); break;
    default: if (t.notes) parts.push(plural(t.notes, 'note')); break;
  }
  return parts.join(' · ') || 'Nothing yet';
}

export function createFeed(o) {
  const { pane, feedEl, newBtn } = o; // o.getState, o.getRunId, o.getFilter, o.setFilter, o.openNote, o.openReport
  const S = () => o.getState();

  const expanded = new Map(); // step id -> boolean (the user's choice; verdicts start open)
  const quoteOpen = new Set();
  const stepNodes = new Map(); // step id -> { el, sig }
  const roundNodes = new Map(); // round n -> { el, head, list, sig }
  let uiRev = 0;
  let stick = true;
  let lastKey = '';
  let lastCount = 0;
  let renderedRun = null;

  // ---------- team strip ----------
  const strip = h('div', 'team');
  strip.setAttribute('role', 'group');
  strip.setAttribute('aria-label', 'Team. Choose someone to show only their work.');
  const stripHead = h('div', 'team-head');
  const allBtn = h('button', 'team-all', 'All');
  allBtn.type = 'button';
  allBtn.addEventListener('click', () => o.setFilter(null));
  stripHead.append(h('span', 'label', 'Team'), allBtn);
  const cards = h('div', 'team-cards');
  strip.append(stripHead, cards);
  pane.insertBefore(strip, feedEl);
  const cardNodes = new Map();
  let cardsFor = null;
  let humanCardShown = false;

  /** The seventh card: the person. Not a filter; it opens Your desk. */
  function humanCard(st) {
    const b = h('button', 'tcard tcard--human');
    b.type = 'button';
    b.dataset.agent = HUMAN_ID;
    b.style.setProperty('--c', colorOf(st, HUMAN_ID));
    const top = h('span', 'tcard-top');
    const dot = h('i', 'tdot');
    dot.setAttribute('aria-hidden', 'true');
    top.append(dot, h('span', 'tcard-name', st.human.name), h('span', 'tcard-role', 'Your desk'));
    const state = h('span', 'tcard-state');
    const totals = h('span', 'tcard-totals');
    b.append(top, state, totals);
    b.addEventListener('click', () => o.openDesk && o.openDesk());
    cardNodes.set(HUMAN_ID, { b, state, totals, sig: '' });
    return b;
  }

  function ensureCards(st) {
    if (cardsFor === st.agents && humanCardShown === st.desk.present) return;
    cardsFor = st.agents;
    humanCardShown = st.desk.present;
    cardNodes.clear();
    const frag = document.createDocumentFragment();
    for (const a of st.agents) {
      const b = h('button', 'tcard');
      b.type = 'button';
      b.style.setProperty('--c', a.color);
      b.dataset.agent = a.id;
      const top = h('span', 'tcard-top');
      const dot = h('i', 'tdot');
      dot.setAttribute('aria-hidden', 'true');
      top.append(dot, h('span', 'tcard-name', a.name), h('span', 'tcard-role', cap(a.role)));
      const state = h('span', 'tcard-state');
      const totals = h('span', 'tcard-totals');
      b.append(top, state, totals);
      b.addEventListener('click', () => o.setFilter(o.getFilter() === a.id ? null : a.id));
      frag.append(b);
      cardNodes.set(a.id, { b, state, totals, sig: '' });
    }
    if (st.desk.present) frag.append(humanCard(st));
    cards.replaceChildren(frag);
  }

  function renderHumanCard(st) {
    const n = cardNodes.get(HUMAN_ID);
    if (!n) return;
    const hm = st.human;
    const word = (k, one, many) => `${k}${NB}${k === 1 ? one : many}`;
    const line = hm.openCount ? (hm.waiting ? 'The team waits for you · ' : '') + word(hm.openCount, 'question', 'questions') + ' for you'
      : hm.queuedCount ? word(hm.queuedCount, 'comment', 'comments') + ' not read yet'
      : 'Nothing needs you';
    const answered = hm.questions.filter((q) => q.status === 'answered').length;
    const read = hm.inputs.length - hm.queuedCount;
    const bits = [];
    if (answered) bits.push(answered + NB + 'answered');
    if (hm.inputs.length) bits.push(read + '/' + hm.inputs.length + NB + 'comments read');
    const tot = bits.join(' · ') || 'Say anything, any time';
    const sig = [line, tot, hm.name].join('|');
    if (n.sig === sig) return;
    n.sig = sig;
    n.state.textContent = line;
    n.state.title = line;
    n.totals.textContent = tot;
    n.b.classList.toggle('tcard--active', hm.openCount > 0);
    n.b.classList.toggle('tcard--gen', hm.openCount > 0);
    n.b.setAttribute('aria-label', `${hm.name}, your desk. ${line}. ${tot}. Opens Your desk.`);
  }

  function renderStrip(st) {
    ensureCards(st);
    renderHumanCard(st);
    const filter = o.getFilter();
    allBtn.setAttribute('aria-pressed', String(!filter));
    for (const a of st.agents) {
      const n = cardNodes.get(a.id);
      if (!n) continue;
      const act = st.activity[a.id] || { phase: 'idle', label: '', detail: '', totals: {} };
      const quiet = act.phase === 'idle' || act.phase === 'waiting' || act.phase === 'done';
      // a waiting agent says what it waits for; the name of the single agent it depends on follows ("Waiting for questions — Edith is working")
      const line = act.label ? (!quiet && act.detail ? act.label + ' · ' + act.detail : act.phase === 'waiting' && act.detail ? act.label + ' — ' + act.detail + ' is working' : act.label) : 'Waiting to start';
      const tot = totalsText(a.role, act.totals || {});
      const gen = (st.generatingIds || (st.generating ? [st.generating] : [])).includes(a.id);
      const sig = [line, tot, act.phase, gen, filter === a.id].join('|');
      if (n.sig === sig) continue;
      n.sig = sig;
      n.state.textContent = line;
      n.state.title = line;
      n.totals.textContent = tot;
      n.b.dataset.phase = act.phase;
      n.b.classList.toggle('tcard--active', !quiet);
      n.b.classList.toggle('tcard--gen', gen);
      n.b.setAttribute('aria-pressed', String(filter === a.id));
      n.b.setAttribute('aria-label', `${a.name}, ${cap(a.role)}. ${line}. ${tot}.`);
    }
  }

  // ---------- steps ----------

  const isOpen = (st) => (expanded.has(st.id) ? expanded.get(st.id) : st.kind === 'verdict');

  function toggle(st) {
    expanded.set(st.id, !isOpen(st));
    uiRev++;
    render();
  }

  function noteButton(id, label) {
    const b = h('button', 'note-link');
    b.type = 'button';
    b.dataset.fk = 'n:' + id;
    b.append(h('span', 'nid', id));
    if (label) b.append(h('span', 'note-link-title', label));
    b.addEventListener('click', () => o.openNote(o.getRunId(), id, b));
    return b;
  }

  function whoChip(st, agent) {
    const c = h('span', 'who');
    c.style.setProperty('--c', agent ? agent.color : colorOf(S(), st.agent));
    const dot = h('i', 'who-dot');
    dot.setAttribute('aria-hidden', 'true');
    if (st.agent === HUMAN_ID) { c.classList.add('who--you'); c.append(dot, h('span', 'who-name', S().human.name)); return c; }
    c.append(dot, h('span', 'who-name', (agent ? agent.name : st.agent) + ' · ' + cap(agent ? agent.role : 'agent')));
    return c;
  }

  const section = (title, node, hint) => {
    const w = h('div', 'dsec');
    const hd = h('div', 'dsec-head');
    hd.append(h('span', 'label', title));
    if (hint) hd.append(h('span', 'dsec-hint', hint));
    w.append(hd, node);
    return w;
  };

  function body(st, state) {
    const wrap = h('div', 'step-body-in');
    switch (st.kind) {
      case 'plan': {
        const ol = h('ol', 'qlist');
        for (const q of st.questions) {
          const li = h('li');
          if (q.followup) li.append(h('span', 'lens', 'Follow-up'));
          if (q.lens) li.append(h('span', 'lens', lensLabel(q.lens)));
          li.append(h('span', 'qtext', q.text));
          ol.append(li);
        }
        wrap.append(ol);
        break;
      }
      case 'research':
      case 'lead': {
        if (st.queries.length) {
          const ul = h('ul', 'dlist');
          for (const q of st.queries) {
            const li = h('li', 'drow');
            const main = h('span', 'drow-main');
            if (q.source) main.append(h('span', 'lens', q.source));
            main.append(h('span', 'qtext', q.text));
            li.append(main);
            const meta = q.ok === false ? 'failed' : q.results != null ? plural(q.results, 'result') : st.open ? '…' : '';
            if (meta) li.append(h('span', 'drow-meta' + (q.ok === false ? ' warn' : ''), meta));
            if (q.note) li.append(h('span', 'drow-sub warn', q.note));
            ul.append(li);
          }
          wrap.append(section('Searches', ul));
        }
        if (st.pages.length) {
          const ul = h('ul', 'dlist');
          for (const p of st.pages) {
            const li = h('li', 'drow drow--page');
            const main = h('span', 'drow-main');
            main.append(h('span', 'host', p.host || 'page'));
            if (p.title && p.title !== p.host) main.append(h('span', 'ptitle-s', p.title));
            li.append(main);
            const out = h('span', 'outcome');
            if (p.outcome === 'note' && p.noteId) {
              out.append(noteButton(p.noteId, 'saved'));
            } else if (p.outcome === 'skipped') out.append(h('span', 'muted', 'No note: ' + (p.reason || 'nothing usable')));
            else if (p.state === 'failed') out.append(h('span', 'warn', 'Could not open: ' + p.reason));
            else if (p.state === 'reading') out.append(h('span', 'muted', st.open ? 'Reading…' : 'Not finished'));
            else out.append(h('span', 'muted', 'Read'));
            li.append(out);
            ul.append(li);
          }
          const hint = st.picked && st.candidates ? `picked ${st.picked} of ${st.candidates}` + (st.replaced ? `, ${plural(st.replaced, 'replacement')}` : '') : st.replaced ? plural(st.replaced, 'replacement') : '';
          wrap.append(section('Pages', ul, hint));
        }
        if (st.notes.length) {
          const ul = h('ul', 'dlist');
          for (const n of st.notes) ul.append(h('li', 'drow warn', n));
          wrap.append(section('Heads-up', ul));
        }
        break;
      }
      case 'review': {
        const ul = h('ul', 'dlist');
        for (const it of st.items) {
          const li = h('li', 'drow drow--note');
          const nt = state.notes[it.noteId];
          const top = h('span', 'drow-main');
          top.append(noteButton(it.noteId, nt ? nt.title : ''));
          li.append(top, verdictTag(it.verdict));
          const why = it.weakReasons.length ? it.weakReasons.join('; ') : it.reason;
          if (why) li.append(h('span', 'drow-sub', why));
          ul.append(li);
        }
        wrap.append(ul);
        break;
      }
      case 'section': {
        const ul = h('ul', 'dlist');
        for (const id of st.noteIds) {
          const li = h('li', 'drow');
          const nt = state.notes[id];
          li.append(noteButton(id, nt ? nt.title : ''));
          ul.append(li);
        }
        wrap.append(section('Notes used', ul));
        break;
      }
      case 'revise': {
        const ul = h('ul', 'bullets');
        for (const hd of st.headings) ul.append(h('li', '', hd));
        wrap.append(ul);
        break;
      }
      case 'readthrough': {
        if (st.terms.length) {
          const dl = h('dl', 'terms');
          for (const t of st.terms) { dl.append(h('dt', '', t.term), h('dd', '', t.explanation)); }
          wrap.append(section('Terms explained', dl));
        }
        if (st.unclear.length) {
          const ul = h('ul', 'bullets');
          for (const u of st.unclear) ul.append(h('li', '', u));
          wrap.append(section('Unclear passages', ul));
        }
        break;
      }
      case 'verdict': {
        const ul = h('ul', 'bullets');
        for (const m of st.missing) ul.append(h('li', '', m));
        wrap.append(section('Still missing', ul));
        break;
      }
      case 'unused': {
        const ul = h('ul', 'dlist');
        for (const it of st.picked) {
          const li = h('li', 'drow drow--note');
          const nt = state.notes[it.noteId];
          const top = h('span', 'drow-main');
          top.append(noteButton(it.noteId, nt ? nt.title : ''));
          li.append(top, h('span', 'drow-meta' + (it.placed ? '' : ' warn'), it.placed ? 'in the report' : 'not placed'));
          li.append(h('span', 'drow-sub', (it.isNew ? 'New section: ' : '') + it.section + (it.reason ? ' — ' + it.reason : '')));
          ul.append(li);
        }
        wrap.append(section('Picked from the drawer', ul));
        break;
      }
      case 'draft': {
        const ul = h('ul', 'bullets');
        for (const x of (st.dedup && st.dedup.sections) || []) ul.append(h('li', '', x.heading + ': ' + plural(x.removed, 'repeated sentence') + ' removed'));
        wrap.append(section('Repeated sentences removed', ul));
        break;
      }
      case 'human-context': {
        const ul = h('ul', 'bullets');
        for (const f of st.facts) ul.append(h('li', '', f.text));
        wrap.append(section('What you told the team', ul));
        break;
      }
      case 'human-asked': {
        const ol = h('ol', 'qlist');
        for (const it of st.items) {
          const li = h('li');
          li.append(h('span', 'qtext', it.question));
          if (it.why) li.append(h('span', 'drow-sub', 'Why it matters: ' + it.why));
          if (it.status === 'answered') li.append(h('span', 'drow-sub drow-sub--you', 'You answered: ' + it.answer));
          else if (it.status === 'skipped') li.append(h('span', 'drow-sub', 'You skipped it. The team assumes: ' + (it.assumption || 'its own best guess')));
          else if (it.assumption) li.append(h('span', 'drow-sub', 'If you do not answer, the team assumes: ' + it.assumption));
          ol.append(li);
        }
        wrap.append(ol);
        break;
      }
      case 'human-answer':
      case 'human-skip': {
        wrap.append(section('The question', h('p', 'qtext', st.question)));
        break;
      }
      case 'human-resolved': {
        const ul = h('ul', 'dlist');
        const e = st.effects;
        if (e.factId) ul.append(h('li', 'drow', 'Now part of what the team knows about you'));
        if (e.question) ul.append(h('li', 'drow', 'New question: ' + e.question));
        if (e.noteId) { const li = h('li', 'drow'); li.append(noteButton(e.noteId, state.notes[e.noteId] ? state.notes[e.noteId].title : '')); ul.append(li); }
        if (e.section) ul.append(h('li', 'drow', 'Report section: ' + e.section));
        wrap.append(section('What came of it', ul));
        break;
      }
      default: break;
    }
    return wrap;
  }

  function timeNodes(st, running, finishReason) {
    const t = h('span', 'step-time');
    if (st.open) {
      const dot = h('i', 'live-dot');
      dot.setAttribute('aria-hidden', 'true');
      const el = h('span', 'step-elapsed', fmtDur(Date.now() - st.start) || '<1' + NB + 's');
      el.dataset.start = String(st.start);
      t.append(dot, el);
      t.title = 'Working on it';
      t.append(h('span', 'sr', ' In progress'));
    } else {
      const dur = st.end - st.start;
      if (dur >= 1000) t.append(h('span', 'step-dur', fmtDur(dur)));
      const when = h('span', 'step-when');
      when.dataset.end = String(st.end);
      when.textContent = running ? relTime(st.end) : fmtClock(st.end);
      t.title = new Date(st.end).toLocaleString();
      t.append(when);
    }
    return t;
  }

  function buildStep(st, ctx) {
    const state = S();
    const agent = state.agents.find((a) => a.id === st.agent) || null;
    const li = ctx.node || h('li', 'step');
    const focusKey = document.activeElement && li.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    li.className = 'step step--' + st.kind + (st.open ? ' is-open' : '') + (st.kind === 'verdict' && st.done ? ' is-good' : '');
    li.dataset.agent = st.agent;
    const d = describe(st, { name: (id) => (id === HUMAN_ID ? state.human.name : (state.agents.find((a) => a.id === id) || { name: id }).name), running: ctx.running, hasLater: ctx.hasLater, reason: ctx.reason });
    const expandable = isExpandable(st);
    const open = expandable && isOpen(st);

    const head = h('div', 'step-head');
    head.append(whoChip(st, agent), timeNodes(st, ctx.running, ctx.reason));

    const main = h('div', 'step-main');
    let titleEl;
    if (expandable) {
      titleEl = h('button', 'step-title');
      titleEl.type = 'button';
      titleEl.dataset.fk = 't';
      titleEl.setAttribute('aria-expanded', String(open));
      titleEl.append(icon('chev-right', 'disc'), h('span', 'step-title-text', d.title));
      titleEl.addEventListener('click', () => toggle(st));
      titleEl.setAttribute('aria-controls', 'sb-' + st.id);
    } else {
      titleEl = h('p', 'step-title step-title--plain');
      titleEl.append(h('span', 'disc-pad'), h('span', 'step-title-text', d.title));
    }
    main.append(titleEl);
    if (st.kind === 'verdict' && st.score != null) {
      const s = h('span', 'score' + (st.done ? ' score--good' : ''), st.score + '/10');
      if (st.done) s.prepend(icon('check'));
      main.append(s);
    }

    const parts = [head, main];
    if (d.chips.length) {
      const row = h('div', 'step-chips');
      for (const c of d.chips) row.append(h('span', 'mchip mchip--' + c.tone, c.text));
      parts.push(row);
    }
    if (st.kind === 'human-asked' && o.openDesk && st.items.some((it) => it.status === 'open')) {
      const b = h('button', 'textbtn step-link', 'Answer on Your desk');
      b.type = 'button';
      b.dataset.fk = 'd';
      b.addEventListener('click', () => o.openDesk());
      parts.push(b);
    }
    if (st.kind === 'draft' && o.openReport) {
      const b = h('button', 'textbtn step-link', 'Open the report');
      b.type = 'button';
      b.dataset.fk = 'r';
      b.addEventListener('click', () => o.openReport());
      parts.push(b);
    }
    if (st.quote) {
      const q = h('div', 'step-quote');
      const long = st.quote.length > 150 || st.quote.includes('\n');
      const open2 = quoteOpen.has(st.id);
      const bq = h('blockquote', 'quote' + (long && !open2 ? ' clamp-2' : ''), st.quote);
      q.append(bq);
      if (long) {
        const m = h('button', 'textbtn quote-more', open2 ? 'Show less' : 'Show more');
        m.type = 'button';
        m.dataset.fk = 'q';
        m.setAttribute('aria-expanded', String(open2));
        m.addEventListener('click', () => { if (quoteOpen.has(st.id)) quoteOpen.delete(st.id); else quoteOpen.add(st.id); uiRev++; render(); });
        q.append(m);
      }
      parts.push(q);
    }
    const bodyEl = h('div', 'step-body');
    bodyEl.id = 'sb-' + st.id;
    if (open) bodyEl.append(body(st, state)); else bodyEl.hidden = true;
    parts.push(bodyEl);
    li.replaceChildren(...parts);
    if (focusKey) { const el = li.querySelector('[data-fk="' + focusKey.replace(/"/g, '\\"') + '"]'); if (el) el.focus({ preventScroll: true }); }
    return li;
  }

  // ---------- rounds ----------

  function buildHead(r, ctx) {
    const state = S();
    const head = h('div', 'rnd-head');
    const top = h('div', 'rnd-top');
    const title = h('h3', 'rnd-title', 'Round ' + r.n + (state.maxRounds ? ` of ${state.maxRounds}` : ''));
    top.append(title);
    if (r.score != null) {
      const s = h('span', 'score' + (r.done ? ' score--good' : ''), r.score + '/10');
      s.title = r.done ? 'The judge accepted the report' : 'The judge’s score for this round';
      if (r.done) s.prepend(icon('check'));
      top.append(s);
    }
    const ol = h('ol', 'phases');
    ol.setAttribute('aria-label', 'Phases of round ' + r.n);
    for (const p of phaseStates(r, { running: ctx.running, isLast: ctx.isLast, intake: S().log.intake })) {
      const li = h('li', 'ph ph--' + p.state);
      if (p.state === 'current') li.setAttribute('aria-current', 'step');
      const mark = h('span', 'ph-mark');
      mark.setAttribute('aria-hidden', 'true');
      if (p.state === 'done') mark.append(icon('check'));
      li.append(mark, h('span', 'ph-label', p.label), h('span', 'sr', p.state === 'done' ? ' (done)' : p.state === 'current' ? ' (in progress)' : p.state === 'halted' ? ' (stopped here)' : ' (not started)'));
      ol.append(li);
    }
    head.append(top, ol);
    return head;
  }

  const moreNote = h('p', 'feed-more muted');
  const emptyNote = h('p', 'feed-empty muted');

  function sync(parent, nodes) {
    let ref = parent.firstChild;
    for (const n of nodes) {
      if (n === ref) ref = ref.nextSibling;
      else parent.insertBefore(n, ref);
    }
    while (ref) { const nx = ref.nextSibling; parent.removeChild(ref); ref = nx; }
  }

  function render() {
    const st = S();
    const log = st.log;
    const filter = o.getFilter();
    renderStrip(st);

    const runChanged = renderedRun !== st.runId;
    if (runChanged) {
      renderedRun = st.runId;
      expanded.clear(); quoteOpen.clear(); stepNodes.clear(); roundNodes.clear();
      feedEl.replaceChildren();
      lastKey = ''; lastCount = 0; stick = true; newBtn.hidden = true;
    }
    const key = [st.runId, log.v, filter, uiRev, st.status, st.reason, (st.generatingIds || []).join(','), st.notesVersion, st.agents.length, st.human.openCount, st.human.queuedCount, st.human.inputs.length, st.human.name, st.desk.present].join('|');
    if (key === lastKey) return;
    lastKey = key;

    const running = st.status === 'running';
    const wasStuck = stick;
    const rounds = log.rounds;
    // which steps are shown: this agent's, newest STEP_CAP of them
    const shown = new Map();
    let total = 0;
    for (const r of rounds) {
      const list = filter ? r.steps.filter((s) => s.agent === filter) : r.steps;
      shown.set(r, list);
      total += list.length;
    }
    let skip = Math.max(0, total - STEP_CAP);
    const top = [];
    const roundEls = [];
    let rendered = 0;
    for (let ri = 0; ri < rounds.length; ri++) {
      const r = rounds[ri];
      let list = shown.get(r);
      if (skip > 0) { const cut = Math.min(skip, list.length); list = list.slice(cut); skip -= cut; }
      if (!list.length) continue;
      const isLast = ri === rounds.length - 1;
      let rn = roundNodes.get(r.n);
      if (!rn) {
        const sec = h('section', 'rnd');
        sec.dataset.round = String(r.n);
        const headWrap = h('div', 'rnd-headwrap');
        const ol = h('ol', 'steps');
        sec.append(headWrap, ol);
        rn = { sec, headWrap, ol, sig: '' };
        roundNodes.set(r.n, rn);
      }
      const phs = phaseStates(r, { running, isLast, intake: log.intake }).map((p) => p.state[0]).join('');
      const hsig = [phs, r.score, r.done, st.maxRounds, r.n].join('|');
      if (rn.sig !== hsig) { rn.sig = hsig; rn.headWrap.replaceChildren(buildHead(r, { running, isLast })); }
      const nodes = [];
      for (const s of list) {
        const hasLater = ri < rounds.length - 1;
        const reason = !running && isLast ? st.reason : null;
        const exp = isExpandable(s) && isOpen(s);
        const needsNotes = exp && (s.kind === 'review' || s.kind === 'section');
        const sig = [s.rev, s.open, exp, quoteOpen.has(s.id), needsNotes || s.kind === 'human-resolved' ? st.notesVersion : 0, s.agent === HUMAN_ID ? st.human.name : '', s.kind === 'verdict' ? hasLater + '|' + running + '|' + reason : '', running, st.agents.length].join('|');
        let n = stepNodes.get(s.id);
        if (!n) { n = { el: h('li', 'step'), sig: '' }; stepNodes.set(s.id, n); }
        if (n.sig !== sig) { n.sig = sig; buildStep(s, { node: n.el, running, hasLater, reason }); }
        nodes.push(n.el);
        rendered++;
      }
      sync(rn.ol, nodes);
      roundEls.push(rn.sec);
    }
    // forget what is no longer shown
    const live = new Set();
    for (const r of rounds) for (const s of r.steps) live.add(s.id);
    for (const id of stepNodes.keys()) if (!live.has(id)) stepNodes.delete(id);

    if (total > STEP_CAP) { moreNote.textContent = `Showing the latest ${STEP_CAP} of ${total} steps.`; top.push(moreNote); }
    top.push(...roundEls);
    if (!rendered) {
      emptyNote.textContent = filter && total === 0 && rounds.some((r) => r.steps.length) ? 'Nothing from ' + (st.agents.find((a) => a.id === filter) || { name: 'this agent' }).name + ' yet.' : st.status === 'finished' ? 'This run has no recorded steps.' : 'Waiting for the team…';
      top.push(emptyNote);
    }
    sync(feedEl, top);

    if (rendered > lastCount && !wasStuck && lastCount > 0) newBtn.hidden = false;
    lastCount = rendered;
    if (wasStuck) { feedEl.scrollTop = feedEl.scrollHeight; newBtn.hidden = true; }
  }

  // ---------- scroll ----------
  const atBottom = () => feedEl.scrollTop + feedEl.clientHeight >= feedEl.scrollHeight - 32;
  feedEl.addEventListener('scroll', () => { stick = atBottom(); if (stick) newBtn.hidden = true; }, { passive: true });
  newBtn.addEventListener('click', () => { stick = true; feedEl.scrollTop = feedEl.scrollHeight; newBtn.hidden = true; feedEl.focus({ preventScroll: true }); });

  let ticks = 0;
  /** Once a second: the clocks of running steps; every 10 s the relative times of finished ones. */
  function tick() {
    ticks++;
    const now = Date.now();
    for (const el of feedEl.querySelectorAll('.step-elapsed')) el.textContent = fmtDur(now - Number(el.dataset.start)) || '<1' + NB + 's';
    if (ticks % 10 === 0 && S().status === 'running') for (const el of feedEl.querySelectorAll('.step-when')) el.textContent = relTime(Number(el.dataset.end), now);
  }

  return {
    render,
    tick,
    /** Called when the tab becomes visible again. */
    show() { if (stick) { feedEl.scrollTop = feedEl.scrollHeight; newBtn.hidden = true; } },
    reset() { renderedRun = null; lastKey = ''; render(); },
  };
}
