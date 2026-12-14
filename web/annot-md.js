// The text model of a report, built from its Markdown. No DOM: the server uses it to resolve highlights for the exports.
// It follows web/markdown.js rule for rule (the same regular expressions), and its text must equal what the reader
// shows: paragraphs and list items, citation chips as their id ("n001", "you"), whitespace collapsed, no headings, no Sources.
// The reader builds the same model from the page (web/annot-dom.js); a mismatch only makes a highlight "not found" in an export.
import { INLINE, RE_FENCE, RE_HEAD, RE_HR, RE_LI, RE_QUOTE, startsBlock, tableLen, canonicalId, safeUrl } from './markdown.js';
import { buildModel, collapseWs, sectionKind } from './annot.js';

const RE_HEAD_D = new RegExp(RE_HEAD.source, 'd');
const RE_LI_D = new RegExp(RE_LI.source, 'd');
const RE_QUOTE_D = new RegExp(RE_QUOTE.source, 'd');

/**
 * Inline items of one block. Positions: v = visible text, s = source text of the block.
 *   { t:'text', v0, v1, s0 }                              plain text (source and visible have the same length)
 *   { t:'el', v0, v1, s0, s1, kids, atomic, raw }         bold, italic, link (kids), code, citation chip (atomic, `raw` = how to write it)
 */
function parseInline(str, base, ctx, depth) {
  const kids = [];
  const re = new RegExp(INLINE.source, 'g');
  let last = 0;
  let m;
  const text = (from, to) => {
    if (to <= from) return;
    kids.push({ t: 'text', v0: ctx.v, v1: ctx.v + (to - from), s0: base + from });
    ctx.vis += str.slice(from, to);
    ctx.v += to - from;
  };
  const plainKids = (s, at) => {
    const v0 = ctx.v;
    ctx.vis += s;
    ctx.v += s.length;
    return [{ t: 'text', v0, v1: ctx.v, s0: at }];
  };
  while ((m = re.exec(str))) {
    text(last, m.index);
    last = m.index + m[0].length;
    const s0 = base + m.index;
    const s1 = base + last;
    const v0 = ctx.v;
    if (m[1] !== undefined) {
      ctx.vis += m[1];
      ctx.v += m[1].length;
      kids.push({ t: 'el', v0, v1: ctx.v, s0, s1, atomic: true, raw: m[1], code: true });
    } else if (m[2] !== undefined || m[3] !== undefined) {
      const inner = m[2] ?? m[3];
      const k = depth < 3 ? parseInline(inner, s0 + 2, ctx, depth + 1) : plainKids(inner, s0 + 2);
      kids.push({ t: 'el', v0, v1: ctx.v, s0, s1, kids: k });
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const inner = m[4] ?? m[5];
      const k = depth < 3 ? parseInline(inner, s0 + 1, ctx, depth + 1) : plainKids(inner, s0 + 1);
      kids.push({ t: 'el', v0, v1: ctx.v, s0, s1, kids: k });
    } else if (m[6] !== undefined) {
      const href = safeUrl(m[7]);
      const k = href ? parseInline(m[6], s0 + 1, ctx, Math.min(depth + 1, 3)) : plainKids(m[6], s0 + 1);
      kids.push({ t: 'el', v0, v1: ctx.v, s0, s1, kids: k });
    } else if (m[8] !== undefined) {
      const ids = m[8].split(/[,;]/).map((x) => canonicalId(x));
      const shown = ids.map((id) => (id[0] === 'c' ? 'you' : id)).join(' ');
      ctx.vis += shown;
      ctx.v += shown.length;
      kids.push({ t: 'el', v0, v1: ctx.v, s0, s1, atomic: true, raw: '[' + ids.join(', ') + ']' });
    }
  }
  text(last, str.length);
  return kids;
}

/** A block's inline text: `src` is the source (one line), `abs[k]` the offset of src[k] in the whole Markdown. */
function inlineBlock(src, abs) {
  const ctx = { v: 0, vis: '' };
  const kids = parseInline(src, 0, ctx, 0);
  const { text, idx } = collapseWs(ctx.vis);
  return { kids, vis: ctx.vis, text, idx, abs, src };
}

const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);

/**
 * Parses a report.
 * @returns {{ model, nodes: object[], sections: {heading:string, headEnd:number}[], title: string, titleEnd: number }}
 * `nodes[i]` belongs to `model.blocks[i]`: the inline items and the offsets in the Markdown (`after`: where a note goes).
 */
export function parseReport(md) {
  const src = String(md ?? '').replace(/\r\n?/g, '\n');
  const raw = src.split('\n');
  const lines = [];
  let pos = 0;
  for (const t of raw) { lines.push({ text: t, abs: pos }); pos += t.length + 1; }

  const sections = [];
  const out = []; // { text, section, node }
  let cur = -1; // index of the current section; -1 before the first "##"
  let skip = false; // inside Sources
  let title = '';
  let titleEnd = 0;
  let first = true;

  const add = (inl, node) => {
    if (skip || !inl.text) return;
    out.push({ text: inl.text, section: cur, extra: { node: { ...node, inl } } });
  };

  function blocks(ls, quoteRef) {
    let i = 0;
    while (i < ls.length) {
      const line = ls[i];
      if (!line.text.trim()) { i++; continue; }
      const wasFirst = first;
      first = false;
      if (RE_FENCE.test(line.text)) {
        i++;
        while (i < ls.length && !RE_FENCE.test(ls[i].text)) i++;
        i++;
        continue;
      }
      // a table is shown but is not part of the text model (like a code block): highlights live in paragraphs and list items
      const tl = tableLen((k) => (ls[k] ? ls[k].text : undefined), i);
      if (tl) { i += tl; continue; }
      let m = RE_HEAD_D.exec(line.text);
      if (m) {
        const level = m[1].length;
        const [gs, ge] = m.indices[2];
        const inl = inlineBlock(m[2], range(line.abs + gs, ge - gs));
        const end = line.abs + line.text.replace(/\s+$/, '').length;
        if (level === 1 && wasFirst && !quoteRef) { title = inl.text; titleEnd = end; }
        else if (level === 2 && !quoteRef) {
          const kind = sectionKind(inl.text);
          skip = kind === 'sources';
          if (!skip) { sections.push({ heading: inl.text, headEnd: end }); cur = sections.length - 1; }
        }
        i++;
        continue;
      }
      if (RE_HR.test(line.text)) { i++; continue; }
      if (RE_QUOTE.test(line.text)) {
        const buf = [];
        while (i < ls.length && RE_QUOTE.test(ls[i].text)) {
          const qm = RE_QUOTE_D.exec(ls[i].text);
          buf.push({ text: qm[1], abs: ls[i].abs + qm.indices[1][0] });
          i++;
        }
        const before = out.length;
        const last = ls[i - 1];
        const ref = { end: last.abs + last.text.replace(/\s+$/, '').length };
        blocks(buf, ref);
        for (let k = before; k < out.length; k++) out[k].extra.node.after = ref;
        continue;
      }
      m = RE_LI_D.exec(line.text);
      if (m) {
        const ordered = /\d/.test(m[1]);
        const group = { end: 0 };
        const items = [];
        while (i < ls.length) {
          const lm = RE_LI_D.exec(ls[i].text);
          if (!lm || /\d/.test(lm[1]) !== ordered) break;
          const [gs, ge] = lm.indices[2];
          const l = ls[i];
          const inl = inlineBlock(lm[2], range(l.abs + gs, ge - gs));
          group.end = l.abs + l.text.replace(/\s+$/, '').length;
          items.push(inl);
          i++;
          let j = i;
          while (j < ls.length && !ls[j].text.trim()) j++;
          const nm = j > i && j < ls.length ? RE_LI_D.exec(ls[j].text) : null;
          if (nm && /\d/.test(nm[1]) === ordered) i = j;
        }
        for (const inl of items) add(inl, { after: quoteRef || group, li: true });
        continue;
      }
      const buf = [];
      while (i < ls.length && ls[i].text.trim() && (buf.length === 0 || (!startsBlock(ls[i].text) && !tableLen((k) => (ls[k] ? ls[k].text : undefined), i)))) buf.push(ls[i++]);
      let joined = '';
      const abs = [];
      buf.forEach((l, n) => {
        const t = l.text.trim();
        const lead = l.text.length - l.text.trimStart().length;
        if (n) { abs.push(buf[n - 1].abs + buf[n - 1].text.length); joined += ' '; }
        for (let k = 0; k < t.length; k++) abs.push(l.abs + lead + k);
        joined += t;
      });
      const lastLine = buf[buf.length - 1];
      add(inlineBlock(joined, abs), { after: quoteRef || { end: lastLine.abs + lastLine.text.replace(/\s+$/, '').length } });
    }
  }
  blocks(lines, null);

  const model = buildModel(out, sections.map((s) => ({ heading: s.heading })));
  // buildModel drops blocks without text; `out` only holds blocks with text, so the two lists line up
  const nodes = model.blocks.map((b) => b.node);
  for (const b of model.blocks) delete b.node;
  return { model, nodes, sections, title, titleEnd, src };
}

/** Source ranges (absolute, in the Markdown) to wrap in "==" for model range [start, end): one entry per piece, never across a format boundary. */
export function highlightRanges(parsed, start, end) {
  const out = [];
  parsed.model.blocks.forEach((b, i) => {
    if (b.end <= start || b.start >= end) return;
    const a = Math.max(start, b.start) - b.start;
    const z = Math.min(end, b.end) - b.start;
    const node = parsed.nodes[i];
    const { inl } = node;
    if (z <= a) return;
    const va = inl.idx[a];
    const vb = inl.idx[z - 1] + 1;
    const runs = [];
    markRuns(inl.kids, va, vb, runs);
    for (const r of runs) {
      let { s0, s1 } = r;
      while (s0 < s1 && inl.src[s0] === ' ') s0++;
      while (s1 > s0 && inl.src[s1 - 1] === ' ') s1--;
      if (s1 > s0) out.push({ from: inl.abs[s0], to: inl.abs[s1 - 1] + 1, block: i });
    }
  });
  return out;
}

function markRuns(kids, a, b, out) {
  let run = null;
  const flush = () => { if (run) out.push(run); run = null; };
  const take = (s0, s1) => { run = run ? { s0: run.s0, s1 } : { s0, s1 }; };
  for (const k of kids) {
    if (k.v1 <= a || k.v0 >= b) { flush(); continue; }
    if (k.t === 'text') {
      const lo = Math.max(a, k.v0);
      const hi = Math.min(b, k.v1);
      take(k.s0 + (lo - k.v0), k.s0 + (hi - k.v0));
    } else if (k.atomic || (a <= k.v0 && b >= k.v1)) take(k.s0, k.s1);
    else { flush(); markRuns(k.kids, a, b, out); }
  }
  flush();
}

/** The highlighted text for a note file: plain, citations written as [n001], one string per block it touches. */
export function quoteParts(parsed, start, end) {
  const parts = [];
  parsed.model.blocks.forEach((b, i) => {
    if (b.end <= start || b.start >= end) return;
    const a = Math.max(start, b.start) - b.start;
    const z = Math.min(end, b.end) - b.start;
    const { inl } = parsed.nodes[i];
    if (z <= a) return;
    const s = plainOf(inl, inl.kids, inl.idx[a], inl.idx[z - 1] + 1).replace(/\s+/g, ' ').trim();
    if (s) parts.push(s);
  });
  return parts;
}

function plainOf(inl, kids, a, b) {
  let s = '';
  for (const k of kids) {
    if (k.v1 <= a || k.v0 >= b) continue;
    if (k.t === 'text') s += inl.vis.slice(Math.max(a, k.v0), Math.min(b, k.v1));
    else if (k.atomic) s += k.raw;
    else s += plainOf(inl, k.kids, a, b);
  }
  return s;
}
