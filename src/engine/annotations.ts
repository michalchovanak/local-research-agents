// The reader's own highlights and notes on a finished report ("annotations"; not the engine's source notes n001...).
//   runs/<id>/annotations.json   the source of truth, written atomically (temp file + rename)
//   runs/<id>/notes.md           a readable Markdown file, regenerated on every change
// The two downloads (my notes, the report with my notes) are built here from the saved file and the current report.
// The anchoring rules are in web/annot.js (shared with the browser).

import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLOURS, LIMITS, resolveAll } from '../../web/annot.js';
import { highlightRanges, parseReport, quoteParts } from '../../web/annot-md.js';

export const ANNOTATION_VERSION = 1;
export const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;

export interface Anchor {
  quote?: string;
  prefix?: string;
  suffix?: string;
  heading: string;
  occurrence: number;
}
export interface Annotation {
  id: string;
  /** a highlight with an optional note, or a note on a section heading */
  kind: 'highlight' | 'section';
  anchor: Anchor;
  colour: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}
export interface AnnotationDoc {
  version: number;
  /** counts every successful write; a PUT that names an older rev is refused (two tabs) */
  rev: number;
  updatedAt: string | null;
  reportNote: string;
  annotations: Annotation[];
}

export class AnnotationError extends Error {
  status: number;
  current?: AnnotationDoc;
  constructor(status: number, message: string, current?: AnnotationDoc) {
    super(message);
    this.status = status;
    this.current = current;
  }
}

export const emptyDoc = (): AnnotationDoc => ({ version: ANNOTATION_VERSION, rev: 0, updatedAt: null, reportNote: '', annotations: [] });

// ---- validation ----

const clean = (s: string): string => s.replace(/\u0000/g, '');

function str(v: unknown, what: string, max: number, opt = false): string {
  if (v === undefined || v === null) {
    if (opt) return '';
    throw new AnnotationError(400, `${what} must be a string`);
  }
  if (typeof v !== 'string') throw new AnnotationError(400, `${what} must be a string`);
  if (v.length > max) throw new AnnotationError(400, `${what} must be at most ${max} characters`);
  return clean(v);
}

/**
 * Checks a PUT body and returns the document to save. Every field is typed and bounded; unknown fields are dropped;
 * ids, kinds and colours come from fixed sets; the times are the server's (a known id keeps its createdAt, and its
 * updatedAt moves only when something about it changed).
 */
export function validateInput(body: unknown, existing: AnnotationDoc, now = new Date().toISOString()): AnnotationDoc {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AnnotationError(400, 'request body must be a JSON object');
  const b = body as Record<string, unknown>;
  if (b.rev !== undefined && b.rev !== null) {
    if (!Number.isInteger(b.rev) || (b.rev as number) < 0) throw new AnnotationError(400, 'rev must be a whole number');
    if (b.rev !== existing.rev) throw new AnnotationError(409, 'these notes were changed somewhere else (another tab?). Reload to see the latest.', existing);
  }
  const reportNote = str(b.reportNote, 'reportNote', LIMITS.reportNote, true);
  if (!Array.isArray(b.annotations)) throw new AnnotationError(400, 'annotations must be an array');
  if (b.annotations.length > LIMITS.annotations) throw new AnnotationError(400, `at most ${LIMITS.annotations} highlights and notes per report`);
  const before = new Map(existing.annotations.map((a) => [a.id, a]));
  const seen = new Set<string>();
  const list: Annotation[] = b.annotations.map((raw, i) => {
    const at = `annotations[${i}]`;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AnnotationError(400, `${at} must be an object`);
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== 'string' || !ID_RE.test(r.id)) throw new AnnotationError(400, `${at}.id must be 6 to 40 letters, digits, "-" or "_"`);
    if (seen.has(r.id)) throw new AnnotationError(400, `${at}.id is used twice`);
    seen.add(r.id);
    if (r.kind !== 'highlight' && r.kind !== 'section') throw new AnnotationError(400, `${at}.kind must be "highlight" or "section"`);
    const colour = r.colour === undefined || r.colour === null ? COLOURS[0] : r.colour;
    if (typeof colour !== 'string' || !COLOURS.includes(colour)) throw new AnnotationError(400, `${at}.colour must be one of: ${COLOURS.join(', ')}`);
    const note = str(r.note, `${at}.note`, LIMITS.note, true);
    const a = r.anchor;
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new AnnotationError(400, `${at}.anchor must be an object`);
    const an = a as Record<string, unknown>;
    const occurrence = an.occurrence === undefined || an.occurrence === null ? 0 : an.occurrence;
    if (!Number.isInteger(occurrence) || (occurrence as number) < 0 || (occurrence as number) > LIMITS.occurrence) throw new AnnotationError(400, `${at}.anchor.occurrence must be a whole number from 0 to ${LIMITS.occurrence}`);
    const heading = str(an.heading, `${at}.anchor.heading`, LIMITS.heading, r.kind === 'highlight');
    let anchor: Anchor;
    if (r.kind === 'section') {
      if (!heading.trim()) throw new AnnotationError(400, `${at}.anchor.heading must not be empty`);
      anchor = { heading, occurrence: occurrence as number };
    } else {
      const quote = str(an.quote, `${at}.anchor.quote`, LIMITS.quote);
      if (!quote.trim()) throw new AnnotationError(400, `${at}.anchor.quote must not be empty`);
      anchor = {
        quote,
        prefix: str(an.prefix, `${at}.anchor.prefix`, LIMITS.context, true),
        suffix: str(an.suffix, `${at}.anchor.suffix`, LIMITS.context, true),
        heading,
        occurrence: occurrence as number,
      };
    }
    const old = before.get(r.id);
    const same = old && old.kind === r.kind && old.colour === colour && old.note === note && JSON.stringify(old.anchor) === JSON.stringify(anchor);
    return {
      id: r.id,
      kind: r.kind,
      anchor,
      colour,
      note,
      createdAt: old ? old.createdAt : now,
      updatedAt: same ? old.updatedAt : now,
    };
  });
  const changed = reportNote !== existing.reportNote || JSON.stringify(list) !== JSON.stringify(existing.annotations);
  return { version: ANNOTATION_VERSION, rev: existing.rev + (changed ? 1 : 0), updatedAt: changed ? now : existing.updatedAt, reportNote, annotations: list };
}

// ---- files ----

export const annotationsFile = (dir: string): string => join(dir, 'annotations.json');
export const notesFile = (dir: string): string => join(dir, 'notes.md');

function writeAtomic(path: string, text: string): void {
  const tmp = path + '.tmp';
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** Reads annotations.json. A missing file is an empty document; a damaged one is reported (`damaged`) and read as empty. */
export function readDoc(dir: string): { doc: AnnotationDoc; damaged: boolean } {
  const p = annotationsFile(dir);
  if (!existsSync(p)) return { doc: emptyDoc(), damaged: false };
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as Partial<AnnotationDoc>;
    if (!j || typeof j !== 'object' || !Array.isArray(j.annotations)) throw new Error('not a notes file');
    const base = emptyDoc();
    // re-validate what was read: a hand-edited file must not smuggle odd values into the browser
    const doc = validateInput({ reportNote: typeof j.reportNote === 'string' ? j.reportNote.slice(0, LIMITS.reportNote) : '', annotations: j.annotations.slice(0, LIMITS.annotations).filter(isUsable) }, base, typeof j.updatedAt === 'string' ? j.updatedAt : new Date(0).toISOString());
    for (const a of doc.annotations) {
      const orig = (j.annotations as Annotation[]).find((x) => x && x.id === a.id);
      if (orig && typeof orig.createdAt === 'string') a.createdAt = orig.createdAt;
      if (orig && typeof orig.updatedAt === 'string') a.updatedAt = orig.updatedAt;
    }
    doc.rev = Number.isInteger(j.rev) && (j.rev as number) >= 0 ? (j.rev as number) : 0;
    doc.updatedAt = typeof j.updatedAt === 'string' ? j.updatedAt : null;
    return { doc, damaged: false };
  } catch {
    return { doc: emptyDoc(), damaged: true };
  }
}

function isUsable(a: unknown): boolean {
  try {
    validateInput({ annotations: [a] }, emptyDoc());
    return true;
  } catch {
    return false;
  }
}

export interface RunInfo {
  id: string;
  title: string | null;
  task: string;
  startedAt: string;
}

/**
 * Saves a document (after validation) and regenerates notes.md. Returns the saved document.
 * `report` is the current report text, used for notes.md only.
 */
export function saveDoc(dir: string, body: unknown, info: RunInfo, report: string): AnnotationDoc {
  mkdirSync(dir, { recursive: true });
  const { doc: existing, damaged } = readDoc(dir);
  const doc = validateInput(body, existing);
  if (doc.rev === existing.rev && !damaged) {
    // nothing changed: the files stay as they are (notes.md is refreshed: the report may have changed)
    if (existsSync(annotationsFile(dir))) {
      try { writeAtomic(notesFile(dir), buildNotesMd(info, report, doc)); } catch (e) { console.error('notes.md could not be written:', e instanceof Error ? e.message : e); }
    }
    return doc;
  }
  if (damaged) {
    try { renameSync(annotationsFile(dir), join(dir, 'annotations.damaged.json')); } catch { /* the new file replaces it anyway */ }
  }
  writeAtomic(annotationsFile(dir), JSON.stringify(doc, null, 2) + '\n');
  try { writeAtomic(notesFile(dir), buildNotesMd(info, report, doc)); } catch (e) { console.error('notes.md could not be written:', e instanceof Error ? e.message : e); }
  return doc;
}

/** How many highlights and notes a run has (the whole-report note counts as one). Cached by file time and size. */
const countCache = new Map<string, { key: string; n: number }>();
export function annotationCount(dir: string): number {
  const p = annotationsFile(dir);
  let st;
  try { st = statSync(p); } catch { return 0; }
  const key = st.mtimeMs + ':' + st.size;
  const hit = countCache.get(p);
  if (hit && hit.key === key) return hit.n;
  const { doc } = readDoc(dir);
  const n = doc.annotations.length + (doc.reportNote.trim() ? 1 : 0);
  countCache.set(p, { key, n });
  return n;
}

// ---- Markdown ----

/** Text of a note or a quote as plain text inside Markdown: nothing in it may turn into formatting. */
export function escapeMd(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/([`*_\[\]<>&|~])/g, '\\$1')
    .replace(/==/g, '=\\=')
    .replace(/^(\s*)([#>+-])/gm, '$1\\$2')
    .replace(/^(\s*\d+)([.)])/gm, '$1\\$2');
}

/** Quote text: like escapeMd, except that citation ids written as [n001] stay as they are. */
function escapeQuote(s: string): string {
  return s
    .split(/(\[[nc]\d{3,}(?:, [nc]\d{3,})*\])/)
    .map((part, i) => (i % 2 ? part : escapeMd(part)))
    .join('');
}

/** A note's lines as Markdown paragraphs; single line breaks stay line breaks. */
function noteBlock(note: string): string {
  return escapeMd(note.replace(/\r\n?/g, '\n').trim())
    .split(/\n{2,}/)
    .map((p) => p.split('\n').map((l) => l.replace(/\s+$/, '')).join('  \n'))
    .join('\n\n');
}

const day = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * runs/<id>/notes.md: title, task, date, the note on the whole report, then every highlight and heading note under its
 * section in document order (quote as a blockquote, the note under it, the date), and what could not be found last.
 */
export function buildNotesMd(info: RunInfo, report: string, doc: AnnotationDoc): string {
  const parsed = parseReport(report);
  const items = resolveAll(parsed.model, doc.annotations) as Array<{ a: Annotation; hit: { start: number; end: number } | null; section: number; found: boolean }>;
  const title = oneLine(info.title || parsed.title || info.task || info.id);
  const lines: string[] = [];
  lines.push(`# My notes: ${escapeMd(title)}`, '');
  if (info.task && oneLine(info.task) !== title) lines.push(`Task: ${escapeMd(oneLine(info.task))}  `);
  const saved = day(doc.updatedAt || '');
  lines.push(`Report from ${day(info.startedAt) || 'an unknown date'}${saved ? `, notes saved ${saved}` : ''}  `);
  const nh = doc.annotations.filter((a) => a.kind === 'highlight').length;
  const ns = doc.annotations.filter((a) => a.kind === 'section' && a.note.trim()).length;
  lines.push(`${nh} ${nh === 1 ? 'highlight' : 'highlights'}, ${ns} ${ns === 1 ? 'note' : 'notes'} on sections`, '');
  if (doc.reportNote.trim()) lines.push('## My notes on the whole report', '', noteBlock(doc.reportNote), '');

  const entry = (it: (typeof items)[number]): string[] => {
    const a = it.a;
    const out: string[] = [];
    if (a.kind === 'section') {
      out.push(a.note.trim() ? `**Note on this section:** ${noteBlock(a.note)}` : '*Marked this section.*');
    } else {
      const parts = it.hit ? quoteParts(parsed, it.hit.start, it.hit.end) : [oneLine(a.anchor.quote || '')];
      const q = (parts.length ? parts : [oneLine(a.anchor.quote || '')]).map((p) => escapeQuote(p));
      out.push(q.map((p) => `> ${p}`).join('\n>\n'));
      if (a.note.trim()) out.push('', noteBlock(a.note));
    }
    const d = day(a.createdAt);
    const edited = day(a.updatedAt);
    out.push('', `*${a.kind === 'section' ? 'Written' : 'Highlighted'} ${d}${edited && edited !== d ? `, edited ${edited}` : ''}${a.kind === 'highlight' ? ` · ${a.colour}` : ''}*`, '');
    return out;
  };

  let lastSection: number | null = null;
  for (const it of items.filter((x) => x.found)) {
    if (it.section !== lastSection) {
      lastSection = it.section;
      const s = parsed.model.sections[it.section];
      lines.push(`## ${s ? escapeMd(s.heading) : 'Before the first section'}`, '');
    }
    lines.push(...entry(it));
  }
  const lost = items.filter((x) => !x.found);
  if (lost.length) {
    lines.push('## Not found in this version of the report', '', 'These were saved on an earlier version of the report. The text they belong to is no longer there, so they could not be placed.', '');
    for (const it of lost) {
      const a = it.a;
      if (a.kind === 'section') {
        lines.push(`**Section “${escapeMd(a.anchor.heading)}”**`, '', a.note.trim() ? noteBlock(a.note) : '*No note.*', '');
      } else {
        lines.push(`> ${escapeQuote(oneLine(a.anchor.quote || ''))}`, '');
        if (a.anchor.heading) lines.push(`Was in the section “${escapeMd(a.anchor.heading)}”.  `);
        if (a.note.trim()) lines.push('', noteBlock(a.note));
        lines.push('');
      }
      lines.push(`*Highlighted ${day(a.createdAt)}*`, '');
    }
  }
  if (!doc.annotations.length && !doc.reportNote.trim()) lines.push('Nothing here yet. Highlights and notes you add to the report show up in this file.', '');
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '') + '\n';
}

export const REPORT_EXPORT_NOTE = '<!-- My highlights are marked ==like this== (the common "highlight" extension of Markdown; an editor that does not know it shows the = signs). Each note of mine follows its paragraph as a quote that starts with "Note:". -->';

/**
 * The report's Markdown with my highlights marked ==like this== and each note inserted after its paragraph as a quote
 * that starts with "Note:". Citations and the Sources section are left untouched. Notes whose text is gone from the
 * report are added at the very end, in a section of their own.
 */
export function buildReportWithNotes(report: string, doc: AnnotationDoc): string {
  const parsed = parseReport(report);
  const src = parsed.src;
  const items = resolveAll(parsed.model, doc.annotations) as Array<{ a: Annotation; hit: { start: number; end: number } | null; section: number; found: boolean }>;
  interface Ins { pos: number; prio: number; seq: number; text: string }
  const ins: Ins[] = [];
  let seq = 0;
  const noteQuote = (note: string): string => {
    const text = noteBlock(note);
    return text.split('\n').map((l, i) => (i === 0 ? `> Note: ${l}` : l.trim() ? `> ${l}` : '>')).join('\n');
  };
  const addNote = (pos: number, note: string) => {
    // a line of text right after the note would join the quote: keep a blank line between
    const glue = src[pos] === '\n' && src[pos + 1] !== undefined && src[pos + 1] !== '\n' ? '\n' : '';
    ins.push({ pos, prio: 1, seq: seq++, text: `\n\n${noteQuote(note)}${glue}` });
  };

  // the highlights: overlapping or touching ranges become one ==...==
  const ranges: { from: number; to: number }[] = [];
  for (const it of items) {
    if (!it.found || it.a.kind !== 'highlight' || !it.hit) continue;
    for (const r of highlightRanges(parsed, it.hit.start, it.hit.end)) ranges.push({ from: r.from, to: r.to });
  }
  ranges.sort((x, y) => x.from - y.from || x.to - y.to);
  const merged: { from: number; to: number }[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.from <= last.to) last.to = Math.max(last.to, r.to);
    else merged.push({ ...r });
  }
  for (const r of merged) {
    ins.push({ pos: r.from, prio: 2, seq: seq++, text: '==' });
    ins.push({ pos: r.to, prio: 0, seq: seq++, text: '==' });
  }

  if (doc.reportNote.trim()) addNote(parsed.title ? parsed.titleEnd : 0, doc.reportNote);
  for (const it of items) {
    if (!it.found || !it.a.note.trim()) continue;
    if (it.a.kind === 'section') addNote(parsed.sections[it.section].headEnd, it.a.note);
    else if (it.hit) {
      // after the last paragraph or list the highlight touches
      let last = -1;
      parsed.model.blocks.forEach((b, i) => { if (b.start < it.hit!.end && b.end > it.hit!.start) last = i; });
      if (last >= 0) addNote(parsed.nodes[last].after.end, it.a.note);
    }
  }

  ins.sort((x, y) => x.pos - y.pos || x.prio - y.prio || x.seq - y.seq);
  let out = '';
  let at = 0;
  for (const i of ins) {
    out += src.slice(at, i.pos) + i.text;
    at = i.pos;
  }
  out += src.slice(at);
  const lost = items.filter((x) => !x.found);
  if (lost.length) {
    const blocks: string[] = ['## My notes that could not be placed', '', 'These were written on an earlier version of this report; the text they belong to is no longer in it.', ''];
    for (const it of lost) {
      const a = it.a;
      blocks.push(a.kind === 'section' ? `**Section “${escapeMd(a.anchor.heading)}”**` : `> ${escapeQuote(oneLine(a.anchor.quote || ''))}`, '');
      if (a.note.trim()) blocks.push(noteQuote(a.note), '');
    }
    out = out.replace(/\s+$/, '') + '\n\n' + blocks.join('\n').replace(/\s+$/, '') + '\n';
  }
  return REPORT_EXPORT_NOTE + '\n\n' + out;
}
