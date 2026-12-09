// Side panel that shows one note: opened from a citation in a report or from a row in the drawer.
// Overlay surface, mask reveal from the right, focus trapped, Esc closes, focus returns to the trigger.
import { $, h, icon, iconBtn, api, fmtDate, hostOf, lensLabel, verdictTag, vendorTag, tag, stateBox } from './core.js';
import { renderMarkdown, safeUrl } from './markdown.js';
import { TAG_LABEL, noteMarks } from './human-state.js';
import * as human from './human.js';
import { commentBox, inputList } from './human-ui.js';

let cur = null; // { scrim, panel, body, title, trigger, seq, offs }

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function fmtPublished(p) {
  if (!p || p === 'unknown') return 'unknown';
  if (/^\d{4}$/.test(p)) return p;
  if (/^\d{4}-\d{2}$/.test(p)) {
    const d = new Date(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1, 1);
    return isNaN(d) ? p : d.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(p) ? fmtDate(p) : p;
}

function onKey(e) {
  if (!cur) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeNote(); return; }
  if (e.key !== 'Tab') return;
  const items = Array.from(cur.panel.querySelectorAll(FOCUSABLE)).filter((el) => !el.hidden && el.offsetParent !== null);
  if (!items.length) { e.preventDefault(); cur.panel.focus(); return; }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey && (active === first || active === cur.panel)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  else if (!cur.panel.contains(active)) { e.preventDefault(); first.focus(); }
}

function mount(trigger) {
  const scrim = h('div', 'scrim');
  scrim.addEventListener('click', closeNote);
  const panel = h('aside', 'npanel');
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-labelledby', 'npanel-title');
  panel.tabIndex = -1;
  const head = h('div', 'npanel-head');
  head.append(h('span', 'label', 'Note'));
  head.append(iconBtn('close', 'Close note', closeNote));
  const body = h('div', 'npanel-body');
  panel.append(head, body);
  $('panel-root').append(scrim, panel);
  $('app').inert = true;
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('hashchange', closeNote, { once: true });
  cur = { scrim, panel, body, trigger, seq: 0, offs: [] };
  panel.focus();
}

export function closeNote() {
  if (!cur) return;
  const { scrim, panel, trigger, offs } = cur;
  cur = null;
  window.removeEventListener('hashchange', closeNote);
  for (const off of offs) off();
  document.removeEventListener('keydown', onKey, true);
  scrim.remove();
  panel.remove();
  $('app').inert = false;
  if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
  else { const m = $('main'); if (m) m.focus({ preventScroll: true }); }
}

export const isNoteOpen = () => !!cur;

function markMissing(trigger, id) {
  if (!trigger || !trigger.isConnected || !trigger.classList.contains('cite')) return;
  trigger.classList.add('missing');
  trigger.title = 'Note ' + id + ' not found';
}

/** Open (or switch) the panel on a note. `trigger` is the element focus should return to. */
export function openNote(runId, noteId, trigger) {
  if (!runId || !noteId) return;
  if (!cur) mount(trigger);
  const mine = ++cur.seq;
  const { body } = cur;
  for (const off of cur.offs.splice(0)) off();
  human.load(runId).catch(() => {}); // for a report opened without the live view: what you already said about this note
  body.replaceChildren(h('p', 'npanel-loading', 'Loading…'));
  const retry = () => openNote(runId, noteId, cur && cur.trigger);
  api(`/runs/${encodeURIComponent(runId)}/notes/${encodeURIComponent(noteId)}`)
    .then((r) => r.json())
    .then((n) => { if (cur && cur.seq === mine) render(runId, noteId, n); })
    .catch((e) => {
      if (!cur || cur.seq !== mine) return;
      const missing = e.status === 404;
      if (missing) markMissing(cur.trigger, noteId);
      body.replaceChildren(
        missing
          ? stateBox('empty', `Note ${noteId} was not found. It may have been removed.`)
          : stateBox('error', 'Could not load note ' + noteId + ': ' + e.message, { label: 'Retry', onClick: retry }),
      );
    });
}

function fact(label, value) {
  const wrap = h('div', 'fact');
  wrap.append(h('dt', 'label', label), h('dd', '', value));
  return wrap;
}

function render(runId, id, n) {
  const { body } = cur;
  const frag = document.createDocumentFragment();

  const top = h('div', 'npanel-tags');
  top.append(h('span', 'npanel-id', String(n.noteId || id)));
  if (n.lens) top.append(h('span', 'label', lensLabel(n.lens)));
  top.append(verdictTag(n.verdict));
  if (n.vendorClaim === true) top.append(vendorTag());
  const marks = noteMarks(human.viewOf(runId), String(n.noteId || id));
  const weakAll = Array.isArray(n.weakReasons) ? n.weakReasons : [];
  const flagged = n.flagged === true || weakAll.some((x) => /flagged by the requester/i.test(String(x))) || marks.tags.includes('weak-source');
  if (n.pinned === true || marks.pinned) top.append(tag('Pinned', 'purple', 'You marked this note as important, so the editor keeps it in view.'));
  if (flagged) top.append(tag('Flagged by you', 'orange', 'You said this source is weak.'));
  frag.append(top);

  const title = h('h2', 'npanel-title', String(n.title ?? id));
  title.id = 'npanel-title';
  title.tabIndex = -1;
  frag.append(title);

  const facts = h('dl', 'facts');
  const href = safeUrl(n.url);
  facts.append(fact('Source', href ? hostOf(href) || href : n.url ? String(n.url) : 'unknown'));
  facts.append(fact('Published', fmtPublished(n.published)));
  if (n.round != null) facts.append(fact('Found in round', String(n.round)));
  frag.append(facts);

  const weak = (Array.isArray(n.weakReasons) ? n.weakReasons.filter((x) => typeof x === 'string' && x) : []).map((x) => (/flagged by the requester/i.test(x) ? 'Flagged by you' : x));
  if (weak.length || n.reason) {
    const sec = h('section', 'npanel-sec');
    sec.append(h('h3', 'label', n.verdict === 'weak' ? 'Why it is weak' : 'Reviewer'));
    if (weak.length) {
      const ul = h('ul');
      for (const w of weak) ul.append(h('li', '', w));
      sec.append(ul);
    }
    if (n.reason) sec.append(h('p', '', String(n.reason)));
    frag.append(sec);
  }

  if (typeof n.quote === 'string' && n.quote.trim()) {
    const fig = h('figure', 'quote');
    fig.append(h('blockquote', '', n.quote.trim()));
    const cap = h('figcaption');
    cap.append(n.quoteVerified === false ? tag('Quote not verified', 'orange') : n.quoteVerified === true ? tag('Verified quote', 'green') : h('span', 'label', 'Quote'));
    fig.append(cap);
    frag.append(fig);
  }

  const sum = h('section', 'npanel-sec');
  sum.append(h('h3', 'label', 'Summary'));
  const text = h('div', 'md');
  if (typeof n.summary === 'string' && n.summary.trim()) text.append(h('p', '', n.summary));
  else text.append(renderMarkdown(String(n.body ?? ''), { onNote: (nid, b) => openNote(runId, nid, cur && cur.trigger) }));
  if (!text.childNodes.length) text.append(h('p', 'muted', 'No summary.'));
  sum.append(text);
  frag.append(sum);

  frag.append(commentSection(runId, String(n.noteId || id)));

  if (href) {
    const a = h('a', 'btn btn--primary');
    a.append(h('span', 'btn-label', 'Open source'), icon('external'));
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const row = h('div', 'npanel-actions');
    row.append(a);
    frag.append(row);
  } else if (n.url) {
    frag.append(h('p', 'muted wrap', 'Source address is not a web link: ' + String(n.url)));
  }
  body.replaceChildren(frag);
  body.scrollTop = 0;
  title.focus({ preventScroll: true });
}

/** "Your comment": four quick tags and optional words, and what you already said about this note with what came of it. */
function commentSection(runId, noteId) {
  const target = { type: 'note', id: noteId };
  const sec = h('section', 'npanel-sec npanel-comment');
  const hd = h('h3', 'label', 'Your comment');
  hd.id = 'npc-h';
  sec.setAttribute('aria-labelledby', 'npc-h');
  const list = h('div', 'npanel-clist');
  const box = commentBox({ runId, target, placeholder: 'Add a few words (optional)', label: 'Your comment on note ' + noteId, onSent: () => draw() });
  const help = h('p', 'help');
  const ctx = () => ({ runId, name: human.nameFor(runId), openNote: (id, b) => openNote(runId, id, b), facts: Object.fromEntries(human.viewOf(runId).facts.map((f) => [f.id, f.text])) });
  function draw() {
    const ul = inputList(human.viewOf(runId), target, ctx());
    list.replaceChildren(...(ul ? [ul] : []));
    help.textContent = human.statusOf(runId) === 'finished'
      ? 'This research has finished. Your comment is kept and used if you continue the research with it.'
      : 'The editor reads it at the next checkpoint and tells you what it did.';
  }
  draw();
  const off = human.onHuman(draw);
  if (cur) cur.offs.push(off);
  sec.append(hd, list, box.el, help);
  return sec;
}
