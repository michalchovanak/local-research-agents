// Deterministic report post-processing done by the engine, never by the model:
// heading normalisation and the "Terms explained" glossary.

import type { Fact, AssumptionView } from './human.ts';
import type { GlossaryTerm, Note } from './types.ts';

export const GLOSSARY_HEADING = '## Terms explained';
export const GLOSSARY_NOTE = "Explanations are the model's own and are not sourced.";

const KNOWN_TITLES = [
  'recommendation',
  'what leaders are doing',
  'what the research says',
  'what is new',
  'what is forecast',
  'what it costs and returns',
  'what can go wrong',
  'what we could not find out',
  'sources',
  'terms explained',
];

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Removes a surrounding ``` code fence. */
export function stripFences(s: string): string {
  const m = /^```[a-zA-Z]*\n([\s\S]*?)\n```\s*$/.exec(s.trim());
  return (m ? m[1] : s).trim();
}

/** Rewrite "[n001, n002]" as "[n001] [n002]" (also for the markers of the requester's facts: "[c001]"). */
export function normalizeCitations(text: string): string {
  return text.replace(/\[\s*([nc]\d{3,}(?:\s*[,;]\s*[nc]\d{3,})+)\s*\]/gi, (_m, ids: string) =>
    ids
      .split(/\s*[,;]\s*/)
      .map((id) => `[${id.toLowerCase()}]`)
      .join(' '),
  );
}

/** Removes every [nXXX] / [cXXX] whose id is not in `valid` (the space before it goes too). Ids are compared lower-case; kept ones are lower-cased. */
export function sanitizeCitations(text: string, valid: Set<string>): string {
  return normalizeCitations(text).replace(/([ \t]?)\[([nc]\d{3,})\]/gi, (_m, sp: string, id: string) => (valid.has(id.toLowerCase()) ? `${sp}[${id.toLowerCase()}]` : ''));
}

const CITE_RE = /[ \t]?\[[nc]\d{3,}\]/gi;
const sentenceKey = (s: string) => s.replace(CITE_RE, '').replace(/^\s*[-*]\s+/, '').replace(/[.!?]\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Strips citations from sentences that are glossary explanations: everything inside the glossary section, and in the body
 * every whole sentence that equals a term's explanation (a general definition is not a sourced fact).
 */
export function stripGlossaryCitations(report: string, terms: GlossaryTerm[]): string {
  const defs = new Set(terms.map((t) => sentenceKey(t.explanation)).filter((k) => k.length >= 20));
  let inGlossary = false;
  return report
    .split('\n')
    .map((line) => {
      if (/^#{1,2}\s+\S/.test(line)) inGlossary = /^#{1,2}\s+terms explained\s*#*\s*$/i.test(line.trim());
      if (inGlossary) return line.replace(CITE_RE, '');
      if (!defs.size || !/\[[nc]\d{3,}\]/i.test(line)) return line;
      // a sentence = text up to its end mark, followed by any citations
      return line.replace(/[^.!?]+[.!?]?(?:\s*\[[nc]\d{3,}\])+/g, (sent) => (defs.has(sentenceKey(sent)) ? sent.replace(CITE_RE, '') : sent));
    })
    .join('\n');
}

/** Removes a `## Terms explained` section (up to the next level 1-2 heading or the end). Safe to call on any text. */
export function stripGlossary(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^#{1,2}\s+terms explained\s*#*\s*$/i.test(line.trim())) {
      skipping = true;
      continue;
    }
    if (skipping && /^#{1,2}\s+\S/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\s+$/, '') + '\n';
}

/** Cleans the reader's terms: one line each, no duplicates (case-insensitive), sorted alphabetically. */
export function cleanTerms(terms: GlossaryTerm[]): GlossaryTerm[] {
  const seen = new Set<string>();
  const out: GlossaryTerm[] = [];
  for (const t of terms) {
    const term = oneLine(String(t.term ?? '')).replace(/\*+/g, '').slice(0, 80);
    const explanation = oneLine(String(t.explanation ?? '').replace(/[ \t]?\[[nc]\d{3,}\]/gi, '')).slice(0, 400);
    const key = term.toLowerCase();
    if (!term || !explanation || seen.has(key)) continue;
    seen.add(key);
    out.push({ term, explanation });
  }
  return out.sort((a, b) => a.term.localeCompare(b.term, 'en', { sensitivity: 'base' }));
}

/** Strips any earlier glossary, then appends a fresh one built from `terms`. Without usable terms nothing is appended. */
export function appendGlossary(report: string, terms: GlossaryTerm[]): string {
  const base = stripGlossary(report);
  const list = cleanTerms(terms);
  if (!list.length) return base;
  return `${base}\n${GLOSSARY_HEADING}\n\n${GLOSSARY_NOTE}\n\n${list.map((t) => `**${t.term}** — ${t.explanation}`).join('\n\n')}\n`;
}

function isHeading(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+\S/.test(line);
}

/** A short standalone line that could be a heading someone forgot to mark. */
function headingLike(line: string): boolean {
  const t = line.trim();
  if (!t || t.length >= 60 || t.length < 3) return false;
  if (/[.!?:;,]$/.test(t)) return false;
  if (/\[[nc]\d{3,}\]/i.test(t)) return false;
  if (/^([-*+>|#]|\d{1,3}[.)])\s/.test(t) || /[*_`|]/.test(t)) return false;
  return /^\p{Lu}/u.test(t);
}

/**
 * Turns unmarked section titles into markdown headings. Conservative:
 * - a line that equals a known section title (case-insensitive, optional trailing colon) becomes `## Title`;
 * - only when the report has no markdown heading at all, other short standalone lines (under 60 chars, no final
 *   punctuation, no citation, capitalised) that sit between blank lines and are followed by a paragraph become headings too,
 *   the very first of them as `# Title`.
 */
export function normalizeHeadings(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const hasHeading = lines.some(isHeading);
  const out = [...lines];
  let inFence = false;
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence || !line.trim()) continue;
    if (isHeading(line)) {
      first = false;
      continue;
    }
    const prevBlank = i === 0 || !lines[i - 1].trim();
    const nextBlank = i + 1 < lines.length && !lines[i + 1].trim();
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    const followed = j < lines.length && !isHeading(lines[j]);
    if (!prevBlank || !followed) {
      first = false;
      continue;
    }
    const bare = line.trim().replace(/:$/, '');
    const known = KNOWN_TITLES.includes(bare.toLowerCase()) && bare.length < 60;
    if (known && (nextBlank || j === i + 1)) {
      out[i] = '## ' + bare;
    } else if (!hasHeading && nextBlank && headingLike(line) && (first || lines[j].trim().length >= 40)) {
      out[i] = (first ? '# ' : '## ') + line.trim();
    }
    first = false;
  }
  return out.join('\n');
}

// ---- numbers as digits ----

const UNITS: Record<string, number> = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 };
const TEENS: Record<string, number> = { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const alt = (o: Record<string, number>) => Object.keys(o).join('|');
/** zero to ninety-nine, written out ("twenty-five", "twenty five", "nine") */
const CARD99 = `(?:(?:${alt(TENS)})(?:[-\\s](?:${alt(UNITS)}))?|${alt(TEENS)}|${alt(UNITS)})`;
const HUNDRED = '(?:one|a)\\s+hundred';
const NOT_AFTER = '(?<![\\w-])(?<!(?:hundred|thousand|million|billion|point)\\s+(?:and\\s+)?)';
const PERCENT_RE = new RegExp(`${NOT_AFTER}(${HUNDRED}|${CARD99})\\s+(?:percent|per\\s+cent)\\b`, 'gi');
const UNIT_WORDS = '(?:hours|days|weeks|months|years|times|people|agencies|studios|employees)';
/** "<n> to|or|and <n> unit" or "<n> unit"; a lone "one" is left alone ("one of the", "no one") */
const UNIT_RE = new RegExp(`${NOT_AFTER}(?:(${CARD99})(\\s+(?:to|or|and)\\s+))?(${CARD99})\\s+${UNIT_WORDS}\\b`, 'g');

function wordsToNumber(w: string): number | null {
  const s = w.toLowerCase().trim().replace(/\s+/g, ' ');
  if (/^(one|a) hundred$/.test(s)) return 100;
  const parts = s.split(/[-\s]/);
  if (parts.length === 1) return UNITS[parts[0]] ?? TEENS[parts[0]] ?? TENS[parts[0]] ?? null;
  if (parts.length === 2 && parts[0] in TENS && parts[1] in UNITS && UNITS[parts[1]] > 0) return TENS[parts[0]] + UNITS[parts[1]];
  return null;
}

/** [start, end) ranges that must not be touched: quotes, citations, code, links. */
function protectedRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const re of [/"[^"\n]*"/g, /“[^”\n]*”/g, /„[^“”\n]*[“”]/g, /«[^»\n]*»/g, /`[^`\n]*`/g, /\[[nc]\d{3,}\]/gi, /\]\([^)\n]*\)/g, /https?:\/\/[^\s)]+/g]) {
    for (const m of text.matchAll(re)) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

/** True when `pos` starts a sentence: start of a line (after a list or heading marker), or after . ! ? (citations and closing marks ignored). */
function atSentenceStart(text: string, pos: number): boolean {
  const line = text.slice(text.lastIndexOf('\n', pos - 1) + 1, pos);
  const rest = line.replace(/^[ \t>*_#-]*(?:\d{1,3}[.)][ \t]+)?/, '');
  if (!rest.trim()) return true;
  const t = rest.replace(/(?:\s*\[[nc]\d{3,}\])+\s*$/i, '').replace(/[\s"”'’)*_]+$/, '');
  return t === '' || /[.!?]$/.test(t);
}

/** Replaces the matches of `re` that do not touch a protected range; `fn` returns the replacement. */
function replaceOutside(text: string, re: RegExp, fn: (groups: (string | undefined)[], whole: string, offset: number) => string): string {
  const prot = protectedRanges(text);
  return text.replace(re, (...args: unknown[]) => {
    const m = args[0] as string;
    const groups = args.slice(1, -2) as (string | undefined)[];
    const offset = args[args.length - 2] as number;
    if (prot.some(([a, b]) => offset < b && offset + m.length > a)) return m;
    return fn(groups, m, offset);
  });
}

/**
 * Spelled numbers to digits, deterministically: "eighty-five percent" -> "85%", "37 percent" -> "37%", and spelled
 * cardinals up to ninety-nine before hours/days/weeks/months/years/times/people/agencies/studios/employees
 * ("three weeks" -> "3 weeks"). Never inside quotes, citations, code or links; the unit rule never at a sentence start.
 */
export function numbersToDigits(text: string): string {
  let out = replaceOutside(text, PERCENT_RE, ([num], m) => {
    const n = wordsToNumber(num!);
    return n === null ? m : `${n}%`;
  });
  out = replaceOutside(out, /(?<![\w.,-])(\d+(?:[.,]\d+)?)\s+(?:percent|per\s+cent)\b/gi, ([d]) => `${d}%`);
  const base = out;
  return replaceOutside(base, UNIT_RE, ([first, sep, second], m, offset) => {
    if (atSentenceStart(base, offset)) return m;
    const b = wordsToNumber(second!);
    const a = first ? wordsToNumber(first) : null;
    if (b === null || (first && a === null)) return m;
    if (!first && /^one$/i.test(second!.trim())) return m;
    if (/^[A-Z]/.test(first ?? second!)) return m; // capitalised mid-sentence: probably a name
    return `${first ? `${a}${sep}` : ''}${b} ${m.slice(m.search(/\s[a-z]+$/i)).trim()}`;
  });
}

// ---- Sources section ----

export const SOURCES_HEADING = '## Sources';

/** Removes a `## Sources` section (up to the next level 1-2 heading or the end). Safe to call on any text. */
export function stripSources(text: string): string {
  const out: string[] = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (/^#{1,2}\s+sources\s*#*\s*$/i.test(line.trim())) {
      skipping = true;
      continue;
    }
    if (skipping && /^#{1,2}\s+\S/.test(line)) skipping = false;
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\s+$/, '') + '\n';
}

/** Note ids cited in `text` in order of first citation. */
export function citedInOrder(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[(n\d{3,})\]/gi)) seen.add(m[1].toLowerCase());
  return [...seen];
}

function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Fact ids ([c001]) cited in `text` in order of first citation. */
export function citedFactsInOrder(text: string): string[] {
  const seen = new Set<string>();
  for (const m of text.matchAll(/\[(c\d{3,})\]/gi)) seen.add(m[1].toLowerCase());
  return [...seen];
}

/** What the requester told us, for the engine-appended part of the report. */
export interface SourcesHuman {
  facts: Fact[];
  /** questions nobody answered, with the assumption the team worked with */
  assumptions: AssumptionView[];
}

export const FROM_YOU_HEADING = '### From you';
export const ASSUMPTIONS_HEADING = '### Assumptions';

/**
 * Strips any earlier Sources section, then appends `## Sources`: every note cited in the report, in order of first
 * citation, as `- [n012] Title — host, published (or undated) — URL (tag)`; the tag lists the note's weakReasons.
 * With `human`, a second list `### From you` holds the requester's facts the report cites (`- [c001] text`; a fact is not a
 * web source) and `### Assumptions` the assumptions for questions nobody answered. Both sub-lists belong to the Sources
 * section (they are removed with it). Put it before the glossary (appendGlossary keeps it in place). Nothing to list, nothing appended.
 */
export function appendSources(report: string, notes: Note[], human?: SourcesHuman): string {
  const base = stripSources(report);
  const byId = new Map(notes.map((n) => [n.noteId, n]));
  const lines: string[] = [];
  const body = stripGlossary(base);
  for (const id of citedInOrder(body)) {
    const n = byId.get(id);
    if (!n) continue;
    const host = hostOfUrl(n.url);
    const title = oneLine(n.title).replace(/[\[\]]/g, '');
    const where = `${host ? host + ', ' : ''}${n.published ?? 'undated'}`;
    const tag = n.weakReasons?.length ? ` (${n.weakReasons.join('; ')})` : '';
    lines.push(`- [${id}] ${title} — ${where} — ${n.url}${tag}`);
  }
  const factLines: string[] = [];
  const assumptionLines: string[] = [];
  if (human) {
    const facts = new Map(human.facts.map((f) => [f.id, f]));
    for (const id of citedFactsInOrder(body)) {
      const f = facts.get(id);
      if (f) factLines.push(`- [${id}] ${oneLine(f.text)}`);
    }
    for (const a of human.assumptions) assumptionLines.push(`- ${oneLine(a.assumption)} (asked: ${oneLine(a.question)}; not answered)`);
  }
  if (!lines.length && !factLines.length && !assumptionLines.length) return base;
  const parts = [SOURCES_HEADING, ''];
  if (lines.length) parts.push(...lines, '');
  if (factLines.length) parts.push(FROM_YOU_HEADING, '', ...factLines, '');
  if (assumptionLines.length) parts.push(ASSUMPTIONS_HEADING, '', ...assumptionLines, '');
  const block = parts.join('\n');
  // placed before the glossary when one exists
  const g = base.search(/^## terms explained\s*$/im);
  return g >= 0 ? `${base.slice(0, g)}${block}\n${base.slice(g)}` : `${base}\n${block}`;
}

// ---- polish passes (deterministic clean-up of written sections) ----

/** a citation directly before sentence punctuation: "[n039] ." -> "[n039]."; also collapses double spaces inside lines */
export function fixCitationSpacing(text: string): string {
  return text
    .split('\n')
    .map((l) => {
      const lead = /^\s*/.exec(l)![0];
      return lead + l.slice(lead.length).replace(/(\[[nc]\d{3,}\])[ \t]+([.,;:!?])/gi, '$1$2').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+$/, '');
    })
    .join('\n');
}

const ABBREV = /(?:^|[\s(])(?:[A-Za-z]\.[A-Za-z]|[A-Z]|vs|Dr|Mr|Mrs|Ms|Prof|Inc|Ltd|Corp|Co|St|No|approx|e\.g|i\.e)$/;

/**
 * Splits one line of prose into sentences. Citations that follow the end mark ("... done. [n001]") or sit before it
 * ("... done [n001].") belong to the sentence. Each piece keeps its trailing whitespace, so `join('')` is the line.
 * Abbreviations ("U.S.", "Inc.") and decimals do not end a sentence.
 */
export function splitSentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  const re = /[.!?]((?:[ \t]*\[[nc]\d{3,}\])*)/gi;
  for (const m of line.matchAll(re)) {
    const end = m.index + m[0].length;
    const rest = line.slice(end);
    if (rest !== '' && !/^\s/.test(rest)) continue; // "13.9", "e.g.x"
    const next = rest.trimStart()[0];
    if (next !== undefined && !/[A-Z0-9"“‘'(\[*_$€£]/.test(next)) continue; // lower-case continuation: an abbreviation
    if (m[0][0] === '.' && !m[1] && ABBREV.test(line.slice(start, m.index))) continue;
    const ws = /^\s*/.exec(rest)![0];
    out.push(line.slice(start, end + ws.length));
    start = end + ws.length;
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

const LIST_PREFIX = /^(\s*(?:[-*+]|\d{1,3}[.)])\s+)/;
const CITES_TAIL = /(?:\s*\[[nc]\d{3,}\])+/gi;

// ---- sentences about what was NOT found ----

const NOT_FOUND_PATTERNS: RegExp[] = [
  /\bnot known from the (?:sources?|notes?)\b/i,
  /\b(?:is|are|was|were) not (?:stated|given|specified|disclosed|published|available|documented) in (?:the|any) (?:sources?|notes?)\b/i,
  /\b(?:sources?|notes?|page|pages|report|reports) (?:do|does|did) not (?:state|say|specify|mention|provide|give|disclose|publish|list)\b/i,
  /\bno (?:usable |available )?(?:sources?|notes?) (?:state|states|give|gives|provide|provides|list|lists|mention|mentions|say|says)\b/i,
  /\b(?:could|can) not be (?:found|determined) in the (?:sources?|notes?)\b/i,
  /\bnothing in the (?:sources?|notes?)\b/i,
];

/** A sentence whose point is that something is missing or unknown (a clear, small set of phrasings). */
export function isNotFoundSentence(s: string): boolean {
  const t = s.replace(CITES_TAIL, '');
  return NOT_FOUND_PATTERNS.some((re) => re.test(t));
}

const wordCount = (s: string) => s.replace(CITES_TAIL, '').split(/\s+/).filter(Boolean).length;

/** "A fact, though the exact price is not known from the sources [n001]." -> "A fact [n001]." ; null when nothing worth keeping is left */
function trimNotFoundTail(s: string): string | null {
  const re = /,\s*(?:though|although|but|while|and)\b/gi;
  const cuts = [...s.matchAll(re)].map((m) => m.index).reverse();
  for (const i of cuts) {
    const head = s.slice(0, i);
    const tail = s.slice(i);
    if (isNotFoundSentence(tail) && !isNotFoundSentence(head) && wordCount(head) >= 4) {
      const cites = [...new Set([...head.matchAll(/\[([nc]\d{3,})\]/gi), ...tail.matchAll(/\[([nc]\d{3,})\]/gi)].map((m) => m[1].toLowerCase()))];
      const bare = head.replace(CITES_TAIL, '').replace(/[\s,;:]+$/, '');
      return `${bare}${cites.map((c) => ` [${c}]`).join('')}.`;
    }
  }
  return null;
}

/**
 * Removes sentences about missing information from a body section or the recommendation (they belong only in
 * "What we could not find out"): their citations go with them, no double spaces remain, a line or list item that
 * becomes empty is dropped (numbered items are renumbered). A trailing ", though ... is not known from the sources"
 * clause is cut off and the fact in front of it stays.
 */
export function stripNotFoundSentences(text: string): string {
  const out: string[] = [];
  let droppedNumbered = false;
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence || !line.trim() || /^\s{0,3}#{1,6}\s/.test(line) || !isNotFoundSentence(line)) {
      out.push(line);
      continue;
    }
    const prefix = LIST_PREFIX.exec(line)?.[1] ?? '';
    const kept: string[] = [];
    for (const sent of splitSentences(line.slice(prefix.length))) {
      if (!isNotFoundSentence(sent)) {
        kept.push(sent);
        continue;
      }
      const trimmed = trimNotFoundTail(sent.trimEnd());
      if (trimmed) kept.push(trimmed + ' ');
    }
    const body = kept.join('').replace(/\s+/g, ' ').trim();
    if (!body) {
      if (/^\s*\d/.test(prefix)) droppedNumbered = true;
      continue;
    }
    out.push(prefix + body);
  }
  let res = out.join('\n').replace(/\n{3,}/g, '\n\n');
  if (droppedNumbered) {
    let k = 0;
    const base = Number(firstNum(res));
    res = res.replace(/^(\s*)(\d{1,3})([.)])(\s+)/gm, (_m, a: string, _n: string, p: string, s: string) => `${a}${base + k++}${p}${s}`);
  }
  return res.replace(/^\s*\n/, '');
}
const firstNum = (t: string) => /^\s*(\d{1,3})[.)]\s/m.exec(t)?.[1] ?? '1';

// ---- attribution ----

const LABELS = '(?:unclassified|unknown|unrated|unverified|weak|keep|aggregator|vendor claim|primary|publication|other|practice|research|technology|forecast|economics|risks)';
/** "According to the unclassified source," / "As summarised by the weak note," at the start of a sentence */
const LABEL_LEAD = new RegExp(`^(?:According to|As (?:summari[sz]ed|reported|stated) by|Per)\\s+(?:the|an?)\\s+${LABELS}\\s+(?:source|page|site|report|publisher|claim|note|lens|verdict|label)s?\\s*,\\s*`, 'i');
/** the same phrase in the middle of a sentence: ", according to the unclassified source," / "(according to the weak note)" */
const LABEL_MID = new RegExp(`\\s*[,(]\\s*(?:according to|as (?:summari[sz]ed|reported|stated) by|per)\\s+(?:the|an?)\\s+${LABELS}\\s+(?:source|page|site|report|publisher|claim|note|lens|verdict|label)s?\\s*[,)]?`, 'gi');
const LABEL_NOUN = new RegExp(`\\b(the|an?)\\s+${LABELS}\\s+(source|publisher|lens|verdict|label)\\b`, 'gi');
const VENDOR_WORDS = '(?:the|a|an)\\s+vendor(?:\'s (?:own )?(?:claim|report|blog|page))?(?: (?:report|claim|blog|page))?';
const VENDOR_LEAD = new RegExp(`^(?:According to|As (?:summari[sz]ed|reported|stated) by|Per)\\s+${VENDOR_WORDS}\\s*,\\s*`, 'i');
const VENDOR_MID_SRC = `\\s*[,(]\\s*(?:according to|as (?:summari[sz]ed|reported|stated) by|per)\\s+${VENDOR_WORDS}\\s*[,)]?`;
const VENDOR_MID = new RegExp(VENDOR_MID_SRC, 'gi');
const VENDOR_MID_TEST = new RegExp(VENDOR_MID_SRC, 'i');

/** a removed ", according to X," between commas leaves one comma; a parenthesis or a trailing comma form leaves nothing */
const midRepl = (m: string) => (/^\s*,/.test(m) && /,\s*$/.test(m) ? ',' : '');
const upFirst = (s: string) => s.replace(/^(\s*(?:[("“'*_]*))([a-z])/, (_m, a: string, b: string) => a + b.toUpperCase());

/**
 * Attribution clean-up, per line (a line is one paragraph or list item):
 * - internal labels never appear in prose: "According to the unclassified source, X" -> "X" (capitalised), also in the
 *   middle of a sentence; "the unclassified source" -> "the source";
 * - "According to the vendor," (also "As summarised by the vendor,", "(according to the vendor)") is kept at most once per
 *   source in a paragraph: dropped when an earlier sentence of the line already cites the same note or already used it.
 */
export function fixAttribution(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      if (/^\s{0,3}#{1,6}\s/.test(line) || !/(according to|as (?:summari[sz]ed|reported|stated) by|per\s+(?:the|an?)|\b(?:the|an?)\s+\w+\s+(?:source|publisher|lens|verdict|label)\b)/i.test(line)) return line;
      const prefix = LIST_PREFIX.exec(line)?.[1] ?? '';
      const seenCites = new Set<string>();
      let seenVendor = false;
      const sents = splitSentences(line.slice(prefix.length)).map((sent) => {
        let s = sent;
        const lead = s.length - s.trimStart().length;
        const pad = s.slice(0, lead);
        s = s.slice(lead);
        if (LABEL_LEAD.test(s)) s = upFirst(s.replace(LABEL_LEAD, ''));
        s = s.replace(LABEL_MID, midRepl).replace(LABEL_NOUN, (_m, art: string, noun: string) => `${art} ${noun === 'source' || noun === 'publisher' ? noun : 'source'}`);
        const ids = [...s.matchAll(/\[(n\d{3,})\]/gi)].map((m) => m[1].toLowerCase());
        const redundant = ids.length ? ids.every((id) => seenCites.has(id)) : seenVendor;
        if (VENDOR_LEAD.test(s)) {
          if (redundant) s = upFirst(s.replace(VENDOR_LEAD, ''));
          seenVendor = true;
        }
        if (VENDOR_MID_TEST.test(s)) {
          if (redundant || seenVendor) s = s.replace(VENDOR_MID, midRepl);
          seenVendor = true;
        }
        for (const id of ids) seenCites.add(id);
        return pad + s;
      });
      return prefix + sents.join('');
    })
    .join('\n');
}

/** The usual deterministic clean-up of one written section: missing-information sentences (body sections only), attribution, spacing. */
export function polishText(text: string, opts: { stripNotFound: boolean }): string {
  let t = text;
  if (opts.stripNotFound) t = stripNotFoundSentences(t);
  return fixCitationSpacing(fixAttribution(t)).trim();
}

// ---- recommendation length ----

/** the sentence limit per recommendation item */
export const REC_MAX_SENTENCES = 4;

/** The numbered items of a recommendation (an item = its first line plus following non-numbered, non-empty lines). */
export function recommendationItems(text: string): string[] {
  const items: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*\d{1,2}[.)]\s+(.*)$/.exec(line);
    if (m) items.push(m[1]);
    else if (items.length && line.trim() && !/^\s{0,3}#/.test(line)) items[items.length - 1] += ' ' + line.trim();
  }
  return items;
}

export const sentenceCount = (item: string) => splitSentences(item.trim()).filter((s) => s.trim()).length;

/** 1-based numbers of items with more than `max` sentences */
export function overlongItems(text: string, max = REC_MAX_SENTENCES): number[] {
  return recommendationItems(text).flatMap((it, i) => (sentenceCount(it) > max ? [i + 1] : []));
}

/** sentences beyond the limit, summed over all items (0 = all items fit) */
export function excessSentences(text: string, max = REC_MAX_SENTENCES): number {
  return recommendationItems(text).reduce((a, it) => a + Math.max(0, sentenceCount(it) - max), 0);
}
