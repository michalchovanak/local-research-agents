// LIBRARY: every run that has a report, newest first, with search, a status filter and row actions.
import { h, icon, btn, link, iconBtn, iconLink, api, store, subscribe, refreshRuns, announce, confirmDialog, headline, stateBox, runTitle, runDuration, fmtDate, fmtDuration, fmtNum, hasReport, depthParts, runStatusTag } from './core.js';

let root = null;
let ui = null;
let query = '';
let statusFilter = 'all';
let delError = '';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'done', label: 'Done' },
  { id: 'early', label: 'Stopped early' },
  { id: 'running', label: 'Running' },
];

function matches(r, f) {
  if (f === 'all') return true;
  if (f === 'running') return r.status === 'running';
  if (f === 'done') return r.status === 'finished' && r.reason === 'done';
  return r.status === 'finished' && r.reason !== 'done' && r.reason !== 'error';
}
const matchesStatus = (r) => matches(r, statusFilter);

export function initLibrary(el) {
  root = el;
  subscribe(() => { if (!root.hidden) update(); });
}

export function showLibrary() {
  if (!ui) build();
  update();
}

function build() {
  const wrap = h('div', 'page page--wide library');
  const h1 = h('h1', 'ptitle', headline('Library'));
  h1.tabIndex = -1;
  const tools = h('div', 'lib-tools');
  const sw = h('div', 'field field--search');
  const lab = h('label', 'sr', 'Search reports');
  lab.htmlFor = 'lib-search';
  const input = h('input');
  input.type = 'search';
  input.id = 'lib-search';
  input.placeholder = 'Search';
  input.autocomplete = 'off';
  input.addEventListener('input', () => { query = input.value; update(); });
  sw.append(lab, icon('search', 'field-icon'), input);
  const chips = h('div', 'segmented');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Filter by status');
  tools.append(sw, chips);
  const count = h('p', 'lib-count muted');
  count.setAttribute('role', 'status');
  const body = h('div', 'lib-body');
  wrap.append(h1, tools, count, body);
  root.replaceChildren(wrap);
  ui = { h1, input, chips, count, body };
}

function sortRuns(list) {
  return list.slice().sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0));
}

function renderChips(withReport) {
  const frag = document.createDocumentFragment();
  for (const f of FILTERS) {
    const n = withReport.filter((r) => matches(r, f.id)).length;
    const b = h('button', 'seg', f.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(statusFilter === f.id));
    b.append(h('span', 'seg-count', String(n)));
    b.addEventListener('click', () => { statusFilter = f.id; update(); });
    frag.append(b);
  }
  ui.chips.replaceChildren(frag);
}

function update() {
  if (!ui) return;
  if (!store.runsLoaded) { ui.count.textContent = ''; ui.body.replaceChildren(h('p', 'muted', 'Loading…')); ui.chips.replaceChildren(); return; }
  if (store.runsError) {
    ui.count.textContent = '';
    ui.chips.replaceChildren();
    ui.body.replaceChildren(stateBox('error', store.runsError, { label: 'Retry', onClick: refreshRuns }));
    return;
  }
  const all = sortRuns(store.runs);
  const withReport = all.filter(hasReport);
  const without = all.filter((r) => !hasReport(r));
  renderChips(withReport);

  const q = query.trim().toLowerCase();
  const shown = withReport.filter((r) => matchesStatus(r) && (!q || (runTitle(r) + ' ' + (r.task || '')).toLowerCase().includes(q)));

  const frag = document.createDocumentFragment();
  if (delError) frag.append(stateBox('error', delError));
  if (!withReport.length) {
    ui.count.textContent = '';
    const empty = h('div', 'state state--empty');
    empty.append(h('h2', 'state-title', 'No reports yet'), h('p', 'state-text', 'Finished research shows up here, ready to read, download or delete. Start your first one.'));
    empty.append(link('New research', '#/new', 'btn btn--primary', 'new'));
    frag.append(empty);
  } else if (!shown.length) {
    ui.count.textContent = '0 reports';
    frag.append(stateBox('empty', q ? `No report matches “${query.trim()}”.` : 'No reports with this status.', { label: 'Clear filters', onClick: () => { query = ''; statusFilter = 'all'; ui.input.value = ''; update(); } }));
  } else {
    ui.count.textContent = shown.length === 1 ? '1 report' : shown.length + ' reports';
    frag.append(table(shown, 'Reports', true));
  }
  if (without.length) {
    const det = h('details', 'unfinished');
    if (ui.unfinishedOpen) det.open = true;
    det.addEventListener('toggle', () => { ui.unfinishedOpen = det.open; });
    det.append(h('summary', '', `Unfinished runs (${without.length})`));
    det.append(h('p', 'help', 'These runs ended without a report, for example after an error or an early stop.'));
    det.append(table(without, 'Unfinished runs', false));
    frag.append(det);
  }
  ui.body.replaceChildren(frag);
}

function cell(label, ...kids) {
  const td = h('td');
  td.dataset.label = label;
  td.append(...kids);
  return td;
}

function numCell(label, ...kids) {
  const td = cell(label, ...kids);
  td.className = 'num';
  return td;
}

function table(list, caption, reports) {
  const t = h('table', 'ltable');
  t.append(h('caption', 'sr', caption));
  const hr = h('tr');
  for (const c of ['Report', 'Date', 'Depth', 'Duration', 'Notes', 'Score', 'Status', 'Actions']) {
    const th = h('th', c === 'Actions' ? 'sr' : (c === 'Notes' || c === 'Score' ? 'num' : ''), c);
    th.scope = 'col';
    hr.append(th);
  }
  const thead = h('thead');
  thead.append(hr);
  t.append(thead);
  const tb = h('tbody');
  for (const r of list) tb.append(row(r, reports));
  t.append(tb);
  return t;
}

function row(r, reports) {
  const tr = h('tr');
  tr.dataset.id = r.id;
  const title = runTitle(r);
  const open = h('a', 'ltitle clamp-2', title);
  open.href = r.status === 'running' ? '#/live' : reports ? '#/report/' + encodeURIComponent(r.id) : '#/live/' + encodeURIComponent(r.id);
  const first = h('td', 'c-title');
  first.dataset.label = 'Report';
  first.append(open);
  if (r.model) first.append(h('span', 'lsub', r.model + (r.mock ? ' · mock' : '')));
  else if (r.mock) first.append(h('span', 'lsub', 'Mock run'));
  tr.append(first);
  tr.append(cell('Date', fmtDate(r.startedAt)));
  const d = depthParts(r);
  tr.append(cell('Depth', d.main, ...(d.sub ? [h('span', 'lsub', d.sub)] : [])));
  tr.append(cell('Duration', r.status === 'running' ? 'Running' : fmtDuration(runDuration(r))));
  tr.append(numCell('Notes', typeof r.noteCount === 'number' ? fmtNum(r.noteCount) : '–', ...(typeof r.usableNoteCount === 'number' ? [h('span', 'lsub', fmtNum(r.usableNoteCount) + ' usable')] : [])));
  tr.append(numCell('Score', r.lastScore != null ? `${r.lastScore}/10` : '–'));
  const st = h('td');
  st.dataset.label = 'Status';
  st.append(runStatusTag(r));
  tr.append(st);

  const act = h('td', 'c-actions');
  act.dataset.label = '';
  const g = h('div', 'actions');
  if (reports) {
    g.append(iconLink('doc', 'Open report: ' + title, open.getAttribute('href')));
    const dl = iconLink('download', 'Download as Markdown: ' + title, `/api/runs/${encodeURIComponent(r.id)}/report?download=1`);
    dl.setAttribute('download', '');
    g.append(dl);
  } else {
    g.append(iconLink('doc', 'View the log of: ' + title, open.getAttribute('href')));
  }
  if (r.status !== 'running') {
    const del = iconBtn('trash', 'Delete: ' + title, () => remove(r, del));
    del.classList.add('iconbtn--danger');
    g.append(del);
  }
  act.append(g);
  tr.append(act);
  return tr;
}

async function remove(r, trigger) {
  const title = runTitle(r);
  const ok = await confirmDialog({
    title: hasReport(r) ? 'Delete this report?' : 'Delete this run?',
    body: `“${title.length > 120 ? title.slice(0, 119) + '…' : title}” and its notes will be removed from this computer. This cannot be undone.`,
    confirm: 'Delete',
    tone: 'danger',
  });
  if (!ok) { if (trigger.isConnected) trigger.focus(); return; }
  delError = '';
  try {
    await api('/runs/' + encodeURIComponent(r.id), { method: 'DELETE' });
    announce('Deleted: ' + title + '.');
  } catch (e) {
    delError = 'Could not delete the report: ' + e.message;
  }
  await refreshRuns();
  update();
  if (ui) { const next = ui.body.querySelector('tbody a.ltitle') || ui.input; next.focus(); }
}
