// Report text helpers for the evaluation harness (pure, no files, no model).
//
// The harness measures a report from the outside, so everything that decides "what counts as a claim" lives here and is
// tested on its own. Sentence splitting, the Sources/glossary cut and the not-found phrases come from the engine's report.ts
// (read-only imports); the repetition detector below is written separately on purpose and imports nothing from the engine.

import { isNotFoundSentence, splitSentences, stripGlossary, stripSources } from '../engine/report.ts';

/** The heading of the section that lists open questions; its sentences are not claims. */
export const NOT_FOUND_SECTION = /^#{1,2}\s+what we could not find out\s*#*\s*$/i;

export interface Sentence {
  /** the sentence as written, without list marker, trimmed */
  text: string;
  /** the level 1-2 heading it sits under ('' before the first one) */
  section: string;
  /** cited ids in order of appearance, lower-case, duplicates kept ("n001", "c002") */
  citations: string[];
  /** true when the sentence, citations aside, contains a digit */
  hasNumber: boolean;
}

/** "[n001, n002]" -> "[n001] [n002]" (own copy, so the harness does not depend on the engine's normaliser) */
export function splitCitationGroups(text: string): string {
  return text.replace(/\[\s*([nc]\d{3,}(?:\s*[,;]\s*[nc]\d{3,})+)\s*\]/gi, (_m, ids: string) =>
    ids
      .split(/\s*[,;]\s*/)
      .map((id) => `[${id.toLowerCase()}]`)
      .join(' '),
  );
}

export function citationsIn(text: string): string[] {
  return [...splitCitationGroups(text).matchAll(/\[([nc]\d{3,})\]/gi)].map((m) => m[1].toLowerCase());
}

export const withoutCitations = (s: string): string => splitCitationGroups(s).replace(/[ \t]?\[[nc]\d{3,}\]/gi, '').replace(/[ \t]{2,}/g, ' ').trim();

/** The report without its Sources section (and the "From you" / "Assumptions" lists inside it) and without the glossary. */
export function bodyOf(report: string): string {
  return stripGlossary(stripSources(report)).trim();
}

const LIST_MARK = /^\s*(?:>\s*)*(?:[-*+]|\d{1,3}[.)])\s+/;
/** fewer words than this (citations aside) is a label or a fragment, not a claim */
export const MIN_CLAIM_WORDS = 3;

const wordCount = (s: string): number => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length;

/**
 * Prose sentences of the report body: no headings, no Sources, no glossary, no code fences, no table rows, no sentence of the
 * "What we could not find out" section, no sentence whose point is that something is not known. `includeNotFoundSection`
 * keeps that one section (used to count what the report admits it lacks).
 */
export function bodySentences(report: string, o: { includeNotFoundSection?: boolean } = {}): Sentence[] {
  const out: Sentence[] = [];
  let section = '';
  let skipSection = false;
  let inFence = false;
  for (const raw of bodyOf(report).split('\n')) {
    if (/^\s*```/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !raw.trim()) continue;
    const h = /^\s{0,3}(#{1,6})\s+(\S.*?)\s*#*\s*$/.exec(raw);
    if (h) {
      if (h[1].length <= 2) {
        section = h[2];
        skipSection = !o.includeNotFoundSection && NOT_FOUND_SECTION.test(raw.trim());
      }
      continue;
    }
    if (skipSection || /^\s*\|/.test(raw)) continue;
    const line = splitCitationGroups(raw.replace(LIST_MARK, ''));
    for (const piece of splitSentences(line)) {
      const text = piece.trim();
      if (!text || wordCount(withoutCitations(text)) < MIN_CLAIM_WORDS) continue;
      if (isNotFoundSentence(text)) continue;
      out.push({ text, section, citations: citationsIn(text), hasNumber: /\d/.test(withoutCitations(text)) });
    }
  }
  return out;
}

/** Level 2 headings of the body (the report's sections). */
export function sectionHeadings(report: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of bodyOf(report).split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const m = !inFence && /^##\s+(\S.*?)\s*#*\s*$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Host of a URL without a leading "www.", or '' when it is not a URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

// ---- repetition ----

/**
 * Two sentences count as the same statement when the Dice overlap of their content words is at least this.
 * Why 0.7: the same sentence with a citation moved, a word swapped or one clause added scores 0.8 to 1.0; a restatement of the
 * same fact in other words (a recommendation repeating a section) scores about 0.4 to 0.7; two different sentences that only
 * share the topic words ("AI", "studios", a tool name) score 0.4 or less. 0.7 catches copies and light rewrites and leaves
 * paraphrases alone, so the number answers "how much text is repeated" and not "how much is on the same topic".
 */
export const REPEAT_THRESHOLD = 0.7;
/** a sentence with fewer content words than this is never compared: short sentences overlap by chance */
export const REPEAT_MIN_WORDS = 5;

const FILLER = new Set(
  ('a an and are as at be been being but by can could did do does for from had has have how i if in into is it its may might more most no not of on or our so such ' +
    'than that the their them then there these they this those to was we were what when where which who whom why will with would you your also any each other ' +
    'about over under per via')
    .split(/\s+/),
);

/** Content words of a sentence: lower-case letters and digits, no filler words, plural "s" folded (so "tools" matches "tool"). */
export function contentWords(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of withoutCitations(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (FILLER.has(w)) continue;
    out.add(w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
  }
  return out;
}

export function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return (2 * both) / (a.size + b.size);
}

export interface RepeatPair {
  sentence: string;
  earlier: string;
  score: number;
}

/** Sentences that are near-duplicates of an earlier sentence (see REPEAT_THRESHOLD). `compared` = sentences long enough to compare. */
export function findRepeats(sentences: string[], threshold = REPEAT_THRESHOLD): { compared: number; pairs: RepeatPair[] } {
  const seen: { text: string; words: Set<string> }[] = [];
  const pairs: RepeatPair[] = [];
  for (const text of sentences) {
    const words = contentWords(text);
    if (words.size < REPEAT_MIN_WORDS) continue;
    let best: { text: string; score: number } | null = null;
    for (const e of seen) {
      const score = dice(words, e.words);
      if (score >= threshold && (!best || score > best.score)) best = { text: e.text, score };
    }
    if (best) pairs.push({ sentence: text, earlier: best.text, score: Math.round(best.score * 100) / 100 });
    seen.push({ text, words });
  }
  return { compared: seen.length, pairs };
}
