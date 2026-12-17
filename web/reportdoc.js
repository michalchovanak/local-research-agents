// Turns report markdown into a sectioned DOM fragment (shared by the reader and the live "Report" tab).
import { renderMarkdown } from './markdown.js';
import { slug } from './core.js';

function kindOf(text) {
  const t = text.trim().toLowerCase();
  if (/^(sources?\b|zdroje$|quellen$)/.test(t)) return 'sources';
  if (/terms explained|glossary|vysvetlenie pojmov|vysvětlení pojmů|begriffe erklärt/.test(t)) return 'terms';
  if (/could not find out|could(n't| not) be found|open questions|nepodarilo zistiť|nepodařilo zjistit|nicht herausfinden/.test(t)) return 'gaps';
  if (/^(recommendation|odporúčanie$|doporučení$|empfehlung$)/.test(t)) return 'reco';
  if (/^(from you\b|od vás$|von ihnen$)/.test(t)) return 'fromyou';
  if (/^(assumptions?\b|predpoklady$|předpoklady$|annahmen$)/.test(t)) return 'assumptions';
  return '';
}

/**
 * @returns {{ frag: DocumentFragment, title: string, toc: {id:string,text:string}[] }}
 * opts: onNote(id, button), dropTitle (remove the leading # heading and return it as title), idPrefix,
 *       facts { c001: text } and onFact(id, button) for the "you" markers,
 *       sectionPanel(heading, setCount) -> node, countOf(heading): a comment button on every section heading that opens that panel
 */
export function buildReportDoc(md, opts = {}) {
  const src = renderMarkdown(String(md ?? ''), { onNote: opts.onNote, onFact: opts.onFact, facts: opts.facts });
  const prefix = opts.idPrefix || 'sec-';
  let title = '';
  const first = Array.from(src.childNodes).find((n) => n.nodeType === 1);
  if (first && first.tagName === 'H1' && opts.dropTitle) {
    title = first.textContent.trim();
    first.remove();
  }
  const out = document.createDocumentFragment();
  const toc = [];
  const used = new Set();
  let cur = null;
  for (const node of Array.from(src.childNodes)) {
    if (node.nodeType === 1 && node.tagName === 'H2') {
      let id = prefix + slug(node.textContent);
      for (let k = 2; used.has(id); k++) id = prefix + slug(node.textContent) + '-' + k;
      used.add(id);
      node.id = id;
      const headText = node.textContent.trim();
      const kind = kindOf(node.textContent);
      const sec = document.createElement('section');
      sec.className = 'rsec' + (kind ? ' rsec--' + kind : '');
      if (opts.sectionPanel && kind !== 'sources') { sec.setAttribute('aria-labelledby', id + '-t'); addCommentButton(sec, node, id, opts); }
      else { sec.setAttribute('aria-labelledby', id); sec.append(node); }
      out.append(sec);
      cur = sec;
      toc.push({ id, text: headText });
    } else {
      (cur || out).append(node);
    }
  }
  // "From you" and "Assumptions" are ### sub-headings inside Sources: mark them and their lists
  for (const h3 of out.querySelectorAll('.rsec--sources h3')) {
    const t = h3.textContent.trim().toLowerCase();
    const kind = /^from you\b/.test(t) ? 'fromyou' : /^assumptions?\b/.test(t) ? 'assumptions' : '';
    if (!kind) continue;
    h3.classList.add('sub', 'sub--' + kind);
    const next = h3.nextElementSibling;
    if (next && (next.tagName === 'UL' || next.tagName === 'OL')) next.classList.add('list--' + kind);
  }
  return { frag: out, title, toc };
}

/** The heading text goes into a span (the section's name), followed by a button that opens a comment panel under the heading. */
function addCommentButton(sec, h2, id, opts) {
  const heading = h2.textContent.trim();
  const title = document.createElement('span');
  title.id = id + '-t';
  title.className = 'sec-title';
  title.append(...Array.from(h2.childNodes));
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'sec-comment';
  b.setAttribute('aria-expanded', 'false');
  b.setAttribute('aria-label', 'Comment on the section “' + heading + '”');
  b.title = 'Comment on this section';
  const ic = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  ic.setAttribute('class', 'ic');
  ic.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-comment');
  ic.append(use);
  const count = document.createElement('span');
  count.className = 'sec-count';
  const setCount = (n) => { count.textContent = n ? String(n) : ''; b.classList.toggle('has-count', n > 0); };
  setCount(opts.countOf ? opts.countOf(heading) : 0);
  b.append(ic, count);
  h2.classList.add('has-tools');
  h2.replaceChildren(title, b);
  sec.append(h2);
  let panel = null;
  b.addEventListener('click', () => {
    if (!panel) {
      panel = opts.sectionPanel(heading, setCount);
      h2.after(panel);
      b.setAttribute('aria-expanded', 'true');
      if (panel.focusBox) panel.focusBox();
      return;
    }
    const open = panel.hidden;
    panel.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
    if (open && panel.focusBox) panel.focusBox();
  });
}
