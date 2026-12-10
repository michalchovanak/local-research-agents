// YOUR DESK: the fourth tab of the live view. Questions the team asks you, a place to tell the team something,
// and everything you have said with what became of it. Run content is untrusted: text only goes in through h().
import { h } from './core.js';
import { colorOf, nameOf } from './state.js';
import { HUMAN_ID } from './human-state.js';
import { relTime } from './feed.js';
import * as human from './human.js';
import { commentBox, inputItem, continueBar } from './human-ui.js';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function createDesk(o) {
  // o = { pane, getState, getRunId, openNote, afterSend(), onContinued(id) }
  const root = h('div', 'desk');
  root.tabIndex = 0;
  root.setAttribute('aria-label', 'Your desk');
  o.pane.append(root);

  // ---- fixed parts ----
  const intro = h('section', 'desk-intro');
  intro.append(
    h('h3', 'desk-title', 'This is your desk'),
    h('p', 'desk-lead', 'The research runs by itself. Here you can give it what only you know, and see what the team did with it.'),
  );
  const how = h('ul', 'desk-how');
  for (const [k, v] of [
    ['Answer questions.', 'When the team needs something only you know, it asks here, and says what it will assume if you stay silent.'],
    ['Tell the team something.', 'A missing angle, a correction, a preference. Any time.'],
    ['Comment on a note or a section of the report.', 'Open one and flag it: a weak source, important, something you disagree with, something to dig into.'],
  ]) { const li = h('li'); li.append(h('b', '', k + ' '), v); how.append(li); }
  intro.append(how, h('p', 'desk-foot', 'The research never waits for you, except for a short optional pause at the start. What you write is read at the next checkpoint, and you will see here what happened because of it.'));

  const quiet = h('p', 'help desk-quiet', 'The research never waits for you. What you write is read at the next checkpoint, and what happened because of it shows up here.');

  let barFor = null; // the "continue with your comments" bar is built per run
  const barSlot = h('div', 'desk-barslot');

  const qsec = h('section', 'desk-sec');
  const qhead = h('h3', 'desk-h');
  qhead.id = 'desk-q';
  const qlist = h('div', 'qcards');
  const qempty = h('p', 'help');
  qsec.setAttribute('aria-labelledby', 'desk-q');
  qsec.append(qhead, qempty, qlist);

  const done = h('details', 'qdone');
  const doneSum = h('summary');
  const doneList = h('ul', 'qdone-list');
  done.append(doneSum, doneList);

  const csec = h('section', 'desk-sec');
  const chead = h('h3', 'desk-h', 'Anything else the team should know?');
  chead.id = 'desk-c';
  csec.setAttribute('aria-labelledby', 'desk-c');
  const cnote = h('p', 'help');
  let composer = null;
  let composerFor = null;

  const ssec = h('section', 'desk-sec');
  const shead = h('h3', 'desk-h', 'Sent to the team');
  shead.id = 'desk-s';
  ssec.setAttribute('aria-labelledby', 'desk-s');
  const slist = h('ul', 'hlist');
  const sempty = h('p', 'help', 'Nothing yet. Anything you tell the team shows up here, with what it did about it.');
  ssec.append(shead, sempty, slist);

  const qok = h('p', 'desk-ok');
  qok.setAttribute('role', 'status');
  qok.hidden = true;
  qsec.insertBefore(qok, qempty);
  quiet.hidden = true;
  done.hidden = true;
  root.append(intro, barSlot, qsec, csec, ssec);

  // ---- question cards (kept between renders so a half-typed answer survives) ----
  const cards = new Map(); // question id -> { el, ta, send, skipBtn, msg, busy }

  function identity(st, by) {
    const c = h('span', 'who');
    const a = st.agents.find((x) => x.id === by);
    c.style.setProperty('--c', a ? a.color : colorOf(st, by));
    const dot = h('i', 'who-dot');
    dot.setAttribute('aria-hidden', 'true');
    c.append(dot, h('span', 'who-name', (a ? a.name + ' · ' + cap(a.role) : by || 'The team')));
    return c;
  }

  function buildCard(q) {
    const st = o.getState();
    const runId = o.getRunId();
    const el = h('article', 'qcard');
    el.setAttribute('aria-labelledby', 'qc-' + q.id);
    const head = h('div', 'qcard-head');
    head.append(identity(st, q.by), h('span', 'qcard-round', 'Round ' + q.round));
    const title = h('h4', 'qcard-q', q.question);
    title.id = 'qc-' + q.id;
    el.append(head, title);
    if (q.kind === 'lookup') el.append(h('p', 'qcard-lookup', 'The team searched for this and could not find a reliable answer. If you happen to know it, tell us; otherwise skip it.'));
    if (q.why) { const p = h('p', 'qcard-why'); p.append(h('b', '', 'Why it matters. '), q.why); el.append(p); }
    if (q.assumption) { const p = h('p', 'qcard-assume'); p.append(h('b', '', 'If you don’t answer, we assume: '), q.assumption); el.append(p); }
    const ta = h('textarea');
    ta.rows = 2;
    ta.maxLength = 2000;
    ta.placeholder = 'Your answer';
    ta.setAttribute('aria-label', 'Your answer to: ' + q.question);
    ta.setAttribute('aria-describedby', 'qc-' + q.id);
    if (q.options.length) {
      const opts = h('div', 'qcard-opts');
      opts.setAttribute('role', 'group');
      opts.setAttribute('aria-label', 'Suggested answers');
      for (const opt of q.options) {
        const b = h('button', 'optchip', opt);
        b.type = 'button';
        b.addEventListener('click', () => { ta.value = opt; sync(); ta.focus(); });
        opts.append(b);
      }
      el.append(opts);
    }
    const foot = h('div', 'qcard-foot');
    const send = h('button', 'btn btn--primary btn--small');
    send.type = 'button';
    send.append(h('span', 'btn-label', 'Answer'));
    const skipBtn = h('button', 'btn btn--small');
    skipBtn.type = 'button';
    skipBtn.append(h('span', 'btn-label', 'Skip'));
    const msg = h('p', 'cbox-msg');
    msg.setAttribute('role', 'status');
    foot.append(send, skipBtn, msg);
    el.append(ta, foot);
    const c = { el, ta, send, skipBtn, msg, busy: false };
    function sync() { send.disabled = c.busy || !ta.value.trim(); skipBtn.disabled = c.busy; ta.disabled = c.busy; }
    c.sync = sync;
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!send.disabled) send.click(); } });
    async function act(fn, sending) {
      c.busy = true;
      msg.textContent = sending;
      msg.className = 'cbox-msg';
      sync();
      try {
        await fn();
        msg.textContent = 'Sent.';
        msg.className = 'cbox-msg cbox-msg--ok';
        o.afterSend();
      } catch (e) {
        c.busy = false;
        msg.textContent = 'Could not send: ' + e.message;
        msg.className = 'cbox-msg cbox-msg--err';
        sync();
      }
    }
    send.addEventListener('click', () => { const text = ta.value.trim(); if (text) act(() => human.answer(runId, q.id, text), 'Sending…'); });
    skipBtn.addEventListener('click', () => act(() => human.skip(runId, q.id), 'Skipping…'));
    sync();
    cards.set(q.id, c);
    return c;
  }

  const nameFor = (st) => (id) => (id === HUMAN_ID ? st.human.name : nameOf(st, id) || 'The team');

  function saidItem(it, st, runId, facts, d) {
    const li = h('li', 'hitem hitem--resolved');
    const top = h('div', 'hitem-top');
    const status = (label, assume, quiet) => {
      const box = h('div', 'hstatus ' + (quiet ? 'hstatus--a-noted' : 'hstatus--resolved'));
      const line = h('p', 'hstatus-line');
      const dot = h('i', 'hdot');
      dot.setAttribute('aria-hidden', 'true');
      line.append(dot, h('span', '', label));
      box.append(line);
      if (assume) box.append(h('p', 'hstatus-reply', assume));
      return box;
    };
    if (it.kind === 'fact') {
      top.append(h('span', 'hitem-on', it.asked ? 'Your answer at the start' : 'At the start'));
      if (it.at) top.append(h('span', 'hitem-when', relTime(it.at)));
      const p = h('p', 'hitem-text');
      if (it.asked) p.append(h('span', 'hitem-q', it.asked), h('br'), it.said);
      else p.textContent = it.fact.text;
      li.append(top, p, status('The team has it and works with it'));
    } else if (it.kind === 'answer') {
      top.append(h('span', 'hitem-on', 'Answer to ' + nameFor(st)(it.q.by)));
      if (it.at) top.append(h('span', 'hitem-when', relTime(it.at)));
      const p = h('p', 'hitem-text');
      p.append(h('span', 'hitem-q', it.q.question), h('br'), it.q.answer);
      li.append(top, p, status('The team has your answer'));
      li.dataset.q = it.q.id;
    } else if (it.kind === 'skip') {
      top.append(h('span', 'hitem-on', 'Skipped a question from ' + nameFor(st)(it.q.by)));
      if (it.at) top.append(h('span', 'hitem-when', relTime(it.at)));
      li.append(top, h('p', 'hitem-text', it.q.question), status('Skipped', it.q.assumption ? 'The team assumes: ' + it.q.assumption : '', true));
    } else {
      return inputItem(it.x, { runId, name: nameFor(st), openNote: (id, b) => o.openNote(runId, id, b), facts });
    }
    return li;
  }

  let lastKey = '';
  function render() {
    const st = o.getState();
    const runId = o.getRunId();
    if (!runId) return;
    const d = human.viewOf(runId);
    const finished = st.status === 'finished';
    const key = [runId, d.questions.map((q) => q.id + q.status).join(','), d.facts.length, d.inputs.map((x) => x.id + x.status).join(','), finished, st.agents.length, st.human.name].join('|');
    if (key === lastKey) return;
    lastKey = key;

    const open = d.questions.filter((q) => q.status === 'open');
    const closed = d.questions.filter((q) => q.status !== 'open');
    const empty = !d.questions.length && !d.facts.length && !d.inputs.length;
    intro.hidden = !empty;

    if (barFor !== runId) {
      barFor = runId;
      barSlot.replaceChildren(continueBar(runId, { onContinued: (id) => o.onContinued && o.onContinued(id) }));
    }

    // questions
    qhead.textContent = open.length ? `Questions for you (${open.length})` : 'Questions for you';
    const nAns = closed.filter((q) => q.status === 'answered').length;
    const nSkip = closed.length - nAns;
    qok.hidden = open.length > 0 || !closed.length;
    if (!qok.hidden) {
      const parts = [];
      if (nAns) parts.push(nAns === 1 ? 'Your answer was sent' : `Your ${nAns} answers were sent`);
      if (nSkip) parts.push(nSkip === 1 ? (nAns ? '1 question skipped' : 'You skipped 1 question') : (nAns ? `${nSkip} questions skipped` : `You skipped ${nSkip} questions`));
      qok.textContent = parts.join(', ') + '. Nothing else is needed from you.';
    }
    qempty.hidden = open.length > 0;
    qempty.textContent = closed.length
      ? (finished ? 'You can read your answers below.' : 'You can read them below. If the team needs you again, it asks here.')
      : finished ? 'The team had no questions for you.' : 'No questions yet. If the team needs something only you know, it asks here. It carries on without you either way.';
    for (const [id, c] of cards) if (!open.some((q) => q.id === id)) { c.el.remove(); cards.delete(id); }
    const nodes = open.map((q) => (cards.get(q.id) || buildCard(q)).el);
    let ref = qlist.firstChild;
    for (const n of nodes) { if (n === ref) ref = ref.nextSibling; else qlist.insertBefore(n, ref); }
    while (ref) { const nx = ref.nextSibling; ref.remove(); ref = nx; }

    // answered and skipped
    doneSum.textContent = `Answered and skipped (${closed.length})`;
    doneList.replaceChildren(...closed.map((q) => {
      const li = h('li', 'qdone-item');
      li.append(h('span', 'qdone-q', q.question));
      li.append(h('span', 'qdone-a' + (q.status === 'skipped' ? ' qdone-a--skip' : ''), q.status === 'answered' ? 'Your answer: ' + q.answer : 'Skipped. The team assumes: ' + (q.assumption || 'its own best guess')));
      return li;
    }));

    // the composer
    if (composerFor !== runId) {
      composerFor = runId;
      composer = commentBox({ runId, target: { type: 'run' }, tags: false, placeholder: 'A missing angle, a correction, a preference…', label: 'Message to the team', submit: 'Send', chat: true, hint: 'Optional. Press ⌘ Return to send.' });
      csec.replaceChildren(chead, cnote, composer.el);
    }
    cnote.textContent = finished
      ? 'This research has finished. What you write here is kept with the report and used if you continue the research with it.'
      : 'Optional, any time. The research does not wait for it: the editor reads it at the next checkpoint and tells you here what it did.';

    // everything said, newest first
    const items = [];
    for (const f of d.facts) {
      // "Faster delivery (answer to: Which …?)" is an answer given at the start: show it as question and answer, once
      const m = /^([\s\S]*?) \(answer to: ([\s\S]*)\)$/.exec(f.text || '');
      if (m && closed.some((q) => q.status === 'answered' && q.question === m[2])) continue;
      items.push({ kind: 'fact', at: f.at || 0, fact: f, asked: m ? m[2] : '', said: m ? m[1] : '' });
    }
    for (const q of closed) items.push({ kind: q.status === 'answered' ? 'answer' : 'skip', at: q.answeredAt || q.at || 0, q });
    for (const x of d.inputs) items.push({ kind: 'comment', at: x.at || 0, x });
    items.sort((a, b) => b.at - a.at);
    const facts = Object.fromEntries(d.facts.map((f) => [f.id, f.text]));
    sempty.hidden = items.length > 0;
    slist.replaceChildren(...items.map((it) => saidItem(it, st, runId, facts, d)));
  }

  human.onHuman(() => { lastKey = ''; render(); });

  return {
    render() { render(); },
    /** Brings the first open question into view and puts the cursor in it. */
    focusFirst() {
      const c = [...cards.values()][0];
      if (c) { c.el.scrollIntoView({ block: 'nearest' }); c.ta.focus(); } else root.focus({ preventScroll: true });
    },
    reset() { lastKey = ''; barFor = null; composerFor = null; for (const c of cards.values()) c.el.remove(); cards.clear(); },
  };
}

