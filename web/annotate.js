// "My notes" in the report reader: highlights with notes, notes on sections, a note on the whole report, a side list,
// autosave. The reader's own annotations on a finished report (not the engine's source notes n001..., and not the
// requester comments of a live run). The anchoring rules are in annot.js; the page work is in annot-dom.js.
import './annot-icons.js';
import { h, btn, icon, iconBtn, announce, store, notify } from './core.js';
import { COLOURS, LIMITS, makeAnchor, makeSectionAnchor, resolveAll } from './annot.js';
import { domModel, selectionToOffsets, clearMarks, paint, firstMark } from './annot-dom.js';

const COLOUR_LABEL = { yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink' };
const COLOUR_KEY = 'woa.annColour';
const PRINT_KEY = 'woa.annPrintNotes';
const SAVE_DELAY = 700;

let active = null;

/** Closes the My notes list. The source-note panel calls this when it opens: it is modal and wins (see attach). */
export function closeNotesPanel() { if (active) active.closePanel(); }

const store_ = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* not remembered */ } },
};
const newId = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const excerpt = (s, n) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t; };
const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Attaches the notes to a rendered report.
 * o = { runId, article, reader (root element), actions (the toolbar capsule), title, filename (for downloads) }
 * Rule between the two side panels: the source-note panel is modal (the page behind it is inert), so it wins: opening a
 * citation closes My notes (closeNotesPanel), and My notes stays closed afterwards until its button is pressed again.
 * Both panels never show at the same time.
 */
export function attach(o) {
  if (active) active.destroy();
  const { runId, article, reader, actions } = o;
  const url = `/runs/${encodeURIComponent(runId)}/annotations`;
  const S = {
    loaded: false, loadError: '', rev: 0, reportNote: '', list: [], colour: COLOURS.includes(store_.get(COLOUR_KEY)) ? store_.get(COLOUR_KEY) : 'yellow',
    dirty: false, saving: false, error: '', status: '', removed: null, deleted: new Set(),
  };
  let model = domModel(article);
  let resolved = [];
  let marks = new Map();
  let pending = null; // the selection the floating control works on: { start, end }
  let pop = null; // { el, id, kind, anchor, opener, ... }
  let panel = null;
  let saveTimer = 0;
  let selTimer = 0;
  let statusTimer = 0;
  const offs = [];
  article.tabIndex = -1;
  const on = (t, ev, fn, opt) => { t.addEventListener(ev, fn, opt); offs.push(() => t.removeEventListener(ev, fn, opt)); };

  // ---------- toolbar buttons ----------
  const countEl = h('span', 'ann-count');
  const notesBtn = h('button', 'capbtn capbtn--notes');
  notesBtn.type = 'button';
  notesBtn.setAttribute('aria-haspopup', 'dialog');
  notesBtn.setAttribute('aria-expanded', 'false');
  notesBtn.append(icon('note'), h('span', 'btn-label', 'My notes'), countEl);
  notesBtn.addEventListener('click', () => (panel ? closePanel(true) : openPanel()));

  const exportBtn = h('button', 'capbtn capbtn--export');
  exportBtn.type = 'button';
  exportBtn.setAttribute('aria-haspopup', 'menu');
  exportBtn.setAttribute('aria-expanded', 'false');
  exportBtn.title = 'Download my notes';
  exportBtn.setAttribute('aria-label', 'Export my notes');
  exportBtn.append(icon('download'), h('span', 'btn-label', 'Export notes'), icon('chev-down', 'ic-small'));
  const menu = h('div', 'annmenu');
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  const dlLink = (label, file, sub) => {
    const a = h('a', 'annmenu-item');
    a.setAttribute('role', 'menuitem');
    a.href = `/api/runs/${encodeURIComponent(runId)}/${file}?download=1`;
    a.setAttribute('download', '');
    a.append(h('span', 'annmenu-t', label), h('span', 'annmenu-s', sub));
    a.addEventListener('click', () => { flush(); closeMenu(); });
    return a;
  };
  menu.append(
    dlLink('Download my notes (.md)', 'my-notes.md', 'Your highlights and notes, by section'),
    dlLink('Download report with my notes (.md)', 'report-with-notes.md', 'The report with ==highlights== and notes in place'),
  );
  const menuWrap = h('span', 'annmenu-wrap');
  menuWrap.append(exportBtn, menu);
  function closeMenu(returnFocus) {
    if (menu.hidden) return;
    menu.hidden = true;
    exportBtn.setAttribute('aria-expanded', 'false');
    if (returnFocus) exportBtn.focus();
  }
  exportBtn.addEventListener('click', () => {
    if (!menu.hidden) return closeMenu();
    flush();
    menu.hidden = false;
    exportBtn.setAttribute('aria-expanded', 'true');
    menu.querySelector('a').focus();
  });
  menu.addEventListener('keydown', (e) => {
    const items = Array.from(menu.querySelectorAll('a'));
    const i = items.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Tab') closeMenu();
  });
  on(document, 'pointerdown', (e) => { if (!menu.hidden && !menuWrap.contains(e.target)) closeMenu(); });
  const sep = actions.querySelector('.capsep');
  actions.insertBefore(notesBtn, sep);
  actions.insertBefore(menuWrap, sep);

  // ---------- saving ----------
  function setStatus(text, error) {
    S.status = text;
    S.error = error || '';
    for (const el of document.querySelectorAll('.annstatus')) el.textContent = S.error ? '' : text;
    for (const el of document.querySelectorAll('.annerr')) {
      el.hidden = !S.error;
      el.firstChild.textContent = S.error;
    }
    clearTimeout(statusTimer);
    if (text === 'Saved') statusTimer = setTimeout(() => { if (S.status === 'Saved') for (const el of document.querySelectorAll('.annstatus')) el.classList.add('is-quiet'); }, 2500);
    for (const el of document.querySelectorAll('.annstatus')) el.classList.remove('is-quiet');
  }
  const statusNodes = () => {
    const wrap = h('div', 'annsave');
    const st = h('span', 'annstatus');
    st.setAttribute('role', 'status');
    st.textContent = S.error ? '' : S.status;
    const er = h('p', 'annerr');
    er.setAttribute('role', 'alert');
    er.append(h('span'), ' ');
    const retry = btn('Try again', 'btn--small', () => flush(true));
    er.append(retry);
    er.firstChild.textContent = S.error;
    er.hidden = !S.error;
    wrap.append(st, er);
    return wrap;
  };

  function changed() {
    S.dirty = true;
    setStatus('Saving…');
    updateCount();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush(), SAVE_DELAY);
  }

  const body = () => JSON.stringify({ rev: S.rev, reportNote: S.reportNote, annotations: S.list.map(({ id, kind, anchor, colour, note }) => ({ id, kind, anchor, colour, note })) });

  /** One request to the notes route. Keeps the status and the body of a refusal (api() would only keep the message). */
  async function send(method, text) {
    let res;
    try {
      res = await fetch('/api' + url, { method, ...(text !== undefined ? { headers: { 'content-type': 'application/json' }, body: text } : {}) });
    } catch {
      throw new Error('Cannot reach Local Research Agents. Is the app running?');
    }
    let json = null;
    try { json = await res.json(); } catch { /* no body */ }
    return { ok: res.ok, status: res.status, json: json || {} };
  }

  async function flush(force) {
    clearTimeout(saveTimer);
    if (!S.loaded || (!S.dirty && !force)) return;
    if (S.saving) { S.again = true; return; }
    S.saving = true;
    S.dirty = false;
    setStatus('Saving…');
    try {
      const res = await send('PUT', body());
      if (res.ok) {
        const saved = res.json;
        S.rev = saved.rev;
        for (const a of saved.annotations) { const mine = S.list.find((x) => x.id === a.id); if (mine) { mine.createdAt = a.createdAt; mine.updatedAt = a.updatedAt; } }
        S.deleted.clear();
        syncRecord();
        if (!S.dirty) setStatus('Saved');
      } else if (res.status === 409 && res.json.current) {
        // changed in another tab: take over what is new there, keep what is mine, and save again
        mergeFromServer(res.json.current);
        S.dirty = true;
        S.again = true;
      } else {
        S.dirty = true;
        setStatus('', 'Could not save: ' + (res.json.error || res.status) + '. Your text is still here.');
      }
    } catch (e) {
      S.dirty = true;
      setStatus('', 'Could not save: ' + e.message + ' Your text is still here.');
    } finally {
      S.saving = false;
      if (S.again) { S.again = false; flush(true); }
    }
  }
  function mergeFromServer(cur) {
    S.rev = cur.rev;
    for (const a of cur.annotations) if (!S.list.some((x) => x.id === a.id) && !S.deleted.has(a.id)) S.list.push(a);
    if (!S.reportNote.trim() && cur.reportNote) S.reportNote = cur.reportNote;
    repaint();
  }

  /** the library shows the count without a reload */
  function syncRecord() {
    const r = store.runs.find((x) => x.id === runId);
    if (r) { r.annotationCount = total(); notify(); }
  }
  const total = () => S.list.length + (S.reportNote.trim() ? 1 : 0);
  function updateCount() {
    const n = total();
    countEl.textContent = n ? String(n) : '';
    countEl.hidden = !n;
    notesBtn.title = n ? `My notes: ${n} ${n === 1 ? 'item' : 'items'}` : 'My notes and highlights';
    notesBtn.setAttribute('aria-label', n ? `My notes, ${n} ${n === 1 ? 'item' : 'items'}` : 'My notes');
  }
  updateCount();

  // ---------- loading ----------
  async function load() {
    try {
      const res = await send('GET');
      if (!res.ok) throw new Error(res.json.error || String(res.status));
      const d = res.json;
      S.rev = d.rev;
      S.reportNote = d.reportNote || '';
      S.list = d.annotations || [];
      S.loaded = true;
      S.loadError = '';
      if (d.damaged) setStatus('', 'The saved notes file could not be read, so it was set aside and this report starts with no notes.');
      repaint();
      syncRecord();
    } catch (e) {
      S.loadError = e.message;
      updateCount();
    }
  }

  // ---------- painting ----------
  function repaint() {
    const hadFocus = document.activeElement && article.contains(document.activeElement) && document.activeElement.dataset ? document.activeElement.dataset.top : null;
    clearMarks(article);
    model = domModel(article);
    resolved = resolveAll(model, S.list);
    const items = resolved.filter((r) => r.found && r.a.kind === 'highlight').map((r, i) => ({ id: r.a.id, start: r.hit.start, end: r.hit.end, colour: r.a.colour, hasNote: !!r.a.note.trim(), order: Date.parse(r.a.createdAt) || i }));
    marks = paint(model, items);
    model = domModel(article);
    decorate();
    syncSectionButtons();
    updateCount();
    if (panel) drawList();
    if (hadFocus && marks.has(hadFocus)) { const m = firstMark(article, hadFocus); if (m && m.tabIndex === 0) m.focus({ preventScroll: true }); }
    if (pop && pop.anchorId) positionPop();
  }

  function labelFor(a) {
    const note = a.note.trim();
    return `${COLOUR_LABEL[a.colour] || ''} highlight: “${excerpt(a.anchor.quote || '', 90)}”. ${note ? 'Note: ' + excerpt(note, 160) + '.' : 'No note.'} Press Enter to edit.`;
  }
  function decorate() {
    for (const [id, els] of marks) {
      const a = S.list.find((x) => x.id === id);
      if (!a) continue;
      const first = els.find((e) => e.tagName === 'MARK' && e.dataset.top === id);
      if (!first) continue;
      first.tabIndex = 0;
      first.setAttribute('role', 'button');
      first.setAttribute('aria-haspopup', 'dialog');
      first.setAttribute('aria-label', labelFor(a));
    }
  }

  // ---------- selection: the floating control ----------
  const bar = h('div', 'annbar');
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Highlight the selected text');
  bar.setAttribute('aria-keyshortcuts', 'Alt+H');
  bar.hidden = true;
  const barMsg = h('span', 'annbar-msg');
  barMsg.setAttribute('role', 'status');
  const hlBtn = h('button', 'annbar-btn');
  hlBtn.type = 'button';
  hlBtn.append(icon('highlight'), h('span', '', 'Highlight'));
  const noteBtn = h('button', 'annbar-btn');
  noteBtn.type = 'button';
  noteBtn.append(icon('note'), h('span', '', 'Add note'));
  bar.append(hlBtn, noteBtn, barMsg);
  bar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // keep the selection
  hlBtn.addEventListener('click', () => createHighlight(false));
  noteBtn.addEventListener('click', () => createHighlight(true));
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideBar(); }
    else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { const bs = [hlBtn, noteBtn]; const i = bs.indexOf(document.activeElement); if (i >= 0) { e.preventDefault(); bs[(i + (e.key === 'ArrowRight' ? 1 : bs.length - 1)) % bs.length].focus(); } }
  });

  function hideBar() {
    if (bar.contains(document.activeElement)) article.focus({ preventScroll: true });
    bar.hidden = true;
    pending = null;
    if (bar.parentNode) bar.remove();
  }

  function showBar(range, info, message) {
    const hint = !!message;
    pending = hint ? null : { start: info.start, end: info.end };
    hlBtn.hidden = hint;
    noteBtn.hidden = hint;
    barMsg.textContent = message || '';
    barMsg.hidden = !hint;
    bar.classList.toggle('annbar--hint', hint);
    // next to the selection in reading order, so that Tab from the selection reaches it
    const endEl = (range.endContainer.nodeType === 3 ? range.endContainer.parentElement : range.endContainer);
    const block = endEl && endEl.closest ? endEl.closest('p, li, blockquote') : null;
    const top = block ? block.closest('ul, ol, blockquote') || block : null;
    if (top && top.parentNode) top.after(bar); else article.append(bar);
    bar.hidden = false;
    placeBar(range);
  }
  function placeBar(range) {
    const coarse = matchMedia('(max-width: 640px), (pointer: coarse)').matches;
    bar.classList.toggle('annbar--dock', coarse);
    if (coarse) { bar.style.left = ''; bar.style.top = ''; return; }
    const rects = range.getClientRects();
    const r = rects.length ? rects[0] : range.getBoundingClientRect();
    const w = bar.offsetWidth || 220;
    const hgt = bar.offsetHeight || 40;
    let top = r.top - hgt - 10;
    if (top < 8) top = (rects.length ? rects[rects.length - 1].bottom : r.bottom) + 10;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, innerWidth - w - 8));
    bar.style.top = Math.round(top) + 'px';
    bar.style.left = Math.round(left) + 'px';
  }

  function checkSelection() {
    const act = document.activeElement;
    if (act && (bar.contains(act) || (pop && pop.el.contains(act)))) return;
    const sel = getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return hideBar();
    const range = sel.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer) || bar.contains(range.commonAncestorContainer)) return hideBar();
    const info = selectionToOffsets(model, article, range);
    if (!info) return hideBar();
    if (!S.loaded) return showBar(range, info, S.loadError ? 'My notes could not be loaded, so highlighting is off. Reload the page to try again.' : 'My notes are still loading.');
    if (info.outside === 'sources') return showBar(range, info, 'The Sources list cannot be highlighted.');
    if (info.outside === 'heading') return showBar(range, info, 'Headings cannot be highlighted. Use the note button next to a heading to write a note on it.');
    if (!info.blocks.length) return hideBar();
    if (info.sections.length > 1) return showBar(range, info, 'This selection runs across sections. Select text inside one section.');
    const wasHidden = bar.hidden;
    showBar(range, info, '');
    if (kbSel && wasHidden) announce('Text selected. Press Alt+H to reach the Highlight and Add note buttons.');
    kbSel = false;
  }
  const soon = () => { clearTimeout(selTimer); selTimer = setTimeout(checkSelection, 120); };
  on(document, 'selectionchange', soon);
  on(document, 'mouseup', soon);
  let kbSel = false;
  on(document, 'keyup', (e) => { if (e.key.startsWith('Arrow') || e.key === 'Shift' || e.key === 'End' || e.key === 'Home') { kbSel = true; soon(); } });
  on(document, 'touchend', soon);
  on(window, 'resize', () => { if (!bar.hidden) soon(); });
  const scrollEl = document.getElementById('main');
  if (scrollEl) on(scrollEl, 'scroll', () => { if (!bar.hidden && getSelection().rangeCount) placeBar(getSelection().getRangeAt(0)); if (pop) positionPop(); }, { passive: true });

  function createHighlight(withNote) {
    if (!pending) return;
    const a = makeAnchor(model, pending.start, pending.end);
    if (!a) return hideBar();
    if (a.quote.length > LIMITS.quote) { barMsg.textContent = `That is too long to highlight in one go (at most ${LIMITS.quote} characters). Select a shorter part.`; barMsg.hidden = false; hlBtn.hidden = true; noteBtn.hidden = true; return; }
    if (S.list.length >= LIMITS.annotations) { barMsg.textContent = `This report already has ${LIMITS.annotations} highlights and notes. Remove some first.`; barMsg.hidden = false; hlBtn.hidden = true; noteBtn.hidden = true; return; }
    const now = new Date().toISOString();
    const ann = { id: newId(), kind: 'highlight', colour: S.colour, note: '', anchor: a, createdAt: now, updatedAt: now };
    S.list.push(ann);
    getSelection().removeAllRanges();
    hideBar();
    changed();
    repaint();
    announce('Highlighted.');
    if (withNote) openPop(ann.id, { focusNote: true });
    else { const m = firstMark(article, ann.id); if (m && m.tabIndex === 0) m.focus({ preventScroll: true }); }
  }

  // ---------- clicking a highlight ----------
  on(article, 'click', (e) => {
    const m = e.target.closest && e.target.closest('mark.ann');
    if (!m || e.target.closest('button.cite') || e.target.closest('a')) return;
    const sel = getSelection();
    if (sel && !sel.isCollapsed) return;
    openPop(m.dataset.top, { opener: m, ids: m.dataset.ann.split(' ') });
  });
  on(article, 'keydown', (e) => {
    const m = e.target.closest && e.target.closest('mark.ann');
    if (m && e.target === m && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPop(m.dataset.top, { opener: m, ids: m.dataset.ann.split(' ') }); }
  });

  // ---------- the popover: note, colour, remove ----------
  function closePop(returnFocus = true) {
    if (!pop) return;
    const { el, opener, id, section } = pop;
    // an empty note on a section that was never saved leaves nothing behind
    pop = null;
    el.remove();
    document.removeEventListener('pointerdown', onPopOutside, true);
    if (returnFocus) {
      const back = (opener && opener.isConnected ? opener : null) || (id && firstMark(article, id)) || (section != null && sectionBtn(section));
      const target = back && back.tabIndex >= 0 ? back : null;
      if (target) target.focus({ preventScroll: true });
    }
  }
  function onPopOutside(e) {
    if (!pop) return;
    if (pop.el.contains(e.target) || (pop.opener && pop.opener.contains && pop.opener.contains(e.target))) return;
    if (e.target.closest && (e.target.closest('mark.ann') || e.target.closest('.sec-mynote') || e.target.closest('.annpanel'))) { closePop(false); return; }
    closePop(false);
  }

  function annOf(id) { return S.list.find((x) => x.id === id) || null; }

  /**
   * opts: opener (element focus returns to), ids (other highlights under the same click), focusNote,
   * anchorEl (where to put it when there is no mark: a row of the list), section (index) for a heading note.
   */
  function openPop(id, opts = {}) {
    closePop(false);
    if (panel && matchMedia('(max-width: 640px)').matches) closePanel(false);
    hideBar();
    const isSection = opts.section != null;
    const a = isSection ? (opts.id ? annOf(opts.id) : null) : annOf(id);
    if (!isSection && !a) return;
    const el = h('div', 'annpop');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', isSection ? 'My note on the section' : 'Highlight and note');
    const head = h('div', 'annpop-head');
    const title = h('p', 'annpop-quote');
    const closeB = iconBtn('close', 'Close', () => closePop(true));
    head.append(title, closeB);
    el.append(head);

    const ids = opts.ids && opts.ids.length > 1 ? opts.ids : null;
    if (ids) {
      const chooser = h('div', 'annpop-choose');
      chooser.setAttribute('role', 'group');
      chooser.setAttribute('aria-label', 'Highlights at this spot');
      ids.forEach((x, i) => {
        const b = h('button', 'annchip', String(i + 1));
        b.type = 'button';
        b.setAttribute('aria-label', 'Highlight ' + (i + 1) + ' of ' + ids.length);
        b.setAttribute('aria-pressed', String(x === id));
        b.addEventListener('click', () => openPop(x, { ...opts, focusNote: true }));
        chooser.append(b);
      });
      el.append(chooser);
    }

    const ta = h('textarea', 'annpop-note');
    ta.rows = 4;
    ta.maxLength = LIMITS.note;
    ta.placeholder = isSection ? 'Write a note on this section' : 'Write a note';
    ta.setAttribute('aria-label', isSection ? 'My note on the section' : 'My note on this highlight');
    ta.value = a ? a.note : '';
    el.append(ta);

    let swatches = null;
    const foot = h('div', 'annpop-foot');
    if (!isSection) {
      swatches = h('div', 'annswatches');
      swatches.setAttribute('role', 'radiogroup');
      swatches.setAttribute('aria-label', 'Colour');
      const syncSw = () => swatches.querySelectorAll('button').forEach((b) => { const on = b.dataset.colour === annOf(id).colour; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
      for (const c of COLOURS) {
        const b = h('button', 'annsw annsw--' + c);
        b.type = 'button';
        b.setAttribute('role', 'radio');
        b.dataset.colour = c;
        b.setAttribute('aria-label', COLOUR_LABEL[c]);
        b.title = COLOUR_LABEL[c];
        b.addEventListener('click', () => { const cur = annOf(id); if (!cur) return; cur.colour = c; S.colour = c; store_.set(COLOUR_KEY, c); changed(); repaint(); syncSw(); });
        swatches.append(b);
      }
      swatches.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const i = COLOURS.indexOf(annOf(id).colour);
        const n = (i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? COLOURS.length - 1 : 1)) % COLOURS.length;
        swatches.querySelector(`[data-colour="${COLOURS[n]}"]`).click();
        swatches.querySelector(`[data-colour="${COLOURS[n]}"]`).focus();
      });
      syncSw();
      foot.append(swatches);
    }
    const rm = h('button', 'btn btn--small btn--danger');
    rm.type = 'button';
    rm.append(h('span', 'btn-label', isSection ? 'Delete note' : 'Remove'));
    foot.append(rm);
    el.append(foot, statusNodes());

    pop = { el, id: a ? a.id : null, opener: opts.opener || null, section: isSection ? opts.section : null, anchorEl: opts.anchorEl || null, anchorId: !opts.anchorEl ? (a ? a.id : null) : null, kind: isSection ? 'section' : 'highlight' };
    if (isSection) title.textContent = '“' + excerpt(a ? a.anchor.heading : (model.sections[opts.section] || {}).heading || '', 80) + '”';
    else { title.textContent = '“' + excerpt(a.anchor.quote || '', 140) + '”'; title.classList.add('annpop-quote--' + a.colour); }

    ta.addEventListener('input', () => {
      const wasEmpty = pop.id == null;
      let cur = pop.id ? annOf(pop.id) : null;
      if (!cur && isSection) {
        const now = new Date().toISOString();
        const idx = model.sections.findIndex((s, i) => i === pop.section);
        cur = { id: newId(), kind: 'section', colour: 'yellow', note: '', anchor: makeSectionAnchor(model, idx), createdAt: now, updatedAt: now };
        S.list.push(cur);
        pop.id = cur.id;
      }
      if (!cur) return;
      const had = !!cur.note.trim();
      cur.note = ta.value;
      if (isSection && !cur.note.trim()) { S.list = S.list.filter((x) => x.id !== cur.id); S.deleted.add(cur.id); pop.id = null; }
      changed();
      if (had !== !!cur.note.trim() || wasEmpty) repaint();
      else for (const m of marks.get(cur.id) || []) if (m.getAttribute('aria-label')) m.setAttribute('aria-label', labelFor(cur));
    });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); closePop(true); } });
    rm.addEventListener('click', () => {
      const cur = pop.id ? annOf(pop.id) : null;
      const sec = pop.section;
      if (cur) removeAnnotation(cur.id);
      closePop(false);
      const back = sec != null && sectionBtn(sec) ? sectionBtn(sec) : article;
      back.focus({ preventScroll: true });
    });
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); }
      else if (e.key === 'Tab') {
        const items = Array.from(el.querySelectorAll(FOCUSABLE)).filter((x) => !x.hidden && x.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    document.body.append(el);
    document.addEventListener('pointerdown', onPopOutside, true);
    positionPop();
    if (opts.focusNote !== false) ta.focus({ preventScroll: true }); else closeB.focus({ preventScroll: true });
    if (ta.value.length) ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function positionPop() {
    if (!pop) return;
    const el = pop.el;
    const anchor = pop.anchorEl || (pop.id && firstMark(article, pop.id)) || (pop.section != null && sectionBtn(pop.section)) || null;
    if (matchMedia('(max-width: 640px)').matches) { el.style.left = ''; el.style.top = ''; return; }
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const w = el.offsetWidth || 320;
    const hgt = el.offsetHeight || 220;
    let top = r.bottom + 10;
    if (top + hgt > innerHeight - 8) top = Math.max(8, r.top - hgt - 10);
    let left = Math.max(8, Math.min(r.left, innerWidth - w - 8));
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }

  function removeAnnotation(id) {
    const i = S.list.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [gone] = S.list.splice(i, 1);
    S.deleted.add(id);
    S.removed = { ann: gone, index: i };
    changed();
    repaint();
    announce(gone.kind === 'section' ? 'Note deleted.' : 'Highlight removed.');
  }
  function undoRemove() {
    if (!S.removed) return;
    const { ann, index } = S.removed;
    S.removed = null;
    S.deleted.delete(ann.id);
    S.list.splice(Math.min(index, S.list.length), 0, ann);
    changed();
    repaint();
    announce('Restored.');
  }

  // ---------- notes on section headings ----------
  const secBtns = [];
  function sectionBtn(i) { return secBtns[i] || null; }
  function buildSectionButtons() {
    model.sections.forEach((s, i) => {
      const h2 = s.el;
      if (!h2 || !h2.classList.contains('has-tools')) return;
      const b = h('button', 'sec-mynote');
      b.type = 'button';
      b.setAttribute('aria-haspopup', 'dialog');
      b.title = 'My note on this section';
      b.append(icon('note'), h('span', 'sec-count'));
      b.addEventListener('click', () => {
        if (!S.loaded) return;
        if (pop && pop.section === i) return closePop(true);
        const r = resolved.find((x) => x.a.kind === 'section' && x.found && x.section === i);
        openPop(r ? r.a.id : null, { section: i, id: r ? r.a.id : null, opener: b, focusNote: true });
      });
      h2.append(b);
      secBtns[i] = b;
    });
  }
  function syncSectionButtons() {
    model.sections.forEach((s, i) => {
      const b = secBtns[i];
      if (!b) return;
      const has = resolved.some((x) => x.a.kind === 'section' && x.found && x.section === i);
      b.classList.toggle('has-count', has);
      b.setAttribute('aria-label', (has ? 'Edit my note on the section “' : 'Add my note to the section “') + excerpt(s.heading, 80) + '”');
      b.querySelector('.sec-count').textContent = has ? '1' : '';
    });
  }
  buildSectionButtons();

  // ---------- the side list ----------
  function openPanel() {
    if (panel) return;
    closePop(false);
    hideBar();
    const el = h('aside', 'annpanel');
    el.setAttribute('role', 'complementary');
    el.setAttribute('aria-labelledby', 'annpanel-title');
    el.tabIndex = -1;
    const head = h('div', 'annpanel-head');
    const t = h('h2', 'annpanel-title', 'My notes');
    t.id = 'annpanel-title';
    t.tabIndex = -1;
    head.append(t, iconBtn('close', 'Close my notes', () => closePanel(true)));
    const bodyEl = h('div', 'annpanel-body');
    el.append(head, bodyEl);
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pop) { e.preventDefault(); e.stopPropagation(); closePanel(true); } });
    const root = document.getElementById('panel-root') || document.body;
    root.append(el);
    panel = { el, body: bodyEl, title: t };
    notesBtn.setAttribute('aria-expanded', 'true');
    reader.classList.add('reader--notes');
    drawList();
    t.focus({ preventScroll: true });
  }
  function closePanel(returnFocus) {
    if (!panel) return;
    if (pop && pop.anchorEl && panel.el.contains(pop.anchorEl)) closePop(false);
    panel.el.remove();
    panel = null;
    notesBtn.setAttribute('aria-expanded', 'false');
    reader.classList.remove('reader--notes');
    if (returnFocus) notesBtn.focus({ preventScroll: true });
  }

  function drawList() {
    if (!panel) return;
    const keepScroll = panel.body.scrollTop;
    const focusKey = document.activeElement && panel.el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    const frag = document.createDocumentFragment();

    // the whole report
    const whole = h('section', 'annsec');
    const lab = h('label', 'annsec-h', 'Notes on the whole report');
    lab.htmlFor = 'ann-report-note';
    const ta = h('textarea', 'annwhole');
    ta.id = 'ann-report-note';
    ta.rows = 4;
    ta.maxLength = LIMITS.reportNote;
    ta.placeholder = 'Anything you want to remember about this report';
    ta.value = S.reportNote;
    ta.disabled = !S.loaded;
    ta.addEventListener('input', () => { S.reportNote = ta.value; changed(); });
    ta.dataset.key = 'whole';
    whole.append(lab, ta);
    frag.append(whole);

    // highlights and section notes
    const listSec = h('section', 'annsec');
    const found = resolved.filter((r) => r.found);
    const lost = resolved.filter((r) => !r.found);
    listSec.append(h('h3', 'annsec-h', found.length + lost.length ? `Highlights and notes (${found.length + lost.length})` : 'Highlights and notes'));
    if (!S.loaded) listSec.append(h('p', 'annhelp', S.loadError ? 'Could not load your notes: ' + S.loadError : 'Loading…'));
    else if (!found.length && !lost.length) listSec.append(h('p', 'annhelp', 'Select text in the report to highlight it or to add a note. Use the note button next to a heading to write about a whole section.'));
    let lastSec = Symbol();
    let group = null;
    for (const r of found) {
      if (r.section !== lastSec) {
        lastSec = r.section;
        const s = model.sections[r.section];
        listSec.append(h('h4', 'anngroup', s ? s.heading : 'Before the first section'));
        group = h('ul', 'anngrid');
        listSec.append(group);
      }
      group.append(row(r));
    }
    if (lost.length) {
      const g = h('h4', 'anngroup anngroup--lost', 'Not found in this version');
      listSec.append(g, h('p', 'annhelp', 'The report was rewritten and this text is no longer in it. Your highlights and notes are kept here.'));
      const ul = h('ul', 'anngrid');
      for (const r of lost) ul.append(row(r));
      listSec.append(ul);
    }
    if (S.removed) {
      const u = h('div', 'annundo');
      u.setAttribute('role', 'status');
      u.append(h('span', '', S.removed.ann.kind === 'section' ? 'Note deleted.' : 'Highlight removed.'), ' ');
      const ub = btn('Undo', 'btn--small', undoRemove);
      ub.dataset.key = 'undo';
      u.append(ub);
      listSec.append(u);
    }
    frag.append(listSec);

    // print and export, and the save state
    const foot = h('section', 'annsec annsec--foot');
    const pl = h('label', 'anncheck');
    const cb = h('input');
    cb.type = 'checkbox';
    cb.checked = store_.get(PRINT_KEY) === '1';
    cb.addEventListener('change', () => store_.set(PRINT_KEY, cb.checked ? '1' : '0'));
    pl.append(cb, h('span', '', 'Print my notes with the report'));
    foot.append(pl, h('p', 'annhelp', 'Highlights always print. Notes print as small blocks under their paragraph when this is on.'));
    const dl = h('div', 'annexport');
    for (const [label, file] of [['Download my notes (.md)', 'my-notes.md'], ['Download report with my notes (.md)', 'report-with-notes.md']]) {
      const a = h('a', 'btn btn--small');
      a.href = `/api/runs/${encodeURIComponent(runId)}/${file}?download=1`;
      a.setAttribute('download', '');
      a.append(icon('download'), h('span', 'btn-label', label));
      a.addEventListener('click', () => flush());
      dl.append(a);
    }
    foot.append(dl, statusNodes(), h('p', 'annhelp', 'Saved on this computer, next to the report, as annotations.json and notes.md.'));
    frag.append(foot);

    panel.body.replaceChildren(frag);
    panel.body.scrollTop = keepScroll;
    if (focusKey) { const t = panel.body.querySelector(`[data-key="${focusKey}"]`); if (t) t.focus({ preventScroll: true }); }
    // the notes textarea keeps the caret while it is redrawn: it is only redrawn by the list, not by typing in it (see changed)
  }

  function row(r) {
    const a = r.a;
    const li = h('li', 'annrow');
    li.dataset.id = a.id;
    const main = h('button', 'annrow-main');
    main.type = 'button';
    main.dataset.key = 'go-' + a.id;
    if (a.kind === 'section') {
      main.classList.add('annrow--section');
      main.append(h('span', 'annrow-kind', 'Note on this section'));
      main.append(h('span', 'annrow-note', a.note.trim() || 'No text'));
    } else {
      const q = h('span', 'annrow-quote annrow-quote--' + a.colour, excerpt(a.anchor.quote || '', 160));
      main.append(q);
      main.append(h('span', 'annrow-note' + (a.note.trim() ? '' : ' is-empty'), a.note.trim() ? excerpt(a.note, 240) : 'No note'));
    }
    if (!r.found) main.append(h('span', 'annrow-lost', 'Not found in this version'));
    else if (r.hit && r.hit.moved) main.append(h('span', 'annrow-moved', 'Moved to another section'));
    main.setAttribute('aria-label', (r.found ? 'Go to: ' : 'Not found in this version: ') + (a.kind === 'section' ? 'note on the section' : excerpt(a.anchor.quote || '', 60)) + (a.note.trim() ? '. Note: ' + excerpt(a.note, 100) : ''));
    main.disabled = !r.found;
    main.addEventListener('click', () => goTo(a.id));
    const act = h('div', 'annrow-actions');
    const edit = iconBtn('pencil', 'Edit the note');
    edit.dataset.key = 'edit-' + a.id;
    edit.addEventListener('click', () => {
      if (r.found) { goTo(a.id, true); return; }
      openPop(a.id, { anchorEl: li, opener: edit, focusNote: true, ...(a.kind === 'section' ? { section: -1 } : {}) });
    });
    const del = iconBtn('trash', 'Delete');
    del.classList.add('iconbtn--danger');
    del.dataset.key = 'del-' + a.id;
    del.addEventListener('click', () => { removeAnnotation(a.id); const u = panel && panel.body.querySelector('[data-key="undo"]'); if (u) u.focus(); });
    act.append(edit, del);
    li.append(main, act);
    return li;
  }

  /** Scroll to a highlight (or section note) and flash it; `edit` also opens its note. */
  function goTo(id, edit) {
    const a = annOf(id);
    if (!a) return;
    let target = null;
    let sectionIdx = null;
    if (a.kind === 'section') {
      const r = resolved.find((x) => x.a.id === id && x.found);
      if (r) { sectionIdx = r.section; target = model.sections[r.section].el; }
    } else target = firstMark(article, id);
    if (!target) return;
    const small = matchMedia('(max-width: 640px)').matches;
    if (small && panel) closePanel(false);
    target.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    const els = a.kind === 'section' ? [target] : (marks.get(id) || []);
    for (const m of els) { m.classList.remove('ann-flash'); void m.offsetWidth; m.classList.add('ann-flash'); }
    setTimeout(() => { for (const m of els) m.classList.remove('ann-flash'); }, 1800);
    if (edit) {
      const op = a.kind === 'section' ? sectionBtn(sectionIdx) : (target.tabIndex === 0 ? target : null);
      setTimeout(() => openPop(id, a.kind === 'section' ? { section: sectionIdx, id, opener: op, focusNote: true } : { opener: op, focusNote: true }), 250);
    } else if (target.tabIndex === 0) target.focus({ preventScroll: true });
  }

  // ---------- printing ----------
  let printed = [];
  function beforePrint() {
    if (store_.get(PRINT_KEY) !== '1') return;
    const mk = (cls, label, text) => { const n = h('aside', 'ann-print ' + cls); n.append(h('strong', '', label), ' ' + text); return n; };
    if (S.reportNote.trim()) { const n = mk('ann-print--report', 'My notes on this report:', S.reportNote.trim()); article.before(n); printed.push(n); }
    for (const r of resolved) {
      if (!r.found || !r.a.note.trim()) continue;
      if (r.a.kind === 'section') {
        const n = mk('', 'My note on this section:', r.a.note.trim());
        model.sections[r.section].el.after(n);
        printed.push(n);
      } else {
        const bi = model.blocks.findIndex((b) => b.start < r.hit.end && b.end > r.hit.start);
        let last = bi;
        model.blocks.forEach((b, i) => { if (b.start < r.hit.end && b.end > r.hit.start) last = i; });
        if (last < 0) continue;
        const blockEl = model.blocks[last].el;
        const host = blockEl.tagName === 'LI' ? blockEl.parentElement : blockEl;
        const n = mk('', 'My note on “' + excerpt(r.a.anchor.quote, 50) + '”:', r.a.note.trim());
        host.after(n);
        printed.push(n);
      }
    }
  }
  function afterPrint() { for (const n of printed) n.remove(); printed = []; }
  on(window, 'beforeprint', beforePrint);
  on(window, 'afterprint', afterPrint);

  // ---------- leaving ----------
  on(window, 'pagehide', () => { if (S.dirty && S.loaded) { try { fetch('/api' + url, { method: 'PUT', keepalive: true, headers: { 'content-type': 'application/json' }, body: body() }); } catch { /* nothing more to do */ } } });
  on(document, 'keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);
    if (e.key === 'Escape' && !bar.hidden && !bar.contains(document.activeElement)) hideBar();
    // keyboard route to the floating control: it is not in the tab order of a selection made with Shift+arrows in every browser
    else if (e.altKey && e.code === 'KeyH' && !bar.hidden && !typing) { e.preventDefault(); const b = hlBtn.hidden ? null : hlBtn; if (b) b.focus(); }
  });

  const handle = {
    closePanel() { closePop(false); hideBar(); closePanel(false); closeMenu(); },
    destroy() {
      flush();
      for (const off of offs.splice(0)) off();
      clearTimeout(saveTimer);
      clearTimeout(selTimer);
      closePop(false);
      closePanel(false);
      hideBar();
      closeMenu();
      afterPrint();
      notesBtn.remove();
      menuWrap.remove();
      for (const b of secBtns) if (b) b.remove();
      if (active === handle) active = null;
    },
  };
  active = handle;
  load();
  return handle;
}
