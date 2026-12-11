// REPORT READER: one comfortable column, a sticky table of contents, citations that open a note panel.
import { h, btn, link, icon, api, store, announce, headline, stateBox, runTitle, runDuration, fmtDate, fmtDuration, fmtNum, depthParts, runStatusTag, go, scroller, refreshRuns, isCloud, providerLabel, usageText } from './core.js';
import { buildReportDoc } from './reportdoc.js';
import { openNote as openSourceNote } from './notepanel.js';
import { attach as attachNotes, closeNotesPanel } from './annotate.js';
import * as human from './human.js';
import { reportOpts, continueBar } from './human-ui.js';

let root = null;
let cur = null; // { id, md, run, toc, loaded }
let spy = null;
let tocMq = null;
let notes = null; // the reader's own highlights and notes (annotate.js)

/** The source-note panel is modal and wins over My notes: opening a citation closes the My notes list first. */
function openNote(runId, noteId, trigger) {
  closeNotesPanel();
  openSourceNote(runId, noteId, trigger);
}

export function initReport(el) { root = el; }

function detachNotes() { if (notes) { notes.destroy(); notes = null; } }

/** Title of the report that is on screen, for document.title. */
export const reportTitle = () => (cur && cur.title) || '';

export function hideReport() {
  if (spy) { scroller().removeEventListener('scroll', spy); spy = null; }
}

export async function showReport(id, sectionSlug) {
  if (cur && cur.id === id && cur.loaded && cur.run.status !== 'running') {
    if (sectionSlug) scrollToSection(sectionSlug);
    startSpy();
    return;
  }
  cur = { id, loaded: false };
  detachNotes();
  root.replaceChildren(shell(h('p', 'muted', 'Loading…')));
  await load(id, sectionSlug);
}

function shell(...kids) {
  const wrap = h('div', 'reader');
  wrap.append(...kids);
  return wrap;
}

function backLink() {
  return link('Library', '#/library', 'back', 'chev-left');
}

async function load(id, sectionSlug) {
  const mine = cur;
  let run = store.runs.find((r) => r.id === id) || null;
  let md = '';
  try {
    const [meta, text] = await Promise.all([
      run ? Promise.resolve(run) : api('/runs/' + encodeURIComponent(id)).then((r) => r.json()),
      api('/runs/' + encodeURIComponent(id) + '/report').then((r) => r.text()),
      human.load(id).catch(() => null), // what you said to this run: the "you" markers, the comments on sections
    ]);
    run = meta;
    md = text;
  } catch (e) {
    if (cur !== mine) return;
    cur = null;
    const missing = e.status === 404;
    root.replaceChildren(shell(
      backLink(),
      missing
        ? stateBox('empty', 'This report does not exist. It may have been deleted.', { label: 'Back to library', onClick: () => go('#/library') })
        : stateBox('error', e.message, { label: 'Retry', onClick: () => showReport(id, sectionSlug) }),
    ));
    return;
  }
  if (cur !== mine) return;
  mine.run = run;
  mine.md = md;
  mine.loaded = true;
  render(sectionSlug);
}

function render(sectionSlug) {
  detachNotes();
  const { id, run, md } = cur;
  if (!md.trim()) {
    root.replaceChildren(shell(
      backLink(),
      stateBox('empty', run.status === 'running' ? 'This research has no report yet. The editor writes the first draft after round one.' : 'This run has no report.'),
      run.status === 'running' ? link('Open live view →', '#/live', 'btn btn--primary') : link('Back to library', '#/library', 'btn btn--outline'),
    ));
    return;
  }
  const doc = buildReportDoc(md, {
    dropTitle: true,
    idPrefix: 'sec-',
    onNote: (nid, b) => openNote(id, nid, b),
    ...reportOpts(id, { openNote }),
  });
  cur.toc = doc.toc;
  const title = run.title || doc.title || runTitle(run);
  cur.title = title;
  document.title = title + ' · Local Research Agents';

  const head = h('header', 'reader-head');
  head.append(backLink());
  const h1 = h('h1', 'ptitle reader-title', headline(title));
  h1.tabIndex = -1;
  head.append(h1);

  const dur = runDuration(run);
  const d = depthParts(run);
  const bits = [
    fmtDate(run.startedAt),
    run.status === 'running' ? 'Running' : dur != null ? fmtDuration(dur) : '',
    run.round ? `${run.round}${run.maxRounds ? '/' + run.maxRounds : ''} rounds` : d.main,
    typeof run.noteCount === 'number' ? fmtNum(run.noteCount) + ' notes' : '',
    run.lastScore != null ? `Score ${run.lastScore}/10` : '',
    isCloud(run.provider) ? providerLabel(run.provider) + (run.model ? ' · ' + run.model : '') : run.model || '',
  ].filter((x) => x && x !== '–');
  const meta = h('div', 'meta-line');
  meta.append(runStatusTag(run), h('p', '', bits.join(' · ')));
  head.append(meta);
  const ut = usageText(run.usage);
  if (ut) head.append(h('p', 'usage-line', 'Tokens: ' + ut));

  if (run.task && run.task.trim() && run.task.trim() !== title.trim()) {
    const t = h('p', 'task-line');
    t.append(h('span', 'task-key', 'Task'), run.task);
    head.append(t);
  }
  if (run.task && run.task.trim()) {
    // opens New research with this run's task, context and settings filled in; nothing starts by itself
    const again = h('p', 'task-again');
    again.append(link('Start again with this task', '#/new/' + encodeURIComponent(id), 'textlink', 'again'));
    head.append(again);
  }

  // floating glass capsule: stays in view while the report scrolls
  const bar = h('div', 'reader-bar');
  const actions = h('div', 'capsule reader-actions');
  actions.setAttribute('role', 'toolbar');
  actions.setAttribute('aria-label', 'Report actions');
  const dl = link('Download', `/api/runs/${encodeURIComponent(id)}/report?download=1`, 'capbtn', 'download');
  dl.setAttribute('download', '');
  dl.title = 'Download the report as Markdown';
  const copy = btn('Copy', 'capbtn', null, 'copy');
  copy.title = 'Copy the report as Markdown';
  const copied = h('span', 'copy-status');
  copied.setAttribute('role', 'status');
  copy.addEventListener('click', async () => {
    const ok = await copyText(md);
    copied.textContent = ok ? 'Markdown copied to the clipboard.' : 'Copy failed. Select the report text and copy it by hand.';
    copy.querySelector('.btn-label').textContent = ok ? 'Copied' : 'Copy';
    clearTimeout(copied._t);
    copied._t = setTimeout(() => { copied.textContent = ''; copy.querySelector('.btn-label').textContent = 'Copy'; }, 4000);
  });
  const print = btn('Print', 'capbtn', () => window.print(), 'print');
  const sep = h('span', 'capsep');
  sep.setAttribute('aria-hidden', 'true');
  actions.append(dl, copy, print, sep, faceControl());
  bar.append(actions, copied);

  const body = h('div', 'reader-body');
  const article = h('article', 'prose prose--reader');
  article.setAttribute('aria-label', 'Report');
  article.append(doc.frag);

  const toc = h('nav', 'toc');
  toc.setAttribute('aria-label', 'Contents');
  const det = h('details', 'toc-details');
  det.open = true;
  det.append(h('summary', '', 'Contents'));
  const ol = h('ol');
  for (const t of doc.toc) {
    const li = h('li');
    const a = h('a', '', headline(t.text));
    a.href = `#/report/${encodeURIComponent(id)}/${t.id.replace(/^sec-/, '')}`;
    a.dataset.sec = t.id;
    li.append(a);
    ol.append(li);
  }
  det.append(ol);
  toc.append(det);
  if (!doc.toc.length) toc.hidden = true;
  if (tocMq) tocMq.removeEventListener('change', tocMq._fn);
  tocMq = window.matchMedia('(max-width: 1100px)');
  tocMq._fn = () => { det.open = !tocMq.matches; };
  tocMq.addEventListener('change', tocMq._fn);
  tocMq._fn();

  body.append(article, toc);
  const cbar = continueBar(id, { onContinued: (nid) => { refreshRuns(); if (nid) go('#/live/' + encodeURIComponent(nid)); else announce('The research continues with your comments.'); } });
  const reader = shell(head, cbar, bar, body);
  root.replaceChildren(reader);
  notes = attachNotes({ runId: id, article, reader, actions });
  if (sectionSlug) scrollToSection(sectionSlug);
  else { scroller().scrollTo(0, 0); if (document.documentElement.dataset.navigated === '1') h1.focus({ preventScroll: true }); }
  startSpy();
  announce('Report loaded: ' + title);
}

const FACE_KEY = 'woa.readFace';

function setFace(face) {
  document.documentElement.dataset.read = face;
  try { localStorage.setItem(FACE_KEY, face); } catch { /* private mode: the choice just is not remembered */ }
}

/** "Aa" switch between the serif and the sans reading face. The choice is kept in localStorage. */
function faceControl() {
  const grp = h('div', 'facectl');
  grp.setAttribute('role', 'group');
  grp.setAttribute('aria-label', 'Reading face');
  const mk = (face, label) => {
    const b = h('button', 'capbtn face face--' + face, 'Aa');
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => { setFace(face); sync(); });
    return b;
  };
  const serif = mk('serif', 'Serif reading face');
  const sans = mk('sans', 'Sans reading face');
  const sync = () => {
    const cur = document.documentElement.dataset.read === 'sans' ? 'sans' : 'serif';
    serif.setAttribute('aria-pressed', String(cur === 'serif'));
    sans.setAttribute('aria-pressed', String(cur === 'sans'));
  };
  sync();
  grp.append(serif, sans);
  return grp;
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  try {
    const ta = h('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch { return false; }
}

export function scrollToSection(slugText) {
  const el = document.getElementById('sec-' + slugText);
  if (!el) return;
  el.tabIndex = -1;
  el.scrollIntoView({ block: 'start', behavior: 'auto' });
  el.focus({ preventScroll: true });
  markCurrent(el.id);
}

function markCurrent(secId) {
  for (const a of root.querySelectorAll('.toc a')) {
    if (a.dataset.sec === secId) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
  }
}

function startSpy() {
  hideReport();
  if (!cur || !cur.toc || !cur.toc.length) return;
  let queued = false;
  spy = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      if (!cur || !cur.toc) return;
      let current = null;
      const sc = scroller();
      const end = sc.scrollTop > 0 && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4;
      for (const t of cur.toc) {
        const el = document.getElementById(t.id);
        if (el && el.getBoundingClientRect().top <= 160) current = t.id;
      }
      if (end) current = cur.toc[cur.toc.length - 1].id;
      markCurrent(current);
    });
  };
  scroller().addEventListener('scroll', spy, { passive: true });
  spy();
}

/** Called by the router when the run behind the open report was deleted elsewhere. */
export function forgetReport() { cur = null; hideReport(); detachNotes(); }
