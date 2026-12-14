// LIVE: the office, the stats of a run, and the feed / drawer / report panel.
import * as attention from './attention.js';
import { $, h, link, api, store, notify, announce, confirmDialog, headline, fmtDuration, fmtNum, isCloud, providerLabel, cloudNotice, usageText, focusSummary, hostOf, lensLabel, statusTag, reasonText, tag, verdictTag, vendorTag, refreshRuns, refreshConfig, refreshModel, stateBox, pauseText } from './core.js';
import { initialState, applyEvent, nameOf, marksOf } from './state.js';
import { bannerText, TAG_LABEL } from './human-state.js';
import * as human from './human.js';
import { createDesk } from './desk.js';
import { reportOpts } from './human-ui.js';
import { createFeed } from './feed-view.js';
import { buildReportDoc } from './reportdoc.js';
import { createOffice } from './office.js';
import { openNote } from './notepanel.js';

const LIVE_WINDOW_MS = 2000;
const TABS = ['feed', 'drawer', 'report', 'desk'];

let S = initialState();
let runId = null;
let es = null;
let filter = null;
let connState = '';
let renderQueued = false;
let titleExpanded = false;
let announcedRound = 0;
let announcedFinish = false;
let navigate = () => {};

const office = createOffice($('office'), { getState: () => S, onAgentClick: toggleFilter });
const feed = createFeed({
  pane: $('pane-feed'),
  feedEl: $('feed'),
  newBtn: $('feed-new'),
  getState: () => S,
  getRunId: () => runId,
  getFilter: () => filter,
  setFilter: (id) => setFilter(id),
  openNote,
  openReport: () => selectTab('report', true),
  openDesk: () => { selectTab('desk', true); desk.focusFirst(); },
});
const desk = createDesk({
  pane: $('pane-desk'),
  getState: () => S,
  getRunId: () => runId,
  openNote,
  afterSend: () => afterHumanSend(),
  onContinued: (id) => continued(id),
});

export const liveRunId = () => runId;
export const liveState = () => S;

export function initLive({ goTo }) {
  navigate = goTo;
  for (const t of TABS) {
    $('tab-' + t).addEventListener('click', () => selectTab(t));
    $('tab-' + t).addEventListener('keydown', (e) => {
      const i = TABS.indexOf(t);
      let j = -1;
      if (e.key === 'ArrowRight') j = (i + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') j = (i + TABS.length - 1) % TABS.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = TABS.length - 1;
      if (j >= 0) { e.preventDefault(); selectTab(TABS[j], true); }
    });
  }
  $('stop').addEventListener('click', stop);
  $('pause').addEventListener('click', pauseOrResume);
  $('attn-answer').addEventListener('click', () => { selectTab('desk', true); desk.focusFirst(); });
  $('attn-start').addEventListener('click', startNow);
  $('live-expand').addEventListener('click', () => {
    titleExpanded = !titleExpanded;
    renderHeader();
  });
  $('filters').hidden = true; // the team strip in the Feed tab does the filtering now
  $('f-lens').addEventListener('change', () => { notesKey = ''; scheduleRender(); });
  $('f-verdict').addEventListener('change', () => { notesKey = ''; scheduleRender(); });
  setInterval(() => { renderElapsed(); renderAttn(); feed.tick(); }, 1000);
}

// ---------- attach / stream ----------

export function attachRun(id) {
  if (id === runId && es) return;
  detach();
  runId = id;
  S = { ...initialState(), runId: id };
  filter = null;
  office.setFilter(null);
  office.reset();
  connState = '';
  titleExpanded = false;
  announcedRound = 0;
  announcedFinish = false;
  notesKey = '';
  reportRunShown = null;
  feed.reset();
  desk.reset();
  selectTab('feed');
  $('f-lens').value = '';
  $('f-verdict').value = '';
  if (id) openStream(0);
  scheduleRender();
}

function detach() {
  if (es) { es.onmessage = es.onerror = es.onopen = null; es.close(); es = null; }
}

function openStream(since) {
  const src = new EventSource(`/api/runs/${encodeURIComponent(runId)}/stream?since=${since}`);
  es = src;
  src.onopen = () => { connState = ''; scheduleRender(); };
  src.onmessage = (e) => { try { handleEvent(JSON.parse(e.data)); } catch { /* ignore malformed */ } };
  src.onerror = () => {
    connState = 'Reconnecting…';
    scheduleRender();
    if (src.readyState === 2 && es === src) {
      setTimeout(() => { if (es === src) { src.close(); openStream(S.lastSeq); } }, 2000);
    }
  };
}

function isLive(ev) {
  const t = Date.parse(ev.ts);
  return Number.isFinite(t) && Date.now() - t < LIVE_WINDOW_MS;
}

function handleEvent(ev) {
  const next = applyEvent(S, ev);
  if (next === S) return;
  const prev = S;
  S = next;
  const live = isLive(ev);
  if (live) office.live(ev, S); else office.backlog(ev);
  if (live) {
    if (ev.type === 'run.started') announce('Research started.');
    else if (ev.type === 'round.started' && S.round !== announcedRound) {
      announcedRound = S.round;
      announce(`Round ${S.round}${S.maxRounds ? ' of ' + S.maxRounds : ''} started.`);
    } else if (ev.type === 'run.finished' && !announcedFinish) {
      announcedFinish = true;
      announce('Research finished. ' + reasonText(S.reason, S.message));
    } else if (ev.type === 'human.asked' && prev.human.openCount < S.human.openCount) {
      announce(`${nameOf(S, ev.data && ev.data.by)} has a question for you. It is on Your desk.`);
      attention.questionAsked(runId, ev.data && ev.data.id, nameOf(S, ev.data && ev.data.by), ev.data && ev.data.question);
    } else if (ev.type === 'human.resolved') {
      announce(`${nameOf(S, ev.data && ev.data.by)} replied to your comment. See Your desk.`);
    }
  }
  if (ev.type === 'run.paused' || ev.type === 'run.resumed') {
    $('pause').dataset.mode = '';
    if (isLive(ev)) { announce(ev.type === 'run.paused' ? 'Research paused.' : 'Research resumed.'); refreshRuns(); refreshModel(); }
  }
  if (ev.type === 'run.finished' && prev.status !== 'finished') {
    refreshRuns();
    refreshConfig();
    refreshModel();
  }
  scheduleRender();
}

// ---------- render ----------

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

let lastPublished = '';
function render() {
  renderHeader();
  renderEnd();
  renderQuestions();
  human.publish(runId, S.desk, S.status, S.agents);
  feed.render();
  renderNotes();
  renderReportTab();
  desk.render();
  renderAttn();
  $('drawer-count').textContent = String(S.noteOrder.length);
  const open = S.human.openCount;
  const dc = $('desk-count');
  dc.hidden = !open;
  dc.textContent = open ? String(open) : '';
  $('tab-desk').setAttribute('aria-label', open ? `Your desk, ${open} ${open === 1 ? 'question' : 'questions'} open` : 'Your desk');
  const key = runId + '|' + S.status + '|' + (S.usage ? S.usage.calls : 0) + '|' + open;
  if (key !== lastPublished) {
    lastPublished = key;
    store.live = { runId, status: S.status, usage: S.usage, openCount: S.status === 'running' ? open : 0 };
    attention.setOpenCount(S.status === 'running' ? open : 0);
    notify();
  }
}

function runMeta() {
  return store.runs.find((r) => r.id === runId) || null;
}

function setStat(id, text) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
}

function renderHeader() {
  const meta = runMeta();
  const task = S.task || (meta && (meta.title || meta.task)) || '';
  const title = $('live-title');
  const text = headline(task) || 'Loading…';
  if (title.textContent !== text) title.textContent = text;
  title.classList.toggle('clamp-2', !titleExpanded);
  const ex = $('live-expand');
  const long = task.length > 110 || (!titleExpanded && title.scrollHeight > title.clientHeight + 2);
  ex.hidden = !long;
  ex.textContent = titleExpanded ? 'Show less' : 'Show full task';
  ex.setAttribute('aria-expanded', String(titleExpanded));

  const st = statusTag(S.status, S.reason);
  const tagBox = $('live-tag');
  const want = st ? st.label : '';
  if (tagBox.dataset.k !== want) {
    tagBox.dataset.k = want;
    tagBox.replaceChildren(...(st ? [tag(st.label, st.tone)] : []));
  }
  $('live-conn').textContent = connState;

  setStat('st-round', S.round ? `${S.round}${S.maxRounds ? '/' + S.maxRounds : ''}` : '–');
  setStat('st-notes', fmtNum(S.noteOrder.length));
  setStat('st-pages', fmtNum(S.pagesRead));
  setStat('st-score', S.score != null ? `${S.score}/10` : '–');
  renderElapsed();
  const prov = S.provider || (meta && meta.provider) || '';
  const cn = $('live-cloud');
  const cloud = isCloud(prov) && !S.mock;
  const model = S.model || (meta && meta.model) || '';
  const ct = cloud ? (S.status === 'finished' ? `Ran on ${providerLabel(prov)}${model ? ' · ' + model : ''}. Your task, the pages the team read and its notes were sent to ${providerLabel(prov)}.` : cloudNotice(prov, model)) : '';
  cn.hidden = !cloud;
  if (cn.textContent !== ct) cn.textContent = ct;
  const ft = focusSummary(S.focus || (meta && meta.focus));
  const fl = $('live-focus');
  fl.hidden = !ft;
  if (fl.textContent !== ft) fl.textContent = ft;
  const ut = usageText(S.usage || (meta && meta.usage));
  const ul = $('live-usage');
  ul.hidden = !ut;
  const utt = ut ? 'Tokens: ' + ut : '';
  if (ul.textContent !== utt) ul.textContent = utt;
  const going = S.status === 'running' || S.status === 'paused';
  $('stop').disabled = !going;
  $('stop').hidden = S.status === 'finished';
  const pb = $('pause');
  pb.hidden = !going;
  const mode = S.status === 'paused' ? 'play' : 'pause';
  if (pb.dataset.mode !== mode) {
    pb.dataset.mode = mode;
    pb.querySelector('use').setAttribute('href', '#i-' + mode);
    pb.querySelector('.btn-label').textContent = mode === 'play' ? 'Resume' : 'Pause';
    pb.classList.toggle('btn--primary', mode === 'play');
    pb.disabled = false;
  }
}

function renderElapsed() {
  const start = Date.parse(S.startedAt || (runMeta() && runMeta().startedAt));
  if (!Number.isFinite(start)) { setStat('st-elapsed', '–'); return; }
  const end = S.status === 'finished' ? Date.parse(S.finishedAt) : S.status === 'paused' ? Date.parse(S.pausedAt) : Date.now();
  setStat('st-elapsed', fmtDuration(Math.max(0, (Number.isFinite(end) ? end : Date.now()) - start - (S.pausedMs || 0))));
}

function hasReportNow() {
  const meta = runMeta();
  return S.reportVersion > 0 || S.reportChars > 0 || !!(meta && meta.reportChars > 0);
}

let endShown = '';
function renderEnd() {
  const box = $('live-end');
  if (S.status === 'paused') {
    const pk = runId + '|paused|' + S.pauseReason + '|' + S.message;
    box.hidden = false;
    if (pk === endShown) return;
    endShown = pk;
    box.className = 'live-end live-end--orange';
    const pt = h('div', 'live-end-text');
    pt.append(h('h2', 'state-title', 'Research paused'));
    pt.append(h('p', '', pauseText(S.pauseReason, S.message)));
    const pa = h('div', 'actions');
    if (hasReportNow()) pa.append(link('Read the report so far', '#/report/' + encodeURIComponent(runId), 'btn', 'doc'));
    box.replaceChildren(pt, pa);
    return;
  }
  if (S.status !== 'finished') { box.hidden = true; endShown = ''; return; }
  const key = runId + '|' + S.reason + '|' + hasReportNow();
  box.hidden = false;
  if (key === endShown) return;
  endShown = key;
  const st = statusTag('finished', S.reason);
  box.className = 'live-end live-end--' + st.tone;
  const text = h('div', 'live-end-text');
  text.append(h('h2', 'state-title', headline(S.reason === 'done' ? 'Research finished' : S.reason === 'error' ? 'Research failed' : 'Research ended early')));
  text.append(h('p', '', reasonText(S.reason, S.message)));
  const acts = h('div', 'actions');
  if (hasReportNow()) acts.append(link('Read report', '#/report/' + encodeURIComponent(runId), 'btn btn--primary', 'doc'));
  if (S.reason !== 'done') acts.append(link('Start again', '#/new/' + encodeURIComponent(runId), 'btn', 'again'));
  acts.append(link('New research', '#/new', 'btn', 'new'));
  box.replaceChildren(text, acts);
}

async function pauseOrResume() {
  if (!runId) return;
  const b = $('pause');
  const resume = S.status === 'paused';
  if (!resume && S.status !== 'running') return;
  b.disabled = true;
  try {
    await api(`/runs/${encodeURIComponent(runId)}/${resume ? 'resume' : 'pause'}`, { method: 'POST', body: '{}' });
    announce(resume ? 'Resuming the research.' : 'Pausing. The team finishes the step it is in.');
    if (resume) { refreshRuns(); refreshModel(); }
    else b.querySelector('.btn-label').textContent = 'Pausing…';
  } catch (e) {
    announce((resume ? 'Could not resume: ' : 'Could not pause: ') + e.message);
    b.disabled = false;
  }
  if (resume) b.disabled = false;
}

async function stop() {
  if (!runId || (S.status !== 'running' && S.status !== 'paused')) return;
  const ok = await confirmDialog({
    title: 'Stop this research?',
    body: S.status === 'paused' ? 'The run ends here and cannot be resumed. The report so far is kept.' : 'The team finishes its current step and stops. The report so far is kept.',
    confirm: 'Stop research',
  });
  if (!ok) { $('stop').focus(); return; }
  $('stop').disabled = true;
  try { await api(`/runs/${encodeURIComponent(runId)}/stop`, { method: 'POST' }); }
  catch (e) { announce('Could not stop: ' + e.message); $('stop').disabled = false; }
}

// ----- the person: attention banner, sending, continuing -----

let attnShown = '';
/** "The team has 2 questions before it starts · continues by itself in 1:42", only while the team waits and the run is going. */
function renderAttn() {
  const text = S.status === 'running' ? bannerText(S.human) : null;
  const box = $('attn');
  box.hidden = !text;
  if (!text) { attnShown = ''; return; }
  if (text !== attnShown) { attnShown = text; $('attn-text').textContent = text; }
  $('attn-answer').hidden = S.human.openCount === 0;
}

async function startNow() {
  const b = $('attn-start');
  b.disabled = true;
  try { await human.startNow(runId); afterHumanSend(); }
  catch (e) { announce('Could not start: ' + e.message); }
  b.disabled = false;
}

/** After something was sent: if the event stream has gone quiet (a finished run), look again for what the server recorded. */
function afterHumanSend() {
  const seq = S.lastSeq;
  const mine = runId;
  setTimeout(() => {
    if (mine !== runId || S.lastSeq !== seq) return;
    if (es) { es.onmessage = es.onerror = es.onopen = null; es.close(); es = null; }
    openStream(S.lastSeq);
  }, 1200);
}

function continued(id) {
  refreshRuns();
  if (id) navigate('#/live/' + encodeURIComponent(id));
  else announce('The research continues with your comments.');
}

// ----- filters and questions -----

function toggleFilter(id) {
  if (id === 'human') { selectTab('desk', true); desk.focusFirst(); return; } // the person's desk opens Your desk, it is not a filter
  setFilter(filter === id ? null : id);
}
function setFilter(id) { filter = id; office.setFilter(id); scheduleRender(); }

let questionsRef = null;
let followupsRef = null;
function renderQuestions() {
  if (questionsRef === S.questions && followupsRef === S.followups) return;
  questionsRef = S.questions;
  followupsRef = S.followups;
  const box = $('questions');
  box.hidden = !S.questions.length;
  if (!S.questions.length) return;
  const ol = h('ol');
  for (const q of S.questions) ol.append(h('li', '', q));
  // questions a scout added in this round because one of its notes raised them
  for (const f of S.followups || []) {
    const li = h('li');
    li.append(h('span', 'lens', 'Follow-up'), ' ' + f.question);
    if (f.fromNoteId) li.title = 'Raised by ' + f.fromNoteId;
    ol.append(li);
  }
  box.replaceChildren(h('h2', 'section-title', 'This round asks'), ol);
}

// ----- drawer -----

let notesKey = '';
let lensOptionsKey = '';

function renderNotes() {
  const lenses = [...new Set(S.noteOrder.map((id) => S.notes[id].lens).filter(Boolean))].sort();
  const lk = lenses.join(',');
  const lensSel = $('f-lens');
  if (lk !== lensOptionsKey) {
    lensOptionsKey = lk;
    const keep = lensSel.value;
    const frag = document.createDocumentFragment();
    const all = h('option', '', 'All lenses'); all.value = '';
    frag.append(all);
    for (const l of lenses) { const o = h('option', '', lensLabel(l)); o.value = l; frag.append(o); }
    lensSel.replaceChildren(frag);
    lensSel.value = lenses.includes(keep) ? keep : '';
  }
  const fl = lensSel.value;
  const fv = $('f-verdict').value;
  const key = S.runId + '|' + S.notesVersion + '|' + fl + '|' + fv;
  if (key === notesKey) return;
  notesKey = key;
  const ul = $('notes');
  const frag = document.createDocumentFragment();
  let n = 0;
  for (const id of S.noteOrder) {
    const note = S.notes[id];
    if (fl && note.lens !== fl) continue;
    if (fv && (fv === 'none' ? note.verdict : note.verdict !== fv)) continue;
    n++;
    const li = h('li');
    const b = h('button', 'nrow');
    b.type = 'button';
    // the title leads; one quiet line under it says where the note comes from; tags only when they say something
    const top = h('span', 'ntitle', note.title);
    const meta = h('span', 'nrow-meta');
    const host = hostOf(note.url);
    const when = note.published ? note.published.slice(0, 10) : '';
    const src = h('span', 'nsrc');
    src.append(h('span', 'nid', note.noteId));
    for (const part of [note.lens ? lensLabel(note.lens) : '', host, when]) if (part) src.append(' · ' + part);
    meta.append(src);
    if (note.verdict) meta.append(verdictTag(note.verdict));
    if (note.vendorClaim) meta.append(vendorTag());
    if (note.followupOf) meta.append(tag('Follow-up', 'blue', 'Researched because ' + note.followupOf + ' raised a question'));
    const marks = marksOf(S, id);
    if (marks.pinned) meta.append(tag('Pinned', 'purple', 'You marked this note as important, and the editor pinned it.'));
    if (marks.count) meta.append(tag(marks.tags.length ? 'You: ' + marks.tags.map((t) => TAG_LABEL[t].toLowerCase()).join(', ') : 'You commented', marks.tags.includes('weak-source') ? 'orange' : 'blue', 'Flagged by you'));
    b.append(top, meta);
    b.addEventListener('click', () => openNote(runId, id, b));
    li.append(b);
    frag.append(li);
  }
  if (!n) frag.append(h('li', 'empty muted', S.noteOrder.length ? 'No notes match these filters.' : 'The drawer is empty. Scouts save notes here.'));
  ul.replaceChildren(frag);
}

// ----- report tab -----

let reportRunShown = null;
let reportVersionShown = -1;
function renderReportTab() {
  const fullLink = $('open-full');
  fullLink.href = runId ? '#/report/' + encodeURIComponent(runId) : '#/library';
  fullLink.hidden = !hasReportNow();
  if (reportRunShown === S.runId && reportVersionShown === S.reportVersion) return;
  reportRunShown = S.runId;
  reportVersionShown = S.reportVersion;
  loadReport();
}

async function loadReport() {
  const el = $('report');
  const mine = runId;
  if (!mine) { el.replaceChildren(h('p', 'muted', 'No report yet.')); return; }
  try {
    const text = await (await api(`/runs/${encodeURIComponent(mine)}/report`)).text();
    if (mine !== runId) return;
    const top = el.scrollTop;
    if (!text.trim()) el.replaceChildren(h('p', 'muted', 'No report yet. The editor writes the first draft after round one.'));
    else el.replaceChildren(buildReportDoc(text, { dropTitle: true, idPrefix: 'lr-', onNote: (id, b) => openNote(mine, id, b), ...reportOpts(mine, { name: (id) => nameOf(S, id) || 'The team', openNote }) }).frag);
    el.scrollTop = top;
  } catch (e) {
    if (mine === runId) el.replaceChildren(stateBox('error', 'Could not load the report: ' + e.message, { label: 'Retry', onClick: () => { reportVersionShown = -1; scheduleRender(); } }));
  }
}

// ----- tabs -----

export function selectTab(name, focus) {
  for (const t of TABS) {
    const on = t === name;
    const b = $('tab-' + t);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
    $('pane-' + t).hidden = !on;
    if (on && focus) b.focus();
  }
  if (name === 'feed') feed.show();
  if (name === 'desk') desk.render();
}

export function showLive() {
  scheduleRender();
}
