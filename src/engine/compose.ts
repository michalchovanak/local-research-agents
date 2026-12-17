// Report composition: outline -> one call per section -> recommendation, with a section cache across rounds,
// and the reader-driven revision of single sections. Pure engine logic around the provider's LLM methods.

import { RunAbort } from './abort.ts';
import { LENS_HEADINGS, LENS_IDS, shortTopic } from './lenses.ts';
import { looksNotFound } from './i18n.ts';
import { mapPool, parallelism } from './parallel.ts';
import { normForQuote } from './pages.ts';
import { excessSentences, fixCitationSpacing, normalizeCitations, numbersToDigits, overlongItems, polishText, REC_MAX_SENTENCES, sanitizeCitations, stripFences } from './report.ts';
import { dedupSections } from './dedup.ts';
import { COMPARISON_HEADING, SUMMARY_MAX_SECTIONS, TABLE_MAX_NOTES, hasTable, outsideTables, wantsTable } from './format.ts';
import type { DedupOutput } from './dedup.ts';
import type { SectionCache } from './store.ts';
import type { Ctx, Note, OutlineInput, Provider, RawOutline, SectionHint } from './types.ts';

export const RECOMMENDATION_HEADING = 'Recommendation';
export const NOT_FOUND_HEADING = 'What we could not find out';
/** the outline has at most this many sections, the "could not find out" section included */
export const MAX_SECTIONS = 8;
/** at most this many sections are rewritten after the reader's pass */
export const MAX_SECTION_REVISIONS = 3;
export const SECTION_PLACEHOLDER = 'This section could not be written in this round.';
export const EMPTY_SECTION = 'No usable note covers this topic yet; it is not known from the sources.';
export const NO_RECOMMENDATION = 'No recommendation could be written in this round; the sections below hold the findings.';

export interface OutlineSection {
  heading: string;
  noteIds: string[];
  /** the comparison table of format "table" (added by the engine, never by the editor) */
  table?: boolean;
}
export interface Outline {
  title: string;
  sections: OutlineSection[];
}

export interface DocSection {
  heading: string;
  noteIds: string[];
  text: string;
  /** cache = reused, llm = written this round, static = no LLM call needed, placeholder = writing failed */
  source: 'cache' | 'llm' | 'static' | 'placeholder';
  /** cache key; null for sections that are never cached */
  key: string | null;
  /** the text as written, set only while the repeated-sentence pass has shortened `text` (the pass always starts from this) */
  full?: string;
  /** sentences the repeated-sentence pass removed from the current text (carried over a revision, which starts from the shortened text) */
  dropped?: number;
  carried?: number;
}
export interface Doc {
  title: string;
  recommendation: DocSection;
  sections: DocSection[];
  /** what the last repeated-sentence pass removed (see dedupDoc) */
  dedup?: DedupResult;
}

export interface DedupResult {
  removed: number;
  sections: { heading: string; removed: number }[];
}

export interface ComposeEnv {
  ctx: Ctx;
  p: Provider;
  round: number;
  cache: SectionCache;
  saveCache: () => void;
  /** the requester's facts: their markers [c001] survive the passes (unknown ones are removed) */
  facts?: { id: string }[];
}

const isNotFound = (h: string) => looksNotFound(h); // also when the editor translated the heading
const cleanHeading = (h: unknown) => String(h ?? '').replace(/^[#\s]+/, '').replace(/\s+/g, ' ').trim().slice(0, 100);
const idNum = (id: string) => Number(id.slice(1));
const byIdAsc = (a: string, b: string) => idNum(a) - idNum(b);

/** Cache key of a section: heading + sorted note ids with their verdicts. */
export function sectionKey(heading: string, notes: Note[], instructions: string[] = []): string {
  const ids = [...notes].sort((a, b) => byIdAsc(a.noteId, b.noteId)).map((n) => `${n.noteId}:${n.verdict ?? 'none'}${n.pinned ? '*' : ''}`);
  return `${heading.trim().toLowerCase()}|${ids.join(',')}${instructions.length ? `|i:${hashText(instructions.join('\n'))}` : ''}`;
}

/** short stable hash (djb2) for cache keys */
function hashText(t: string): string {
  let h = 5381;
  for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** One section per lens that has usable notes, in lens order (used when the editor's outline is unusable). */
export function fallbackSections(usable: Note[]): OutlineSection[] {
  const out: OutlineSection[] = [];
  for (const lens of LENS_IDS) {
    const ids = usable.filter((n) => n.lens === lens).map((n) => n.noteId);
    if (ids.length) out.push({ heading: LENS_HEADINGS[lens], noteIds: ids });
  }
  const other = usable.filter((n) => !n.lens || !LENS_IDS.includes(n.lens)).map((n) => n.noteId);
  if (other.length) out.push({ heading: 'Other findings', noteIds: other });
  return out;
}

/** Sections a report never has, whatever its format: background the reader already knows in front, "future research" at the end. */
export const FILLER_HEADING = /^(?:introduction|background|overview|executive summary|summary|conclusions?|outlook|future (?:research|work|directions|outlook)|(?:areas|directions|suggestions) for (?:future|further) research|further research|next steps for research)$/i;

/**
 * Turns the editor's raw outline into the final one: unknown or repeated note ids are dropped, headings are cleaned and
 * deduplicated, at most MAX_SECTIONS sections, "What we could not find out" always present and last, and every usable
 * note that is still unassigned goes to the section whose notes share its lens (else the section named after its lens,
 * else the first section). An unusable outline falls back to one section per lens.
 */
export function validateOutline(raw: RawOutline | null, usable: Note[], task: string, maxSections = MAX_SECTIONS): Outline {
  const byId = new Map(usable.map((n) => [n.noteId, n]));
  const used = new Set<string>();
  const seen = new Set<string>();
  let main: OutlineSection[] = [];
  let notFound: OutlineSection | null = null;
  for (const s of raw && Array.isArray(raw.sections) ? raw.sections : []) {
    const heading = isNotFound(cleanHeading(s?.heading)) ? NOT_FOUND_HEADING : cleanHeading(s?.heading);
    if (!heading || seen.has(heading.toLowerCase()) || FILLER_HEADING.test(heading)) continue; // the notes of a dropped section are placed below
    seen.add(heading.toLowerCase());
    const ids: string[] = [];
    for (const x of Array.isArray(s.noteIds) ? s.noteIds : []) {
      const id = String(x).toLowerCase().trim();
      if (byId.has(id) && !used.has(id)) {
        used.add(id);
        ids.push(id);
      }
    }
    const sec = { heading, noteIds: ids.sort(byIdAsc) };
    if (heading === NOT_FOUND_HEADING) notFound = sec;
    else main.push(sec);
  }
  if (!main.length && usable.length) {
    main = fallbackSections(usable.filter((n) => !used.has(n.noteId)));
    for (const s of main) for (const id of s.noteIds) used.add(id);
  }
  if (main.length > maxSections - 1) {
    for (const s of main.slice(maxSections - 1)) for (const id of s.noteIds) used.delete(id);
    main = main.slice(0, maxSections - 1);
  }
  const lensOf = (id: string) => byId.get(id)?.lens ?? null;
  for (const n of usable) {
    if (used.has(n.noteId)) continue;
    const share = (s: OutlineSection) => (n.lens ? s.noteIds.filter((id) => lensOf(id) === n.lens).length : 0);
    let best: OutlineSection | undefined;
    for (const s of main) if (share(s) > (best ? share(best) : 0)) best = s;
    if (!best) best = main.find((s) => n.lens && s.heading === LENS_HEADINGS[n.lens]) ?? main[0];
    if (!best) {
      best = { heading: (n.lens && LENS_HEADINGS[n.lens]) || 'Other findings', noteIds: [] };
      main.push(best);
    }
    best.noteIds.push(n.noteId);
    used.add(n.noteId);
  }
  for (const s of main) s.noteIds.sort(byIdAsc);
  const title = cleanHeading(raw?.title) || `Report: ${shortTopic(task, 80)}`;
  return { title, sections: [...main, notFound ?? { heading: NOT_FOUND_HEADING, noteIds: [] }] };
}

/** Judge items that are engine gate reasons, not research questions. */
export function isGateReason(m: string): boolean {
  return /^(Round \d+:|Only \d+ |Lens not covered|The report (draws|cites)|Support the report with more|Requester input:)/.test(m.trim());
}

/**
 * The judge sometimes opens an item with a remark on the report ("The report never delivers the table. What public
 * evidence ranks ...?", "Canva is absent from the report. What does Canva publish ...?"). The reader of the report wants
 * the open question only, so everything before the first question sentence is dropped. An item with no question stays.
 */
export function openQuestion(item: string): string {
  const text = item.replace(/\s+/g, ' ').trim();
  const sentences = text.split(/(?<=[.?!])\s+(?=[A-Z])/);
  const i = sentences.findIndex((s) => /^(What|Which|How|Who|Where|When|Why|Is|Are|Does|Do|Did|Has|Have|Can)\b/.test(s));
  return i > 0 && /\b(the|this) report\b|\blens is\b/i.test(sentences.slice(0, i).join(' ')) ? sentences.slice(i).join(' ') : text;
}

/** Deterministic text for "What we could not find out" when no note is assigned to it. */
export function notFoundText(missing: string[], uncovered: string[], assumptions: string[] = [], gaveUp: string[] = []): string {
  const qs = missing.filter((m) => m.trim() && !isGateReason(m)).map(openQuestion).slice(0, 6);
  const parts: string[] = [];
  if (gaveUp.length) parts.push('The team searched for these in two rounds and found no usable source, so it stopped asking:\n\n' + gaveUp.slice(0, 8).map((q) => `- ${q.replace(/\s+/g, ' ').trim()}`).join('\n'));
  if (uncovered.length) parts.push(`No usable source has been found yet for: ${uncovered.map((l) => LENS_HEADINGS[l] ?? l).join('; ')}.`);
  if (qs.length) parts.push('The research has not answered these questions yet:\n\n' + qs.map((q) => `- ${q.replace(/\s+/g, ' ').trim()}`).join('\n'));
  if (assumptions.length) parts.push('We worked with these assumptions because you have not answered the questions yet:\n\n' + assumptions.map((a) => `- ${a.replace(/\s+/g, ' ').trim()}`).join('\n'));
  if (!parts.length) parts.push('The research reported no open gaps this round. Facts that no public source states, such as prices that are not yet announced, stay unknown.');
  return parts.join('\n\n');
}

function cleanText(raw: string): string {
  const text = normalizeCitations(stripFences(String(raw ?? '')))
    .split('\n')
    .filter((l, i, a) => !(/^\s{0,3}#{1,6}\s+\S/.test(l) && a.slice(0, i).every((x) => !x.trim() || /^\s{0,3}#{1,6}\s/.test(x)))) // heading lines the model put in front
    .join('\n')
    .trim();
  return fixCitationSpacing(numbersToDigits(text)); // deterministic: spelled numbers become digits in every written section, the recommendation and revisions
}

const citedIds = (t: string) => new Set([...t.matchAll(/\[(n\d{3,})\]/gi)].map((m) => m[1].toLowerCase()));

/** Calls `fn` up to twice; returns the first reply that passes `ok`, or null. Aborts are never swallowed. */
async function attempt(label: string, fn: () => Promise<string>, ok: (t: string) => boolean, post: (t: string) => string = (t) => t): Promise<string | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const t = post(cleanText(await fn()));
      if (ok(t)) return t;
    } catch (e) {
      if (e instanceof RunAbort) throw e;
      console.error(`woa: ${label} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return null;
}

/**
 * The engine's clean-up of one written section (also applied to cached text and to revisions): sentences about missing
 * information leave every section except "What we could not find out", attribution labels and repeats are repaired,
 * citation spacing is fixed. When the pass would leave nothing usable, the text stays as it was.
 */
export function polishSection(text: string, heading: string, minLen = 20): string {
  const out = outsideTables(text, (prose) => polishText(prose, { stripNotFound: !isNotFound(heading) })).trim(); // a table's cells are left as written
  return out.length >= minLen && /\[n\d{3,}\]/i.test(out) === /\[n\d{3,}\]/i.test(text) ? out : text;
}

async function getOutline(env: ComposeEnv, usable: Note[], input: OutlineInput): Promise<Outline> {
  const { ctx, p } = env;
  let raw: RawOutline | null = null;
  if (usable.length) {
    ctx.status('editor', 'Outlining the report');
    for (let i = 0; i < 2 && !raw; i++) {
      ctx.checkpoint();
      try {
        const r = await p.outline(ctx, usable, input);
        if (r && Array.isArray(r.sections) && r.sections.length) raw = r;
      } catch (e) {
        if (e instanceof RunAbort) throw e;
        console.error('woa: outline failed:', e instanceof Error ? e.message : e);
      }
    }
  }
  const outline = validateOutline(raw, usable, ctx.task, ctx.format === 'summary' ? SUMMARY_MAX_SECTIONS : MAX_SECTIONS);
  if (wantsTable(ctx.format, ctx.task) && usable.length) {
    // the table is the engine's own section, in front: written from the strongest notes (pinned and kept first)
    const rank = (n: Note) => (n.pinned ? 0 : 2) + (n.verdict === 'keep' ? 0 : 1);
    const ids = [...usable].sort((a, b) => rank(a) - rank(b) || idNum(a.noteId) - idNum(b.noteId)).slice(0, TABLE_MAX_NOTES).map((n) => n.noteId).sort(byIdAsc);
    outline.sections = [{ heading: COMPARISON_HEADING, noteIds: ids, table: true }, ...outline.sections.filter((s) => s.heading.toLowerCase() !== COMPARISON_HEADING.toLowerCase())];
  }
  return outline;
}

async function buildSection(env: ComposeEnv, o: OutlineSection, byId: Map<string, Note>, input: OutlineInput): Promise<DocSection> {
  const sec = await writeSection(env, o, byId, input);
  if (sec.source !== 'cache') env.ctx.sectionDone?.({ heading: o.heading, ok: sec.source !== 'placeholder' });
  return sec;
}

/**
 * The moderator's rewrite of ONE section: the section's notes plus the picked ones, written through the same machinery as every
 * section (same prompt, cache, polish). The cache key covers the added notes and the moderator's reasons, so a rewrite never
 * overwrites the plain section of the same heading. Every picked note must be cited, else the section stays as it was: null.
 */
export async function rewriteSection(env: ComposeEnv, o: OutlineSection, byId: Map<string, Note>, input: OutlineInput, hints: SectionHint[]): Promise<DocSection | null> {
  const sec = await writeSection(env, o, byId, input, { hints, mustCite: hints.map((h) => h.noteId) });
  env.ctx.sectionDone?.({ heading: o.heading, ok: sec.source !== 'placeholder' });
  return sec.source === 'placeholder' ? null : sec;
}

async function writeSection(env: ComposeEnv, o: OutlineSection, byId: Map<string, Note>, input: OutlineInput, extra?: { hints: SectionHint[]; mustCite: string[] }): Promise<DocSection> {
  const { ctx, p } = env;
  const notes = o.noteIds.map((id) => byId.get(id)).filter((n): n is Note => !!n);
  const nf = isNotFound(o.heading);
  const base = { heading: o.heading, noteIds: o.noteIds };
  if (!notes.length) {
    ctx.sectionEvent({ ...base, cached: false });
    return { ...base, text: nf ? notFoundText(input.missing, input.uncovered, input.assumptions ?? [], input.gaveUp ?? []) : EMPTY_SECTION, source: 'static', key: null };
  }
  const hintKey = (extra?.hints ?? []).map((h) => `moderator ${h.noteId} ${h.kind}: ${h.reason}`);
  const fmt = ctx.format && ctx.format !== 'report' ? [`format ${ctx.format}`] : []; // a section written for another format is not reused
  const key = nf ? null : sectionKey(o.heading, notes, [...(ctx.human?.()?.instructionsFor(o.heading) ?? []), ...hintKey, ...fmt]);
  const hit = key ? env.cache.sections[key] : undefined;
  if (hit && hit.text) {
    ctx.sectionEvent({ ...base, cached: true, ...(extra ? { moderator: true } : {}) });
    return { ...base, text: polishSection(hit.text, o.heading), source: 'cache', key };
  }
  ctx.sectionEvent({ ...base, cached: false, ...(extra ? { moderator: true } : {}) });
  ctx.status('editor', `Writing: ${o.heading}`);
  ctx.checkpoint();
  const ids = new Set(notes.map((n) => n.noteId));
  const text = await attempt(
    `section "${o.heading}"`,
    () => p.section(ctx, { heading: o.heading, notes, ...(o.table ? { table: true } : {}), ...(extra ? { hints: extra.hints } : {}), ...(nf ? { missing: input.missing.filter((m) => !isGateReason(m)), uncovered: input.uncovered, assumptions: input.assumptions ?? [], gaveUp: input.gaveUp ?? [] } : {}) }),
    (t) => t.length >= 20 && [...citedIds(t)].some((id) => ids.has(id)) && (extra?.mustCite ?? []).every((id) => citedIds(t).has(id)) && (!o.table || hasTable(t)),
    (t) => polishSection(t, o.heading),
  );
  if (!text) return { ...base, text: SECTION_PLACEHOLDER, source: 'placeholder', key: null };
  if (key) {
    env.cache.sections[key] = { heading: o.heading, noteIds: o.noteIds, round: env.round, text };
    env.saveCache();
  }
  return { ...base, text, source: 'llm', key };
}

async function buildRecommendation(env: ComposeEnv, sections: DocSection[], usable: Note[]): Promise<DocSection> {
  const rec = await writeRecommendation(env, sections, usable);
  env.ctx.sectionDone?.({ heading: RECOMMENDATION_HEADING, ok: rec.source !== 'placeholder' });
  return rec;
}

async function writeRecommendation(env: ComposeEnv, sections: DocSection[], usable: Note[]): Promise<DocSection> {
  const { ctx, p } = env;
  const base = { heading: RECOMMENDATION_HEADING, noteIds: [] as string[], key: null };
  const written = sections.filter((s) => (s.source === 'llm' || s.source === 'cache') && !isNotFound(s.heading));
  ctx.sectionEvent({ heading: RECOMMENDATION_HEADING, noteIds: [], cached: false });
  if (!written.length) {
    return { ...base, text: usable.length ? NO_RECOMMENDATION : 'No usable notes have been collected yet, so there is no recommendation.', source: 'static' };
  }
  const known = new Set(usable.map((n) => n.noteId));
  const cited = new Set([...written.flatMap((s) => [...citedIds(s.text)])].filter((id) => known.has(id)));
  ctx.status('editor', 'Writing the recommendation');
  ctx.checkpoint();
  const forNotes = usable.filter((n) => cited.has(n.noteId));
  const secs = written.map((s) => ({ heading: s.heading, text: s.text }));
  const ok = (t: string) => t.length >= 30 && citedIds(t).size > 0;
  const post = (t: string) => polishSection(t, RECOMMENDATION_HEADING, 30);
  const allowed = new Set([...cited, ...(env.facts ?? []).map((f) => f.id)]); // note ids the sections cite, plus the requester's fact markers
  let text = await attempt('recommendation', async () => sanitizeCitations(await p.recommend(ctx, secs, forNotes), allowed), ok, post);
  // every item has at most REC_MAX_SENTENCES sentences: one shortening retry, then it stays as it is (never truncated, never looped)
  const over = text ? overlongItems(text) : [];
  if (text && over.length) {
    ctx.status('editor', 'Shortening the recommendation');
    ctx.checkpoint();
    const first = text;
    try {
      const shorter = post(cleanText(sanitizeCitations(await p.recommend(ctx, secs, forNotes, { shorten: { previous: first, items: over, maxSentences: REC_MAX_SENTENCES } }), allowed)));
      if (ok(shorter) && excessSentences(shorter) < excessSentences(first)) text = shorter;
    } catch (e) {
      if (e instanceof RunAbort) throw e;
      console.error('woa: recommendation shortening failed:', e instanceof Error ? e.message : e);
    }
  }
  return text ? { ...base, text, source: 'llm' } : { ...base, text: NO_RECOMMENDATION, source: 'placeholder' };
}

/** Outline, sections (cache first), recommendation. Never throws except for run aborts. */
export async function buildDraft(env: ComposeEnv, usable: Note[], input: OutlineInput): Promise<Doc> {
  const outline = await getOutline(env, usable, input);
  const byId = new Map(usable.map((n) => [n.noteId, n]));
  // sections are independent once the outline exists: a small pool writes them concurrently (LRA_PARALLEL; 1 = one by one),
  // the result is in outline order whatever finishes first; the recommendation below still comes last
  const sections = await mapPool(
    outline.sections,
    parallelism(),
    async (o) => {
      env.ctx.checkpoint();
      return buildSection(env, o, byId, input);
    },
    (e) => env.ctx.cancelLanes?.(e),
  );
  const recommendation = await buildRecommendation(env, sections, usable);
  const doc: Doc = { title: outline.title, recommendation, sections };
  dedupDoc(doc);
  return doc;
}

/**
 * Removes sentences of later sections that repeat a sentence of an earlier section (see dedup.ts for the rule). Never touches the
 * Recommendation or "What we could not find out". Deterministic and repeatable: it always starts from the text as written
 * (`full`), so running it again after a revision or a moderator rewrite is safe, and the section cache (which holds the text as
 * written) never gets the removed sentences back or loses them for good: when the earlier sentence goes away in a later round, the
 * later one is simply kept again. Sets and returns `doc.dedup`.
 */
export function dedupDoc(doc: Doc): DedupResult {
  // a table is compared cell by cell by the reader, not sentence by sentence: its section is left out of the pass
  const body = doc.sections.filter((s) => (s.source === 'llm' || s.source === 'cache') && !isNotFound(s.heading) && !hasTable(s.full ?? s.text));
  const outs: DedupOutput[] = dedupSections(body.map((s) => ({ heading: s.heading, text: s.full ?? s.text })));
  const result: DedupResult = { removed: 0, sections: [] };
  body.forEach((s, i) => {
    const base = s.full ?? s.text;
    const o = outs[i];
    if (o.removed > 0) {
      const text = polishSection(o.text, s.heading);
      s.full = base;
      s.text = text;
    } else if (s.full !== undefined) {
      s.text = s.full;
      delete s.full;
    }
    s.dropped = (s.carried ?? 0) + o.removed;
    if (s.dropped > 0) {
      result.removed += s.dropped;
      result.sections.push({ heading: s.heading, removed: s.dropped });
    }
  });
  doc.dedup = result;
  return result;
}

/** Markdown of the draft: title, Recommendation first, then the sections; citations to unknown note ids are removed. */
export function assemble(doc: Doc, valid: Set<string>): string {
  const parts = [`# ${doc.title}`, ...[doc.recommendation, ...doc.sections].map((s) => `## ${s.heading}\n\n${s.text}`)];
  return fixCitationSpacing(sanitizeCitations(parts.join('\n\n') + '\n', valid));
}

// ---- reader-driven revision ----

const flat = (s: string) => normForQuote(s.replace(/\[[nc]\d{3,}\]/gi, ' ')).replace(/\s+/g, ' ').trim();

/** The pieces of an "unclear" item to look for in the sections: its quoted parts, else the whole item; split at "...". */
export function needlesOf(unclear: string): string[] {
  const quoted = [...unclear.matchAll(/[“"„«]([^”"“»]{8,})[”"»]/g)].map((m) => m[1]);
  const src = quoted.length ? quoted : [unclear];
  return src.flatMap((q) => flat(q).split(/\s*\.\.\.\s*/)).map((x) => x.replace(/^[\s.]+|[\s.]+$/g, '')).filter((x) => x.length >= 12);
}

/** Section indices (0 = Recommendation, then the sections in order) that contain an unclear passage, with the matching items. */
export function sectionsForUnclear(doc: Doc, unclear: string[]): Map<number, string[]> {
  const texts = [doc.recommendation, ...doc.sections].map((s) => flat(s.text));
  const out = new Map<number, string[]>();
  for (const u of unclear) {
    const needles = needlesOf(u);
    texts.forEach((t, i) => {
      if (needles.some((n) => t.includes(n))) out.set(i, [...(out.get(i) ?? []), u]);
    });
  }
  return new Map([...out.entries()].sort((a, b) => a[0] - b[0]));
}

/**
 * Asks the editor to rewrite ONLY the sections that contain an unclear passage (at most MAX_SECTION_REVISIONS).
 * A reply that loses citations or most of the text is ignored. Returns the headings that were revised.
 */
export async function reviseSections(env: ComposeEnv, doc: Doc, unclear: string[], all: Note[]): Promise<string[]> {
  const { ctx, p } = env;
  const hits = [...sectionsForUnclear(doc, unclear).entries()].slice(0, MAX_SECTION_REVISIONS);
  const known = new Set(all.map((n) => n.noteId));
  const revised: string[] = [];
  for (const [idx, items] of hits) {
    const sec = idx === 0 ? doc.recommendation : doc.sections[idx - 1];
    if (sec.source === 'placeholder' || sec.source === 'static' || hasTable(sec.text)) continue; // a revision in prose would lose the table
    ctx.checkpoint();
    ctx.status('editor', `Revising: ${sec.heading}`);
    const own = idx === 0 ? [...citedIds(sec.text)] : sec.noteIds;
    const notes = all.filter((n) => own.includes(n.noteId));
    const before = [...citedIds(sec.text)].filter((id) => known.has(id)).length;
    const text = await attempt(
      `revision of "${sec.heading}"`,
      () => p.reviseSection(ctx, { heading: sec.heading, text: sec.text, notes, unclear: items }),
      (t) => t.length >= sec.text.length * 0.5 && [...citedIds(t)].filter((id) => known.has(id)).length >= before,
      (t) => polishSection(t, sec.heading),
    );
    if (!text) continue;
    sec.text = text;
    sec.carried = sec.dropped ?? sec.carried ?? 0; // the revision starts from the shortened text; the repeated-sentence pass runs again on it
    delete sec.full;
    revised.push(sec.heading);
    if (sec.key && env.cache.sections[sec.key]) {
      env.cache.sections[sec.key].text = text;
      env.saveCache();
    }
  }
  return revised;
}
