// Repeated content: the sections of a report are written separately, so the same fact with the same citation can appear in
// several of them. This pass is deterministic (no model call): a sentence of a later section that repeats a sentence of an
// earlier section is removed. It never touches the Recommendation (it may restate), "What we could not find out", Sources or
// the glossary (the caller only passes body sections), and it never empties a section, a list item, or orphans a list lead-in.

import { splitSentences } from './report.ts';

/**
 * Overlap threshold. A later sentence repeats an earlier one when at least this share of ITS content words (stopwords out,
 * plural s cut) is found in the earlier sentence. 0.85 on at least DEDUP_MIN_WORDS words means: of 6 words all must match, of
 * 7 to 12 one may differ, so a reworded copy ("costs" for "charges") is caught, while a sentence that adds a new fact (3+
 * new words in a typical 12-word sentence) is not. Measured on the later sentence only, so a short later sentence that is wholly
 * contained in a longer earlier one counts as a repeat, but a later sentence that goes beyond the earlier one never does.
 */
export const DEDUP_COVER = 0.85;
/** shorter sentences ("It is cheap [n001].") are too generic to call a repeat */
export const DEDUP_MIN_WORDS = 6;

const STOP = new Set(
  ('a an the of to in on at for by with from and or but is are was were be been being it its this that these those as per than then also which who whom ' +
    'has have had do does did can could will would should may might there their they them we our you your so such into about over under up out ' +
    'what how why when where whose any each other another').split(/\s+/),
);
/** words that flip a statement: both sentences must agree on having one */
const NEGATION = new Set(['not', 'no', 'never', 'without', 'none', 'cannot', 'neither', 'nor']);

const CITE_ALL = /\[([nc]\d{3,})\]/gi;
const CITE_STRIP = /[ \t]?\[[nc]\d{3,}\]/gi;

export interface Sent {
  /** the sentence as written (with its citations and trailing whitespace) */
  raw: string;
  cites: Set<string>;
  words: Set<string>;
  nums: Set<string>;
  negated: boolean;
}

/** citations, normalised content words, numbers and negation of one sentence */
export function analyse(raw: string): Sent {
  const cites = new Set([...raw.matchAll(CITE_ALL)].map((m) => m[1].toLowerCase()));
  const text = raw.replace(CITE_STRIP, '').toLowerCase();
  const words = new Set<string>();
  const nums = new Set<string>();
  let negated = false;
  for (const tok of text.match(/[\p{L}\p{N}][\p{L}\p{N}%$€£.,'’-]*/gu) ?? []) {
    let w = tok.replace(/^[.,'’-]+|[.,'’-]+$/g, '');
    if (!w) continue;
    if (/\d/.test(w)) {
      nums.add(w.replace(/[.,]+$/, ''));
      words.add(w);
      continue;
    }
    if (w.endsWith("n't") || w.endsWith('n’t')) negated = true;
    if (NEGATION.has(w)) negated = true;
    if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    if (w.length < 2 || STOP.has(w)) continue;
    words.add(w);
  }
  return { raw, cites, words, nums, negated };
}

/** true when `later` repeats `earlier`: its citations are a non-empty subset of the earlier ones and its content words are covered */
export function repeats(later: Sent, earlier: Sent): boolean {
  if (!later.cites.size || later.words.size < DEDUP_MIN_WORDS) return false;
  for (const c of later.cites) if (!earlier.cites.has(c)) return false;
  if (later.negated !== earlier.negated) return false;
  for (const n of later.nums) if (!earlier.nums.has(n)) return false;
  let shared = 0;
  for (const w of later.words) if (earlier.words.has(w)) shared++;
  return shared / later.words.size >= DEDUP_COVER;
}

export interface DedupInput {
  heading: string;
  text: string;
}
export interface DedupOutput {
  heading: string;
  text: string;
  removed: number;
}

const LIST_ITEM = /^(\s*(?:[-*+]|\d{1,3}[.)])\s+)/;
const endsWithColon = (s: string) => /:\s*(?:\[[nc]\d{3,}\]\s*)*$/i.test(s.trim());

interface Part {
  lines: string[];
  /** per line: the sentences (null = not prose: blank, heading, fence, table) */
  sents: (Sent[] | null)[];
  prefix: string[];
  list: boolean[];
}

function parse(text: string): Part {
  const lines = text.split('\n');
  const part: Part = { lines, sents: [], prefix: [], list: [] };
  let fence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) fence = !fence;
    const prose = !fence && !/^\s*```/.test(line) && line.trim() !== '' && !/^\s{0,3}#{1,6}\s/.test(line) && !/^\s*\|/.test(line) && !/^\s*([-*_]\s*){3,}$/.test(line);
    const lead = prose ? LIST_ITEM.exec(line)?.[1] ?? '' : '';
    part.prefix.push(lead);
    part.list.push(!!lead);
    part.sents.push(prose ? splitSentences(line.slice(lead.length)).filter((s) => s.trim() !== '').map(analyse) : null);
  }
  return part;
}

/**
 * Removes from each section the sentences that repeat a sentence of an EARLIER section (compared with the sentences that
 * stay there). `sections` are the body sections in report order; pass the Recommendation, "What we could not find out" and
 * placeholders out. A sentence stays when removing it would leave its list item empty, when it ends with ":" (a list lead-in),
 * or when the section would be left without any sentence. Returns the new texts (same order); an unchanged section is returned as it came.
 */
export function dedupSections(sections: DedupInput[]): DedupOutput[] {
  const kept: Sent[] = [];
  return sections.map((sec) => {
    const part = parse(sec.text);
    const drop = part.sents.map((ss) => (ss ? ss.map(() => false) : null));
    let removed = 0;
    part.sents.forEach((ss, i) => {
      if (!ss) return;
      const flags = ss.map((s) => !endsWithColon(s.raw) && kept.some((k) => repeats(s, k)));
      if (!flags.some(Boolean)) return;
      // a list item keeps at least one sentence; a paragraph may disappear whole
      if (part.list[i] && flags.every(Boolean)) return;
      flags.forEach((f, k) => (drop[i]![k] = f));
    });
    // a section keeps at least one sentence
    const remaining = part.sents.reduce((n, ss, i) => n + (ss ? ss.filter((_, k) => !drop[i]![k]).length : 0), 0);
    if (remaining === 0) for (const d of drop) d?.fill(false);
    // a lead-in ("...:") stays only with its list: never drop the paragraph before a list item when it ends with ":" (guarded above)
    const out: string[] = [];
    part.lines.forEach((line, i) => {
      const ss = part.sents[i];
      if (!ss) return void out.push(line);
      const keep = ss.filter((_, k) => !drop[i]![k]);
      removed += ss.length - keep.length;
      if (keep.length === ss.length) return void out.push(line);
      if (!keep.length) return; // a whole paragraph line is gone
      out.push(part.prefix[i] + keep.map((s) => s.raw).join('').trimEnd());
    });
    for (const [i, ss] of part.sents.entries()) if (ss) ss.forEach((s, k) => !drop[i]![k] && kept.push(s));
    if (!removed) return { heading: sec.heading, text: sec.text, removed: 0 };
    return { heading: sec.heading, text: out.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\s*\n/, '').trim(), removed };
  });
}
