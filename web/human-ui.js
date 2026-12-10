// Small pieces of interface for the person in the loop, shared by Your desk, the note panel and the report:
// the comment box with its four quick tags, one comment with what became of it, and the little card behind a "you" marker.
import { h, icon, announce, slug } from './core.js';
import { relTime } from './feed.js';
import { TAGS, TAG_LABEL, ACTION_LABEL, QUEUED_LABEL, inputsOn } from './human-state.js';
import * as human from './human.js';

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "n012", "the section “Costs”", "the research". */
export function targetLabel(t) {
  return t.type === 'note' ? t.id : t.type === 'section' ? '“' + t.heading + '”' : 'the research';
}

/**
 * A comment box: four quick tags (one at most) and optional words. At least one of the two is needed.
 * o = { runId, target, placeholder, tags (default true), label, submit (default "Send"), onSent(input) }
 * Returns { el, focus() }.
 */
export function commentBox(o) {
  const showTags = o.tags !== false;
  const form = h('form', o.chat ? 'cbox cbox--chat' : 'cbox');
  form.noValidate = true;
  let tag = null;
  let busy = false;
  const chips = [];
  if (showTags) {
    const row = h('div', 'cbox-tags');
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Quick tag');
    for (const t of TAGS) {
      const b = h('button', 'tagchip tagchip--' + t, TAG_LABEL[t]);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.addEventListener('click', () => { tag = tag === t ? null : t; sync(); });
      chips.push([t, b]);
      row.append(b);
    }
    form.append(row);
  }
  const ta = h('textarea');
  ta.rows = 2;
  ta.maxLength = 2000;
  ta.placeholder = o.placeholder || (showTags ? 'Add a few words (optional)' : 'Say it in a sentence or two');
  ta.setAttribute('aria-label', o.label || (showTags ? 'Your comment (optional with a tag)' : 'Your message'));
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
  const foot = h('div', 'cbox-foot');
  const send = h('button', 'btn btn--primary btn--small');
  send.type = 'submit';
  send.append(h('span', 'btn-label', o.submit || 'Send'));
  const msg = h('p', 'cbox-msg');
  msg.setAttribute('role', 'status');
  if (o.chat) {
    const field = h('div', 'cbox-field');
    ta.rows = 1;
    field.append(ta, send);
    msg.textContent = o.hint || '';
    form.append(field, msg);
    ta.addEventListener('input', () => { sync(); if (msg.className !== 'cbox-msg') { msg.className = 'cbox-msg'; msg.textContent = o.hint || ''; } });
  } else {
    foot.append(send, msg);
    form.append(ta, foot);
  }

  function sync() {
    for (const [t, b] of chips) b.setAttribute('aria-pressed', String(tag === t));
    send.disabled = busy || (!!o.chat && !ta.value.trim());
    ta.disabled = busy;
  }
  sync();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const text = ta.value.trim();
    if (!tag && !text) { msg.textContent = showTags ? 'Pick a tag or write a few words.' : 'Write a few words first.'; msg.className = 'cbox-msg cbox-msg--err'; ta.focus(); return; }
    busy = true;
    msg.textContent = 'Sending…';
    msg.className = 'cbox-msg';
    sync();
    try {
      const input = await human.comment(o.runId, o.target, tag, text);
      ta.value = '';
      tag = null;
      msg.className = 'cbox-msg cbox-msg--ok';
      msg.textContent = 'Sent. The editor reads it at the next checkpoint.';
      announce('Sent. The editor reads it at the next checkpoint.');
      busy = false;
      sync();
      human.refresh(o.runId);
      if (o.onSent) o.onSent(input);
    } catch (err) {
      busy = false;
      msg.textContent = 'Could not send: ' + err.message;
      msg.className = 'cbox-msg cbox-msg--err';
      sync();
    }
  });

  return { el: form, focus: () => ta.focus() };
}

/**
 * One thing the person said, with what became of it.
 * ctx = { runId, name(agentId), openNote(noteId, button), facts: { id: text } }
 */
export function inputItem(input, ctx) {
  const li = h('li', 'hitem hitem--' + input.status);
  const top = h('div', 'hitem-top');
  if (input.tag) top.append(h('span', 'tagchip tagchip--static tagchip--' + input.tag, TAG_LABEL[input.tag]));
  top.append(h('span', 'hitem-on', 'on ' + targetLabel(input.target)));
  if (input.at) top.append(h('span', 'hitem-when', relTime(input.at)));
  li.append(top);
  if (input.text) li.append(h('p', 'hitem-text', input.text));
  li.append(statusNode(input, ctx));
  return li;
}

/** The status line: queued, or what the editor did and said, with links to what it produced. */
export function statusNode(input, ctx) {
  const box = h('div', 'hstatus hstatus--' + input.status + (input.action ? ' hstatus--a-' + input.action : ''));
  const line = h('p', 'hstatus-line');
  const dot = h('i', 'hdot');
  dot.setAttribute('aria-hidden', 'true');
  line.append(dot, h('span', '', input.status === 'resolved' ? ACTION_LABEL[input.action] || 'Noted' : QUEUED_LABEL));
  box.append(line);
  const r = input.resolution;
  if (r) {
    if (r.reply) {
      const reply = h('p', 'hstatus-reply');
      reply.append(h('b', '', ctx.name(r.by) + ': '), r.reply);
      box.append(reply);
    }
    const e = r.effects;
    const links = h('div', 'hstatus-links');
    if (e.noteId) {
      const b = h('button', 'note-link');
      b.type = 'button';
      b.append(h('span', 'nid', e.noteId), h('span', 'note-link-title', 'Open the note'));
      b.addEventListener('click', () => ctx.openNote && ctx.openNote(e.noteId, b));
      links.append(b);
    }
    if (e.section) {
      const a = h('a', 'textlink');
      a.href = `#/report/${encodeURIComponent(ctx.runId)}/${slug(e.section)}`;
      a.append(h('span', 'btn-label', 'Report section: ' + e.section), icon('chev-right'));
      links.append(a);
    }
    if (e.question) links.append(h('span', 'hstatus-chip', 'New question: ' + e.question));
    if (e.factId) links.append(h('span', 'hstatus-chip', ctx.facts && ctx.facts[e.factId] ? 'Now part of what we know about you: ' + ctx.facts[e.factId] : 'Now part of what we know about you'));
    if (links.childNodes.length) box.append(links);
  }
  return box;
}

/** The comments on one target, as a list (null when there are none). */
export function inputList(desk, target, ctx) {
  const items = inputsOn(desk, target);
  if (!items.length) return null;
  const ul = h('ul', 'hlist');
  for (const x of items) ul.append(inputItem(x, ctx));
  return ul;
}

// ---------- the card behind a "you" marker ----------

let tip = null;
function closeTip() {
  if (!tip) return;
  tip.el.remove();
  document.removeEventListener('pointerdown', tip.onDown, true);
  document.removeEventListener('keydown', tip.onKey, true);
  const { btn } = tip;
  tip = null;
  btn.setAttribute('aria-expanded', 'false');
}

/** Shows (or hides) what the requester told the team, next to the marker that was clicked. */
export function factTip(btn, text, id) {
  if (tip && tip.btn === btn) { closeTip(); return; }
  closeTip();
  const el = h('div', 'factpop');
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'From you');
  el.append(h('p', 'label', 'From you'), h('p', 'factpop-text', text || 'The team has this from you (' + id + ').'));
  document.body.append(el);
  const r = btn.getBoundingClientRect();
  const w = el.offsetWidth;
  el.style.left = Math.max(10, Math.min(window.innerWidth - w - 10, r.left + r.width / 2 - w / 2)) + 'px';
  const below = r.bottom + 8 + el.offsetHeight < window.innerHeight;
  el.style.top = (below ? r.bottom + 8 : Math.max(10, r.top - 8 - el.offsetHeight)) + 'px';
  btn.setAttribute('aria-expanded', 'true');
  const onDown = (e) => { if (!el.contains(e.target) && e.target !== btn) closeTip(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeTip(); btn.focus(); } };
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  tip = { el, btn, onDown, onKey };
}

/**
 * Options for buildReportDoc: the "you" markers, and a comment panel under every section heading.
 * `name(agentId)` turns the editor's id into a name; `openNote(runId, noteId, button)` opens the note panel.
 */
export function reportOpts(runId, o) {
  const desk = () => human.viewOf(runId);
  const facts = {};
  for (const f of desk().facts) facts[f.id] = f.text;
  const ctx = () => ({ runId, name: o.name || human.nameFor(runId), openNote: (id, b) => o.openNote(runId, id, b), facts });
  return {
    facts,
    onFact: (id, b) => factTip(b, facts[id], id),
    sectionPanel(heading, setCount) {
      const target = { type: 'section', heading };
      const wrap = h('div', 'sec-panel');
      const list = h('div', 'sec-panel-list');
      const box = commentBox({
        runId, target, placeholder: 'What should the team do with this section?', label: 'Your comment on ' + heading,
        onSent: () => render(),
      });
      const finished = () => human.statusOf(runId) === 'finished';
      const note = h('p', 'help sec-panel-note');
      function render() {
        const ul = inputList(desk(), target, ctx());
        list.replaceChildren(...(ul ? [ul] : []));
        note.textContent = finished() ? 'The research has finished. Your comment is kept and used if you continue the research with it.' : 'The editor reads your comment at the next checkpoint and tells you what it did.';
        setCount(inputsOn(desk(), target).length);
      }
      const off = human.onHuman(() => { if (!wrap.isConnected) { if (wrap._seen) off(); return; } wrap._seen = true; render(); });
      render();
      wrap.append(list, box.el, note);
      wrap.focusBox = () => box.focus();
      return wrap;
    },
    countOf: (heading) => inputsOn(desk(), { type: 'section', heading }).length,
  };
}

/** "You have 2 comments on this report · Continue research with them", for the report and Your desk. Returns the element. */
export function continueBar(runId, o) {
  const bar = h('div', 'cbar');
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', 'Your comments on this report');
  const text = h('p', 'cbar-text');
  const go = h('button', 'btn btn--primary btn--small');
  go.type = 'button';
  go.append(h('span', 'btn-label', 'Continue research with them'));
  const note = h('p', 'cbar-note');
  note.setAttribute('role', 'status');
  let unavailable = false;
  let busy = false;
  function sync() {
    const n = human.queuedCount(runId);
    const finished = human.statusOf(runId) === 'finished';
    bar.hidden = !(finished && n > 0);
    text.textContent = `You have ${n} ${n === 1 ? 'comment' : 'comments'} on this report`;
    go.disabled = unavailable || busy;
    go.title = unavailable ? 'Continuing a finished research is not available in this version.' : '';
    note.textContent = unavailable ? 'Continuing a finished research is not available yet. Your comments are saved with this report.' : '';
    note.hidden = !unavailable;
  }
  go.addEventListener('click', async () => {
    busy = true;
    sync();
    try {
      const r = await human.continueRun(runId);
      if (!r.ok) { unavailable = true; busy = false; sync(); return; }
      busy = false;
      sync();
      if (o && o.onContinued) o.onContinued(r.id);
    } catch (e) {
      busy = false;
      sync();
      note.hidden = false;
      note.textContent = 'Could not continue: ' + e.message;
    }
  });
  bar.append(h('span', 'cbar-ic'), text, go, note);
  bar.firstChild.append(icon('doc'));
  const off = human.onHuman(() => { if (!bar.isConnected && bar._seen) { off(); return; } if (bar.isConnected) bar._seen = true; sync(); });
  sync();
  return bar;
}

export { cap };
