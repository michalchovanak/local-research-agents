// The text model of the report as the reader shows it (see web/annot.js for the model), and the DOM work around it:
// mapping a selection to model offsets, and painting highlights as <mark> elements. Highlights never change the text,
// so the model of a painted report is the same as that of an unpainted one; marks are removed and painted again on every change.
import { buildModel, collapseWs, squash } from './annot.js';

const TEXT = 4; // Node.TEXT_NODE

/** Text nodes below `el`, in order. */
function textNodes(el) {
  const out = [];
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) out.push(n);
  return out;
}

/** Paragraphs and list items inside `el` (not headings, code, or anything that is not report text). */
function collectBlocks(el, section, list) {
  for (const c of el.children) {
    const t = c.tagName;
    if (t === 'P') list.push({ el: c, section });
    else if (t === 'UL' || t === 'OL') { for (const li of c.children) if (li.tagName === 'LI') list.push({ el: li, section }); }
    else if (t === 'BLOCKQUOTE') collectBlocks(c, section, list);
  }
}

/**
 * Model of the report in `article`: its paragraphs and list items (not the Sources list, not headings), whitespace collapsed.
 * Block extras: `el` and the text-node map `{ nodes: [{ node, start }], idx }` used to find DOM positions.
 */
export function domModel(article) {
  const raw = [];
  const sections = [];
  for (const c of article.children) {
    if (c.classList.contains('rsec')) {
      if (c.classList.contains('rsec--sources')) continue;
      const h2 = c.querySelector(':scope > h2');
      const t = h2 ? h2.querySelector('.sec-title') || h2 : null;
      sections.push({ heading: t ? squash(t.textContent) : '', el: h2 || c });
      collectBlocks(c, sections.length - 1, raw);
    } else collectBlocks({ children: [c] }, -1, raw);
  }
  const blocks = raw.map((b) => {
    const nodes = [];
    let s = '';
    for (const n of textNodes(b.el)) { nodes.push({ node: n, start: s.length }); s += n.data; }
    const { text, idx } = collapseWs(s);
    return { text, section: b.section, extra: { el: b.el, nodes, idx } };
  });
  return buildModel(blocks, sections.map((s) => ({ heading: s.heading, el: s.el })));
}

/** Last index k with arr[k] < v (arr ascending), or -1. */
function lastBelow(arr, v) {
  let lo = 0;
  let hi = arr.length - 1;
  let r = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < v) { r = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return r;
}

/**
 * Where a selection lies in the model.
 * @returns {{ start:number, end:number, blocks:number[], sections:number[], outside:'sources'|'heading'|'other'|null } | null}
 * `outside`: the selection also holds report text that cannot be highlighted (so the caller can say why).
 */
export function selectionToOffsets(model, article, range) {
  if (!range || range.collapsed || !article.contains(range.commonAncestorContainer)) return null;
  const covered = new Map(); // text node -> [lo, hi)
  const inBlock = new Set();
  model.blocks.forEach((b) => { for (const { node } of b.nodes) inBlock.add(node); });
  let outside = null;
  const w = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (!range.intersectsNode(n) || (n.parentElement && n.parentElement.closest('.annbar'))) continue;
    let lo = 0;
    let hi = n.data.length;
    if (n === range.startContainer) lo = range.startOffset;
    if (n === range.endContainer) hi = range.endOffset;
    if (hi <= lo || !n.data.slice(lo, hi).trim()) continue;
    if (inBlock.has(n)) covered.set(n, [lo, hi]);
    else if (!outside) {
      const el = n.parentElement;
      outside = el && el.closest('.rsec--sources') ? 'sources' : el && el.closest('h1, h2, h3, h4, h5, h6') ? 'heading' : 'other';
    }
  }
  if (!covered.size) return outside ? { start: 0, end: 0, blocks: [], sections: [], outside } : null;
  let start = Infinity;
  let end = -1;
  const blocks = new Set();
  const sections = new Set();
  model.blocks.forEach((b, bi) => {
    for (const { node, start: ns } of b.nodes) {
      const c = covered.get(node);
      if (!c) continue;
      const r0 = ns + c[0];
      const r1 = ns + c[1];
      // model characters whose raw index lies in [r0, r1)
      const first = lastBelow(b.idx, r0) + 1;
      const last = lastBelow(b.idx, r1);
      if (last < first) continue;
      blocks.add(bi);
      sections.add(b.section);
      start = Math.min(start, b.start + first);
      end = Math.max(end, b.start + last + 1);
    }
  });
  if (end < 0) return outside ? { start: 0, end: 0, blocks: [], sections: [], outside } : null;
  // trim spaces and line breaks at both ends
  while (start < end && /\s/.test(model.text[start])) start++;
  while (end > start && /\s/.test(model.text[end - 1])) end--;
  if (end <= start) return null;
  return { start, end, blocks: [...blocks], sections: [...sections], outside };
}

/** DOM position {node, offset} of model offset `at` inside block `b`; `forEnd` puts a boundary at the end of the previous character. */
function domPoint(b, k, forEnd) {
  const r = b.idx[forEnd ? k - 1 : k] + (forEnd ? 1 : 0);
  // the text node holding raw index r (for an end boundary: the node whose range ends at r or contains r - 1)
  const ns = b.nodes;
  let lo = 0;
  let hi = ns.length - 1;
  let found = 0;
  const probe = forEnd ? r - 1 : r;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ns[mid].start <= probe) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return { node: ns[found].node, offset: r - ns[found].start };
}

const CLASS = 'ann';

/** Takes every mark and chip highlight off the article and joins the text nodes again. */
export function clearMarks(article) {
  for (const m of Array.from(article.querySelectorAll('mark.' + CLASS))) {
    const p = m.parentNode;
    while (m.firstChild) p.insertBefore(m.firstChild, m);
    p.removeChild(m);
  }
  for (const c of article.querySelectorAll('.ann-chip')) {
    c.classList.remove('ann-chip');
    for (const cl of Array.from(c.classList)) if (cl.startsWith('ann-c-')) c.classList.remove(cl);
    c.removeAttribute('data-ann');
  }
  article.normalize();
}

/**
 * Paints highlights. `items`: [{ id, start, end, colour, hasNote, label }] in model offsets (the model must belong to the
 * article as it is now: build it after clearMarks). Overlaps are cut into pieces; a piece holds every id that covers it,
 * and takes the colour of the shortest (most specific) one. Text inside a citation chip is not wrapped (the chip stays
 * a plain button with its own click): the chip gets the colour instead.
 * @returns {Map<string, HTMLElement[]>} marks (and chips) of each id, in document order
 */
export function paint(model, items) {
  const byId = new Map();
  const add = (id, el) => { if (!byId.has(id)) byId.set(id, []); byId.get(id).push(el); };
  model.blocks.forEach((b) => {
    const here = items.filter((it) => it.end > b.start && it.start < b.end);
    if (!here.length) return;
    const cuts = new Set([b.start, b.end]);
    for (const it of here) { cuts.add(Math.max(it.start, b.start)); cuts.add(Math.min(it.end, b.end)); }
    const pts = [...cuts].sort((x, y) => x - y);
    const pieces = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const p = pts[i];
      const q = pts[i + 1];
      const cover = here.filter((it) => it.start <= p && it.end >= q);
      if (cover.length) pieces.push({ p, q, cover });
    }
    // from the end, so splitting a text node never moves a position that is still to be used
    for (let pi = pieces.length - 1; pi >= 0; pi--) {
      const { p, q, cover } = pieces[pi];
      // the most specific highlight shows: the shortest, and of equal ones the newest
      const top = cover.slice().sort((x, y) => (x.end - x.start) - (y.end - y.start) || (y.order ?? 0) - (x.order ?? 0))[0];
      const ids = cover.map((c) => c.id);
      const a = domPoint(b, p - b.start, false);
      const z = domPoint(b, q - b.start, true);
      // every text node between the two points
      const ns = b.nodes.map((x) => x.node);
      const i0 = ns.indexOf(a.node);
      const i1 = ns.indexOf(z.node);
      for (let ni = i1; ni >= i0; ni--) {
        let node = ns[ni];
        let lo = ni === i0 ? a.offset : 0;
        let hi = ni === i1 ? z.offset : node.data.length;
        if (hi <= lo) continue;
        const chip = node.parentElement && node.parentElement.closest('button.cite');
        if (chip) {
          chip.classList.add('ann-chip', 'ann-c-' + top.colour);
          chip.dataset.ann = ids.join(' ');
          for (const id of ids) add(id, chip);
          continue;
        }
        if (hi < node.data.length) node.splitText(hi);
        if (lo > 0) node = node.splitText(lo);
        const mark = document.createElement('mark');
        mark.className = `${CLASS} ann-c-${top.colour}${top.hasNote ? ' ann--note' : ''}${ids.length > 1 ? ' ann--multi' : ''}`;
        mark.dataset.ann = ids.join(' ');
        mark.dataset.top = top.id;
        node.parentNode.insertBefore(mark, node);
        mark.append(node);
        for (const id of ids) add(id, mark);
      }
    }
  });
  // document order for each id (pieces were painted from the end)
  for (const [id, els] of byId) {
    const uniq = [...new Set(els)];
    uniq.sort((x, y) => (x.compareDocumentPosition(y) & 4 ? -1 : 1));
    byId.set(id, uniq);
  }
  return byId;
}

/** The first mark (or chip) of a highlight, for scrolling to it. */
export const firstMark = (article, id) => Array.from(article.querySelectorAll('mark.' + CLASS + ', .ann-chip')).find((m) => (m.dataset.ann || '').split(' ').includes(id)) || null;
