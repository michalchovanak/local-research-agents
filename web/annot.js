// Anchoring for the reader's own highlights and notes. Pure functions, no DOM: the browser and the server both use them.
//
// A highlight is anchored by TEXT, never by DOM offsets (the idea of the W3C TextQuoteSelector):
//   quote       the exact highlighted text
//   prefix      up to PREFIX_LEN characters before it
//   suffix      up to SUFFIX_LEN characters after it
//   heading     the "##" section it was in
//   occurrence  which of the identical quotes in the report it was (0 = first), the last tie-breaker
// The text it is resolved against is the "model" of a report: the text of its paragraphs and list items (no headings,
// no Sources list), one block per line. A model looks like { text, blocks: [{ start, end, section }], sections: [{ heading }] },
// where `text` is the blocks joined with "\n" and `section` is an index into `sections`.

export const COLOURS = ['yellow', 'green', 'blue', 'pink'];
export const LIMITS = { note: 5000, quote: 2000, context: 120, heading: 300, annotations: 500, reportNote: 20000, occurrence: 10000 };
export const PREFIX_LEN = 48;
export const SUFFIX_LEN = 48;

const LOOSE = { '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '–': '-', '—': '-', '‑': '-', '−': '-', ' ': ' ' };

/** One output character per input character (so offsets stay valid): whitespace becomes " ", quotes and dashes are plain, case is folded. */
export function canon(s) {
  return String(s).replace(/[\s\S]/g, (c) => {
    if (/\s/.test(c)) return ' ';
    if (LOOSE[c]) return LOOSE[c];
    const l = c.toLowerCase();
    return l.length === 1 ? l : c;
  });
}

/** Whitespace runs become one space and the ends are trimmed. */
export const squash = (s) => String(s).replace(/\s+/g, ' ').trim();

export const headingKey = (s) => canon(squash(s));

/** Index of the block that holds text offset `at` (the block before it when `at` is a separator), or -1. */
export function blockIndexAt(model, at) {
  const bs = model.blocks;
  let lo = 0;
  let hi = bs.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bs[mid].start <= at) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

export const headingAt = (model, at) => {
  const i = blockIndexAt(model, at);
  if (i < 0) return '';
  const s = model.sections[model.blocks[i].section];
  return s ? s.heading : '';
};

function allIndexes(hay, needle, cap = 2000) {
  const out = [];
  if (!needle) return out;
  for (let i = hay.indexOf(needle); i !== -1 && out.length < cap; i = hay.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/**
 * Anchor for the text between two offsets of the model text.
 * @returns {{quote:string,prefix:string,suffix:string,heading:string,occurrence:number}|null} null when the range holds no text
 */
export function makeAnchor(model, start, end) {
  const text = model.text;
  if (!(start >= 0 && end <= text.length && end > start)) return null;
  const quote = text.slice(start, end);
  if (!quote.trim()) return null;
  const flat = text.replace(/\s/g, ' ');
  const q = flat.slice(start, end);
  const occurrence = allIndexes(flat, q).filter((i) => i < start).length;
  return {
    quote,
    prefix: text.slice(Math.max(0, start - PREFIX_LEN), start),
    suffix: text.slice(end, end + SUFFIX_LEN),
    heading: headingAt(model, start),
    occurrence,
  };
}

/** How many non-space characters before `at` agree with the end of `prefix` (spaces and case do not count). */
function tailMatch(flat, at, prefix) {
  const p = canon(prefix);
  let i = at - 1;
  let j = p.length - 1;
  let n = 0;
  for (;;) {
    while (i >= 0 && flat[i] === ' ') i--;
    while (j >= 0 && p[j] === ' ') j--;
    if (i < 0 || j < 0 || flat[i] !== p[j]) return n;
    n++;
    i--;
    j--;
  }
}

function headMatch(flat, at, suffix) {
  const p = canon(suffix);
  let i = at;
  let j = 0;
  let n = 0;
  for (;;) {
    while (i < flat.length && flat[i] === ' ') i++;
    while (j < p.length && p[j] === ' ') j++;
    if (i >= flat.length || j >= p.length || flat[i] !== p[j]) return n;
    n++;
    i++;
    j++;
  }
}

/**
 * Finds a highlight in a (possibly changed) report.
 * Order: exact text (whitespace may differ), then the same text with quote marks, dashes and case ignored.
 * With several equal candidates the heading, then the text around it, then the occurrence number decide.
 * @returns {{start:number,end:number,how:'exact'|'loose',heading:string,moved:boolean,candidates:number}|null}
 */
export function resolveAnchor(model, anchor) {
  if (!anchor || typeof anchor.quote !== 'string') return null;
  const text = model.text;
  const q = squash(anchor.quote);
  if (!q || !text) return null;
  const spaced = text.replace(/\s/g, ' ');
  let how = 'exact';
  let cands = allIndexes(spaced, q);
  let flat = spaced;
  if (!cands.length) {
    flat = canon(text);
    cands = allIndexes(flat, canon(q));
    how = 'loose';
  }
  if (!cands.length) return null;
  const wantHeading = headingKey(anchor.heading || '');
  const occ = Number.isInteger(anchor.occurrence) ? anchor.occurrence : 0;
  let best = -1;
  let bestScore = -Infinity;
  cands.forEach((at, k) => {
    const h = headingAt(model, at);
    let score = wantHeading && headingKey(h) === wantHeading ? 1000 : 0;
    score += tailMatch(flat, at, anchor.prefix || '') + headMatch(flat, at + q.length, anchor.suffix || '');
    score -= Math.abs(k - occ) * 0.01;
    if (score > bestScore) { bestScore = score; best = k; }
  });
  const start = cands[best];
  const heading = headingAt(model, start);
  return { start, end: start + q.length, how, heading, moved: !!wantHeading && headingKey(heading) !== wantHeading, candidates: cands.length };
}

/** Anchor of a note on a section heading: its name and which of the equally named sections it is. */
export function makeSectionAnchor(model, sectionIndex) {
  const s = model.sections[sectionIndex];
  if (!s) return null;
  const key = headingKey(s.heading);
  let occurrence = 0;
  for (let i = 0; i < sectionIndex; i++) if (headingKey(model.sections[i].heading) === key) occurrence++;
  return { heading: s.heading, occurrence };
}

/** Index of the section a heading note belongs to, or -1 when the heading is gone. */
export function resolveSection(model, anchor) {
  if (!anchor || typeof anchor.heading !== 'string') return -1;
  const key = headingKey(anchor.heading);
  if (!key) return -1;
  const idx = [];
  model.sections.forEach((s, i) => { if (headingKey(s.heading) === key) idx.push(i); });
  if (!idx.length) return -1;
  const occ = Number.isInteger(anchor.occurrence) ? anchor.occurrence : 0;
  return idx[Math.min(occ, idx.length - 1)];
}

/**
 * Resolves every annotation against a model.
 * @returns {{ items: Array<{ a:object, hit:object|null, section:number, order:number }>, sections: ... }}
 * `hit` is the resolveAnchor result (highlights); `section` is the section index (heading notes, or the section of a hit); -1 when not found.
 * Items are returned in document order, the ones that are not found last.
 */
export function resolveAll(model, annotations) {
  const items = annotations.map((a) => {
    if (a.kind === 'section') {
      const section = resolveSection(model, a.anchor);
      return { a, hit: null, section, found: section >= 0, order: section >= 0 ? sectionStart(model, section) - 0.5 : Infinity };
    }
    const hit = resolveAnchor(model, a.anchor);
    const section = hit ? model.blocks[blockIndexAt(model, hit.start)].section : -1;
    return { a, hit, section, found: !!hit, order: hit ? hit.start : Infinity };
  });
  const created = (x) => Date.parse(x.a.createdAt) || 0;
  items.sort((x, y) => (x.order - y.order) || (created(x) - created(y)) || (x.a.id < y.a.id ? -1 : 1));
  return items;
}

/** Text offset where a section starts (its first block), or the end of the text for an empty section. */
export function sectionStart(model, sectionIndex) {
  for (const b of model.blocks) if (b.section >= sectionIndex) return b.start;
  return model.text.length;
}

/** Kind of a "##" section, by its heading (the same rules the reader uses to style it). */
export function sectionKind(text) {
  const t = String(text).trim().toLowerCase();
  if (/^(sources?\b|zdroje$|quellen$)/.test(t)) return 'sources';
  if (/terms explained|glossary|vysvetlenie pojmov|vysvětlení pojmů|begriffe erklärt/.test(t)) return 'terms';
  if (/could not find out|could(n't| not) be found|open questions|nepodarilo zistiť|nepodařilo zjistit|nicht herausfinden/.test(t)) return 'gaps';
  return '';
}

/**
 * Collapses whitespace like the reader does: runs become one space, the ends are trimmed.
 * @returns {{ text: string, idx: number[] }} idx[k] is the index in `s` of the character that became text[k]
 */
export function collapseWs(s) {
  let text = '';
  const idx = [];
  let pendingSpace = -1;
  for (let i = 0; i < s.length; i++) {
    if (/\s/.test(s[i])) {
      if (text && pendingSpace < 0) pendingSpace = i;
      continue;
    }
    if (pendingSpace >= 0) { text += ' '; idx.push(pendingSpace); pendingSpace = -1; }
    text += s[i];
    idx.push(i);
  }
  return { text, idx };
}

/** Joins block texts into a model: blocks = [{ text, section }], sections = [{ heading }]. */
export function buildModel(blockList, sections) {
  let text = '';
  const blocks = [];
  for (const b of blockList) {
    if (!b.text) continue;
    if (blocks.length) text += '\n';
    const start = text.length;
    text += b.text;
    blocks.push({ start, end: text.length, section: b.section, ...(b.extra || {}) });
  }
  return { text, blocks, sections };
}
