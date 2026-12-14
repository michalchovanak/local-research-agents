// NEW RESEARCH: one large task field, three depth choices, one call to action, recent reports.
import { h, icon, link, api, announce, store, subscribe, activeRun, hasReport, runTitle, fmtDate, fmtDuration, runDuration, refreshRuns, refreshQueue, refreshModel, refreshProviders, refreshSettings, headline, stateBox, confirmDialog, DEPTHS, FOCUS_LENSES, cleanFocus, activeProvider, activeModel, providerInfo, providerLabel, isCloud, cloudNotice } from './core.js';
import { modelName } from './model.js';
import { recommendationCard, cardKey, refreshHardware } from './recommend.js';

let root = null;
let form = null; // live references to form controls, survives re-renders of the recent list
let message = '';
let starting = false;
let onStarted = () => {};
let recentDrawn = '';

export function initNew(el, { started }) {
  root = el;
  onStarted = started;
  subscribe(() => { if (!root.hidden) update(); });
}

/** `fromId`: fill the form from that earlier run (the "Start again" links), then show it as usual. */
export function showNew(fromId) {
  if (!form) build();
  if (fromId) fillFrom(fromId);
  update();
  refreshHardware();
  refreshSettings();
}

function build() {
  const f = {};
  const wrap = h('div', 'page page--form');
  const h1 = h('h1', 'ptitle', headline('New research'));
  h1.tabIndex = -1;
  wrap.append(h1);
  wrap.append(h('p', 'perex', 'A team of local agents reads the web, checks its sources and writes a cited report.'));
  const rec = h('div', 'rec-slot');
  f.rec = rec;
  wrap.append(rec);

  // shown only after "Start again": says where the filled-in task came from and offers a way back to an empty form
  const from = h('p', 'help from-run');
  from.hidden = true;
  f.from = from;

  const fm = h('form', 'new-form');
  fm.noValidate = true;
  fm.addEventListener('submit', (e) => { e.preventDefault(); start(); });

  const field = h('div', 'field');
  const lab = h('label', 'label', 'What should the team find out?');
  lab.htmlFor = 'task';
  const ta = h('textarea');
  ta.id = 'task';
  ta.rows = 5;
  ta.maxLength = 2000;
  ta.setAttribute('aria-describedby', 'task-help');
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } });
  const help = h('p', 'help', 'A good task names the scope, a time frame and what to end with. For example: compare local and cloud LLM agents for a small studio, 2024 to 2026, and end with a recommendation.');
  help.id = 'task-help';
  field.append(lab, ta, help);
  f.task = ta;

  // optional context: what only the person knows. Quiet, never required.
  const ctxField = h('div', 'field field--context');
  const ctxLab = h('label', 'label');
  ctxLab.htmlFor = 'context';
  ctxLab.append('Your context ', h('span', 'label-opt', 'optional'));
  const ctxTa = h('textarea');
  ctxTa.id = 'context';
  ctxTa.rows = 3;
  ctxTa.maxLength = 2000;
  ctxTa.placeholder = 'Anything about your situation that changes the answer: budget, team size, what you already use, region, deadline';
  ctxTa.setAttribute('aria-describedby', 'context-help');
  ctxTa.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } });
  const chips = h('div', 'ctx-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Starter phrases for your context');
  for (const phrase of ['Our budget is ', 'We already use ', 'We need an answer by ']) {
    const c = h('button', 'optchip', phrase.trim() + '…');
    c.type = 'button';
    c.addEventListener('click', () => {
      const v = ctxTa.value;
      ctxTa.value = v && !/\n$/.test(v) ? v.replace(/\s+$/, '') + '\n' + phrase : v + phrase;
      ctxTa.focus();
      ctxTa.setSelectionRange(ctxTa.value.length, ctxTa.value.length);
    });
    chips.append(c);
  }
  const wait = h('p', 'help ctx-wait', 'The team may ask you a few questions before it starts. If you do not answer, it carries on by itself.');
  wait.id = 'context-help';
  ctxField.append(ctxLab, ctxTa, chips, wait);
  f.context = ctxTa;

  const depth = h('fieldset', 'depth');
  depth.append(h('legend', 'label', 'Depth'));
  const cards = h('div', 'depth-cards');
  for (const [key, d] of Object.entries(DEPTHS)) {
    const card = h('label', 'depth-card');
    const r = h('input');
    r.type = 'radio';
    r.name = 'depth';
    r.value = key;
    r.checked = key === 'standard';
    const body = h('span', 'depth-body');
    body.append(
      h('span', 'depth-name', d.label),
      h('span', 'depth-meta', `${d.rounds} rounds`),
      h('span', 'depth-time', d.time),
      h('span', 'depth-note', d.note),
    );
    card.append(r, body, h('span', 'depth-check', ''));
    card.lastChild.append(icon('check'));
    cards.append(card);
  }
  depth.append(cards);
  f.depth = depth;

  // the shape of the result: its own choice, apart from the question
  const fmt = h('fieldset', 'focus');
  fmt.append(h('legend', 'label', 'Result'));
  const fmtHelp = h('p', 'help', FORMATS[0][2]);
  fmtHelp.id = 'format-help';
  const fmtRow = h('div', 'focus-row');
  fmtRow.setAttribute('role', 'radiogroup');
  fmtRow.setAttribute('aria-label', 'Result');
  fmtRow.setAttribute('aria-describedby', 'format-help');
  f.formatChips = {};
  for (const [id, label] of FORMATS) {
    const c = h('button', 'chip', label);
    c.type = 'button';
    c.setAttribute('role', 'radio');
    c.addEventListener('click', () => setFormat(id));
    f.formatChips[id] = c;
    fmtRow.append(c);
  }
  fmtRow.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    const i = FORMATS.findIndex(([id]) => f.formatChips[id] === document.activeElement);
    if (!step || i < 0) return;
    e.preventDefault();
    const next = FORMATS[(i + step + FORMATS.length) % FORMATS.length][0];
    setFormat(next);
    f.formatChips[next].focus();
  });
  fmt.append(fmtRow, fmtHelp);
  f.formatHelp = fmtHelp;
  f.format = 'report';

  // research focus: which angles to go deeper on and which to keep brief. A lens is in at most one row; the last choice is remembered.
  const focus = h('fieldset', 'focus');
  focus.append(h('legend', 'label', 'Focus'));
  const focusHelp = h('p', 'help', 'Optional. Pick what you care most about and what the team can skim. Everything else gets normal attention.');
  focusHelp.id = 'focus-help';
  focus.setAttribute('aria-describedby', 'focus-help');
  focus.append(focusHelp);
  f.focusState = loadFocus();
  f.focusChips = {};
  for (const [mode, label] of [['more', 'Go deeper on'], ['less', 'Keep brief']]) {
    const row = h('div', 'focus-row');
    const lab = h('span', 'focus-label', label);
    lab.id = 'focus-' + mode;
    const group = h('div', 'chips');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', lab.id);
    for (const [id, name] of FOCUS_LENSES) {
      const c = h('button', 'chip', name);
      c.type = 'button';
      c.setAttribute('aria-pressed', String(f.focusState[id] === mode));
      c.addEventListener('click', () => toggleFocus(id, mode));
      f.focusChips[mode + ':' + id] = c;
      group.append(c);
    }
    row.append(lab, group);
    focus.append(row);
  }
  f.focus = focus;

  const adv = h('details', 'advanced');
  adv.append(h('summary', '', 'Advanced'));
  const advBody = h('div', 'advanced-body');
  const rounds = numField('Rounds', 'adv-rounds', 1, 50, 4);
  const minutes = numField('Minutes', 'adv-minutes', 1, 2880, 150);
  const mockWrap = h('label', 'check');
  const mock = h('input');
  mock.type = 'checkbox';
  mock.id = 'adv-mock';
  mock.addEventListener('change', update);
  mockWrap.append(mock, h('span', '', 'Mock run, no model needed'));
  const waitField = h('div', 'field field--wait');
  const waitLab = h('label', 'label', 'Wait for your answers');
  waitLab.htmlFor = 'intake';
  const waitSel = h('select');
  waitSel.id = 'intake';
  waitSel.setAttribute('aria-describedby', 'intake-help');
  waitField.append(waitLab, waitSel);
  f.intake = waitSel;
  advBody.append(rounds.wrap, minutes.wrap, waitField, mockWrap);
  const intakeHelp = h('p', 'help', 'Rounds, minutes and the wait apply to this run only; they replace the depth and your defaults in Settings. Leave this closed to use them as they are.');
  intakeHelp.id = 'intake-help';
  adv.append(advBody, intakeHelp);
  f.adv = adv; f.rounds = rounds.input; f.minutes = minutes.input; f.mock = mock;

  // keep rounds/minutes in step with the depth until the user types their own
  depth.addEventListener('change', () => syncAdvanced());
  f.syncAdvanced = syncAdvanced;
  function syncAdvanced() {
    const d = DEPTHS[selectedDepth()];
    if (!f.rounds.dataset.touched) f.rounds.value = String(d.rounds);
    if (!f.minutes.dataset.touched) f.minutes.value = String(DEPTH_MINUTES[selectedDepth()]);
  }
  rounds.input.addEventListener('input', () => { rounds.input.dataset.touched = '1'; });
  minutes.input.addEventListener('input', () => { minutes.input.dataset.touched = '1'; });

  const actions = h('div', 'cta-row');
  const go1 = h('button', 'btn btn--primary btn--large');
  go1.append(h('span', 'btn-label', 'Start research'));
  go1.type = 'submit';
  go1.id = 'start';
  const reason = h('p', 'cta-reason');
  reason.id = 'start-reason';
  go1.setAttribute('aria-describedby', 'start-reason');
  const go2 = h('button', 'btn btn--large');
  go2.type = 'button';
  go2.id = 'queue-add';
  go2.append(h('span', 'btn-label', 'Add to queue'));
  go2.hidden = true;
  go2.addEventListener('click', () => start(true));
  actions.append(go1, go2, reason);
  f.start = go1; f.queueBtn = go2; f.reason = reason;

  const queueBox = h('section', 'queue');
  queueBox.setAttribute('aria-labelledby', 'queue-title');
  queueBox.hidden = true;
  f.queueBox = queueBox;

  const note = h('p', 'run-line');
  note.id = 'start-cloud';
  f.note = note;

  const msg = h('div', 'form-error');
  msg.setAttribute('role', 'alert');
  msg.hidden = true;
  f.msg = msg;

  // a folder of the requester's own documents; the scouts quote from them like from a web page
  const docsField = h('div', 'field field--docs');
  const docsLab = h('label', 'label');
  docsLab.htmlFor = 'docs-dir';
  docsLab.append('Your documents ', h('span', 'label-opt', 'optional'));
  const docsIn = h('input');
  docsIn.type = 'text';
  docsIn.id = 'docs-dir';
  docsIn.spellcheck = false;
  docsIn.autocomplete = 'off';
  docsIn.placeholder = '/Users/you/Documents/project';
  docsIn.setAttribute('aria-describedby', 'docs-help');
  docsIn.addEventListener('input', update);
  const docsHelp = h('p', 'help');
  docsHelp.id = 'docs-help';
  docsField.append(docsLab, docsIn, docsHelp);
  f.docs = docsIn; f.docsHelp = docsHelp;

  fm.append(from, field, ctxField, docsField, depth, fmt, focus, adv, note, actions, msg);
  wrap.append(fm, queueBox);

  const recent = h('section', 'recent');
  recent.setAttribute('aria-labelledby', 'recent-title');
  f.recent = recent;
  wrap.append(recent);

  root.replaceChildren(wrap);
  f.h1 = h1;
  form = f;
  setFormat('report');
}

/** What the result looks like. The question and its shape are separate, and the model follows them better apart. */
const FORMATS = [
  ['report', 'Full report', 'A recommendation, then a section for each angle, with sources.'],
  ['summary', 'One-page summary', 'The recommendation and at most three short sections. The research behind it is the same.'],
  ['table', 'Comparison table', 'A table that compares the options side by side, with a source in every cell, then short sections.'],
];

function setFormat(id) {
  const pick = FORMATS.find((x) => x[0] === id) || FORMATS[0];
  form.format = pick[0];
  form.formatHelp.textContent = pick[2];
  for (const [k] of FORMATS) {
    form.formatChips[k].setAttribute('aria-checked', String(k === pick[0]));
    form.formatChips[k].setAttribute('aria-pressed', String(k === pick[0]));
    form.formatChips[k].tabIndex = k === pick[0] ? 0 : -1;
  }
}

const FOCUS_KEY = 'woa.focus';
const DEPTH_MINUTES = { quick: 45, standard: 150, overnight: 480 };

/**
 * Start again: copy an earlier run's task, context, depth, result format, focus and its own rounds and minutes into the form.
 * Nothing is started; the person edits and presses Start. The mock switch and the wait are left as they are.
 */
function fillFrom(id) {
  const run = store.runs.find((r) => r.id === id);
  history.replaceState(null, '', '#/new'); // a reload or the Back button must not fill the form a second time
  if (!run) { announce('That run is no longer on this computer.'); return; }
  const f = form;
  f.task.value = run.task || '';
  f.context.value = run.context || '';
  const depth = Object.hasOwn(DEPTHS, run.depth) ? run.depth : 'standard';
  for (const r of f.depth.querySelectorAll('input')) r.checked = r.value === depth;
  // rounds and minutes that differ from the depth were typed under Advanced: keep them, and show them
  const own = run.depth !== depth || run.maxRounds !== DEPTHS[depth].rounds || run.maxMinutes !== DEPTH_MINUTES[depth];
  for (const [input, val] of [[f.rounds, run.maxRounds], [f.minutes, run.maxMinutes]]) {
    if (own && Number.isFinite(val)) { input.value = String(val); input.dataset.touched = '1'; }
    else delete input.dataset.touched;
  }
  f.adv.open = own;
  setFocus(cleanFocus(run.focus) || {});
  setFormat(run.format || 'report');
  f.docs.value = run.docsDir || '';
  message = '';
  const clear = h('button', 'textbtn', 'Clear the form');
  clear.type = 'button';
  clear.addEventListener('click', () => {
    f.task.value = '';
    f.context.value = '';
    f.from.hidden = true;
    f.task.focus();
  });
  f.from.replaceChildren('Filled in from “' + runTitle(run) + '”, ' + fmtDate(run.startedAt) + '. Change anything you like, then start. ', clear);
  f.from.hidden = false;
  announce('The form is filled in from the earlier run. Nothing has started yet.');
}

function setFocus(st) {
  form.focusState = st;
  for (const m of ['more', 'less']) for (const [lens] of FOCUS_LENSES) form.focusChips[m + ':' + lens].setAttribute('aria-pressed', String(st[lens] === m));
  try { localStorage.setItem(FOCUS_KEY, JSON.stringify(st)); } catch { /* private mode: the choice just is not remembered */ }
}

function loadFocus() {
  try { return cleanFocus(JSON.parse(localStorage.getItem(FOCUS_KEY) || 'null')) || {}; } catch { return {}; }
}

/** Choosing a lens in one row takes it out of the other; choosing it again clears it. */
function toggleFocus(id, mode) {
  const st = form.focusState;
  if (st[id] === mode) delete st[id];
  else st[id] = mode;
  setFocus(st);
}

function numField(label, id, min, max, val) {
  const wrap = h('div', 'field field--num');
  const l = h('label', 'label', label);
  l.htmlFor = id;
  const input = h('input');
  input.type = 'number';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.value = String(val);
  wrap.append(l, input);
  return { wrap, input };
}

const selectedDepth = () => (form.depth.querySelector('input:checked') || {}).value || 'standard';

function modelReady() {
  if (form.mock.checked) return { ok: true };
  const cfg = store.config;
  const m = store.modelState;
  if (cfg && cfg.mockForced) return { ok: true };
  if (isCloud(activeProvider())) {
    const p = providerInfo(activeProvider());
    if (!p || !p.configured) return { ok: false, why: 'Add a key for ' + providerLabel(activeProvider()) + ' first' };
    return activeModel() ? { ok: true } : { ok: false, why: 'Choose a ' + providerLabel(activeProvider()) + ' model in Settings' };
  }
  if (m && m.server === 'splash') {
    if (!m.serverRunning) return { ok: false, why: 'Start Splash in Terminal first' };
    return m.selected ? { ok: true } : { ok: false, why: 'Splash reports no model' };
  }
  if (m && m.server && m.server !== 'lmstudio') {
    if (!m.serverRunning) return { ok: false, why: 'The model server is not answering. Start it, or check Settings.' };
    return m.selected ? { ok: true } : { ok: false, why: 'Choose a model in Settings' };
  }
  if (m && m.lmsAvailable) {
    if (m.busy) return { ok: false, why: 'The model is loading. This can take a minute.' };
    return (m.loaded || []).length ? { ok: true } : { ok: false, why: 'Connect a model first' };
  }
  if (cfg && cfg.llmReachable === false) return { ok: false, why: 'Connect a model first' };
  return { ok: true };
}

function update() {
  if (!form) return;
  const act = activeRun();
  const ready = modelReady();
  let why = '';
  if (act || store.live.status === 'running') why = 'A run is active.';
  else if (!ready.ok) why = ready.why;
  form.start.disabled = !!why || starting;
  // while a run works (or others wait already) a task can be added to the queue instead
  const busy = !!act || store.live.status === 'running';
  form.queueBtn.hidden = !(busy || store.queue.length);
  form.queueBtn.disabled = starting;
  renderQueue(busy);
  form.reason.replaceChildren();
  if (why) {
    form.reason.append(why);
    if (act || store.live.status === 'running') { form.reason.append(' Add this task to the queue and it starts when the run is over. '); form.reason.append(link('Open live view', '#/live', 'textlink')); }
  }
  const docsText = 'The full path of a folder with PDFs, Markdown, text or HTML files. The team reads them first and cites them like any other source.' +
    (form.docs.value.trim() && isCloud(activeProvider()) && !form.mock.checked ? ' With ' + providerLabel(activeProvider()) + ', the passages it reads are sent to that provider.' : '');
  if (form.docsHelp.textContent !== docsText) form.docsHelp.textContent = docsText;
  renderRunLine();
  renderWaitOptions();
  form.msg.hidden = !message;
  if (form.msg.dataset.shown !== message) {
    form.msg.dataset.shown = message;
    form.msg.replaceChildren(h('span', '', message));
  }
  form.syncAdvanced();
  const ck = cardKey();
  if (form.rec.dataset.key !== ck) {
    form.rec.dataset.key = ck;
    const card = recommendationCard();
    const focused = form.rec.contains(document.activeElement) ? document.activeElement : null;
    const idx = focused ? [...form.rec.querySelectorAll('button')].indexOf(focused) : -1;
    form.rec.replaceChildren(...(card ? [card] : []));
    if (idx >= 0) { const bs = form.rec.querySelectorAll('button'); (bs[idx] || bs[0] || form.h1).focus(); }
  }
  const recentKey = JSON.stringify([store.runs, store.runsLoaded, store.runsError]);
  if (recentKey !== recentDrawn || !form.recent.firstChild) { recentDrawn = recentKey; renderRecent(); } // not on every notify: a rebuild drops the keyboard focus
}

/** The one quiet line above Start: which model this run uses and where it runs. */
function renderRunLine() {
  const line = form.note;
  const mock = form.mock.checked || (store.config && store.config.mockForced);
  const ap = activeProvider();
  let text = '';
  let warn = false;
  if (mock) text = 'Mock run: no model is used.';
  else if (isCloud(ap)) {
    const who = { openai: 'OpenAI', gemini: 'Google', anthropic: 'Anthropic' }[ap] || providerLabel(ap);
    text = activeModel() ? `${providerLabel(ap)} · ${activeModel()}, text is sent to ${who}` : `${providerLabel(ap)}: no model chosen yet`;
    warn = !!activeModel();
  } else {
    const m = store.modelState;
    const loaded = (m && m.loaded) || [];
    text = loaded.length ? `${loaded.map((x) => modelName(x.key)).join(', ')} on this computer` : 'No model connected on this computer';
  }
  const key = text + '|' + warn;
  if (line.dataset.shown === key) return;
  line.dataset.shown = key;
  line.classList.toggle('run-line--cloud', warn);
  const a = link('Change', '#/settings/model', 'textlink');
  line.replaceChildren(text + ' · ', a);
}

/** The wait select: "Team default" first, so a run only overrides it when this field is changed. */
function renderWaitOptions() {
  const def = store.settings && store.settings.settings.LRA_INTAKE_WAIT ? store.settings.settings.LRA_INTAKE_WAIT.value : 120;
  const label = (sec) => (sec === 0 ? 'not at all' : sec < 120 && sec % 60 ? sec + ' seconds' : sec % 60 === 0 ? sec / 60 + (sec === 60 ? ' minute' : ' minutes') : sec + ' seconds');
  const key = String(def);
  if (form.intake.dataset.def === key) return;
  const keep = form.intake.value;
  form.intake.dataset.def = key;
  const opts = [['', 'Team default (' + label(def) + ')']];
  for (const [sec, l] of [[0, 'Not at all'], [60, '1 minute'], [120, '2 minutes'], [300, '5 minutes'], [600, '10 minutes']]) opts.push([String(sec), l]);
  form.intake.replaceChildren(...opts.map(([v, l]) => Object.assign(h('option', '', l), { value: v })));
  form.intake.value = keep || '';
}

function renderRecent() {
  const box = form.recent;
  const frag = document.createDocumentFragment();
  const head = h('div', 'section-head');
  const t = h('h2', 'section-title', 'Recent reports');
  t.id = 'recent-title';
  head.append(t);
  frag.append(head);
  if (!store.runsLoaded) frag.append(h('p', 'muted', 'Loading…'));
  else if (store.runsError) frag.append(stateBox('error', store.runsError, { label: 'Retry', onClick: refreshRuns }));
  else {
    const list = store.runs.filter((r) => r.status === 'finished' && hasReport(r)).slice(0, 3);
    if (!list.length) frag.append(h('p', 'muted', 'No reports yet. Your first one will show up here.'));
    else {
      const ul = h('ul', 'recent-list');
      for (const r of list) {
        const li = h('li');
        const a = h('a', 'recent-row');
        a.href = '#/report/' + encodeURIComponent(r.id);
        const meta = [fmtDate(r.startedAt), fmtDuration(runDuration(r)), r.lastScore != null ? `Score ${r.lastScore}/10` : ''].filter((x) => x && x !== '–');
        a.append(h('span', 'recent-title clamp-2', runTitle(r)), h('span', 'recent-meta', meta.join(' · ')), icon('chev-right', 'recent-go'));
        li.append(a);
        ul.append(li);
      }
      frag.append(ul);
      head.append(link('All reports', '#/library', 'textlink', 'chev-right', true));
    }
  }
  box.replaceChildren(frag);
}

let queueDrawn = '';
/** The runs that wait for their turn, with a way to take one out. */
function renderQueue(busy) {
  const box = form.queueBox;
  const items = store.queue || [];
  const key = JSON.stringify([items, busy]);
  if (key === queueDrawn) return;
  queueDrawn = key;
  box.hidden = !items.length;
  if (!items.length) { box.replaceChildren(); return; }
  const head = h('div', 'section-head');
  const t = h('h2', 'section-title', 'Queue');
  t.id = 'queue-title';
  head.append(t, h('span', 'muted', busy ? 'Starts when the active run is over' : 'Waiting to start'));
  const list = h('ol', 'queue-list');
  items.forEach((q, i) => {
    const li = h('li', 'queue-item');
    const text = h('div', 'queue-text');
    text.append(h('span', 'queue-task clamp-2', q.params.task));
    const d = q.params.depth && DEPTHS[q.params.depth];
    const bits = [d ? d.label : q.params.maxRounds + ' rounds'];
    if (q.params.format === 'summary') bits.push('one-page summary');
    if (q.params.format === 'table') bits.push('comparison table');
    if (q.params.mock) bits.push('mock');
    text.append(h('span', 'lsub', bits.join(' · ')));
    if (i === 0 && q.hold && !busy) text.append(h('span', 'queue-hold', 'Could not start: ' + q.hold + '. It is tried again every minute.'));
    const rm = h('button', 'btn btn--small', 'Remove');
    rm.type = 'button';
    rm.setAttribute('aria-label', 'Remove from the queue: ' + q.params.task.slice(0, 80));
    rm.addEventListener('click', async () => {
      rm.disabled = true;
      try { await api('/queue/' + encodeURIComponent(q.id), { method: 'DELETE' }); announce('Removed from the queue.'); }
      catch (e) { announce('Could not remove: ' + e.message); }
      await refreshQueue();
      update();
    });
    li.append(text, rm);
    list.append(li);
  });
  const kids = [head, list];
  if (!busy) {
    const go = h('button', 'btn', 'Start the queue now');
    go.type = 'button';
    go.addEventListener('click', async () => {
      go.disabled = true;
      try {
        const j = await (await api('/queue/start', { method: 'POST' })).json();
        await Promise.all([refreshRuns(), refreshQueue()]);
        const a = activeRun();
        if (a) onStarted(a.id);
        else if (j.hold) announce('Could not start: ' + j.hold);
      } catch (e) { announce('Could not start: ' + e.message); }
      go.disabled = false;
      update();
    });
    kids.push(go);
  }
  box.replaceChildren(...kids);
}

async function start(queued = false) {
  if (queued ? form.queueBtn.disabled || form.queueBtn.hidden : form.start.disabled) return;
  const task = form.task.value.trim();
  if (!task) { message = 'Describe what the team should find out first.'; update(); form.task.focus(); return; }
  const body = { task, depth: selectedDepth() };
  const context = form.context.value.trim();
  if (context) body.context = context;
  const focus = cleanFocus(form.focusState);
  if (focus) body.focus = focus;
  if (form.format !== 'report') body.format = form.format;
  if (form.docs.value.trim()) body.docsDir = form.docs.value.trim();
  if (form.adv.open) {
    if (form.intake.value !== '') body.intakeWaitSec = Math.max(0, Math.min(600, parseInt(form.intake.value, 10) || 0));
    body.maxRounds = Math.max(1, parseInt(form.rounds.value, 10) || DEPTHS[body.depth].rounds);
    body.maxMinutes = Math.max(1, parseInt(form.minutes.value, 10) || 150);
    if (form.mock.checked) body.mock = true;
  }
  if (isCloud(activeProvider()) && !body.mock && !(store.config && store.config.mockForced)) {
    await refreshProviders();
    const p = providerInfo(activeProvider());
    if (p && !p.acknowledged) {
      // the first run with each provider: say plainly that the research leaves this computer
      const ok = await confirmDialog({
        title: 'Send this research to ' + providerLabel(p.id) + '?',
        body: cloudNotice(p.id, activeModel()) + ' You are asked this once for ' + providerLabel(p.id) + '.',
        confirm: 'Use ' + providerLabel(p.id),
      });
      if (!ok) { (queued ? form.queueBtn : form.start).focus(); return; }
      body.cloudAck = true;
    }
  }
  starting = true;
  message = '';
  update();
  try {
    if (queued) body.queue = true;
    const run = await (await api('/runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await Promise.all([refreshRuns(), refreshQueue()]);
    form.task.value = '';
    form.context.value = '';
    form.docs.value = '';
    form.from.hidden = true;
    starting = false;
    if (run.queued) {
      announce(`Added to the queue, number ${run.position}. It starts when the active run is over.`);
      update();
      form.task.focus();
    } else onStarted(run.id);
  } catch (e) {
    starting = false;
    message = 'Could not start: ' + e.message + (/no model/i.test(e.message) ? '. Connect a model in Settings, or use a mock run under Advanced.' : '');
    refreshModel();
    update();
  }
}
