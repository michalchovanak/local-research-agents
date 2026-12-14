// Your own documents as a source: a folder of notes and PDFs that the scouts can quote from, with the same
// note-and-source trail as a web page. Small on purpose: the folder is read when the run starts, cut into passages and
// searched by plain word overlap. Nothing is indexed on disk and nothing is copied out of the folder except the passages
// a scout reads, which end up in notes like any page text.

import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';
import { extractTitle, htmlToText } from './tools.ts';
import type { FetchedPage, SearchResult } from './tools.ts';

export const DOC_EXTENSIONS = ['.md', '.markdown', '.txt', '.html', '.htm', '.pdf'];
export const MAX_DOC_FILES = 200;
export const MAX_DOC_BYTES = 30 * 1024 * 1024;
export const MAX_DOC_CHARS = 400_000; // per document, after extraction
export const MAX_DOCS_DEPTH = 4;
export const PASSAGE_CHARS = 6000;
export const DOC_SOURCE = 'Your documents';
const DOC_PREFIX = 'doc://local/';

export interface DocPassage {
  /** doc://local/<path in the folder>#part-<n> */
  url: string;
  rel: string;
  title: string;
  part: number;
  parts: number;
  text: string;
}

export interface DocSet {
  dir: string;
  files: number;
  passages: DocPassage[];
  skipped: { rel: string; why: string }[];
}

export class DocsError extends Error {}

export const isDocUrl = (u: string): boolean => typeof u === 'string' && u.startsWith(DOC_PREFIX);

/** "report.pdf, part 2" for a doc:// url; '' for anything else. */
export function docLabel(u: string): string {
  if (!isDocUrl(u)) return '';
  const [path, frag = ''] = u.slice(DOC_PREFIX.length).split('#');
  let rel = path;
  try {
    rel = decodeURIComponent(path);
  } catch {
    /* keep it encoded */
  }
  const m = /^part-(\d+)$/.exec(frag);
  return m && m[1] !== '0' ? `${rel}, part ${m[1]}` : rel;
}

const docUrl = (rel: string, part: number): string => DOC_PREFIX + rel.split(sep).map(encodeURIComponent).join('/') + '#part-' + part;

/** Checks the folder a run is pointed at. Returns its real path, or throws a DocsError with a sentence for the person. */
export function checkDocsDir(v: unknown): string {
  if (typeof v !== 'string' || !v.trim()) throw new DocsError('docsDir must be the path of a folder');
  let p = v.trim();
  if (p.startsWith('~/') && process.env.HOME) p = join(process.env.HOME, p.slice(2));
  if (!isAbsolute(p)) throw new DocsError('docsDir must be a full path, for example /Users/you/Documents/project');
  let real: string;
  try {
    real = realpathSync(p);
    if (!statSync(real).isDirectory()) throw new Error('not a directory');
  } catch {
    throw new DocsError(`the folder ${p} does not exist or cannot be read`);
  }
  if (real === '/' || real === process.env.HOME) throw new DocsError('choose a folder with the documents for this research, not your whole home folder');
  return real;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

let pdfTool: 'pdftotext' | 'pdfkit' | 'none' | null = null;
/** For tests: forget which PDF reader was found. */
export function resetPdfTool(): void {
  pdfTool = null;
}

const PDFKIT_SCRIPT =
  "ObjC.import('PDFKit'); function run(argv) { const d = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0])); return d.isNil() ? '' : ObjC.unwrap(d.string) || ''; }";

/** The text of a PDF: `pdftotext` when it is installed, else PDFKit on macOS. Throws when neither can read it. */
export async function pdfText(path: string): Promise<string> {
  if (pdfTool === null || pdfTool === 'pdftotext') {
    try {
      const out = await run(process.env.LRA_PDFTOTEXT || 'pdftotext', ['-enc', 'UTF-8', '-q', path, '-'], 60_000);
      pdfTool = 'pdftotext';
      return out;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('pdftotext could not read it');
      pdfTool = process.platform === 'darwin' ? 'pdfkit' : 'none';
    }
  }
  if (pdfTool === 'pdfkit') {
    try {
      return await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDFKIT_SCRIPT, path], 60_000);
    } catch {
      throw new Error('the PDF could not be read');
    }
  }
  throw new Error('no PDF reader found (install poppler for pdftotext)');
}

/** Cuts a text into passages of about PASSAGE_CHARS at paragraph ends. */
export function passagesOf(text: string, size = PASSAGE_CHARS): string[] {
  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const out: string[] = [];
  let cur = '';
  for (const para of clean.split(/\n\n/)) {
    let p = para;
    while (p.length > size) {
      // one very long paragraph (a PDF without blank lines): cut at a sentence end where there is one
      const cut = Math.max(p.lastIndexOf('. ', size), p.lastIndexOf('\n', size));
      const at = cut > size * 0.5 ? cut + 1 : size;
      if (cur) out.push(cur), (cur = '');
      out.push(p.slice(0, at).trim());
      p = p.slice(at).trim();
    }
    if (cur && cur.length + p.length + 2 > size) out.push(cur), (cur = '');
    cur = cur ? cur + '\n\n' + p : p;
  }
  if (cur) out.push(cur);
  return out;
}

function listFiles(root: string, skipped: DocSet['skipped']): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(dir, name);
      let real: string;
      try {
        real = realpathSync(full);
      } catch {
        continue;
      }
      // a link that leads out of the folder is not followed: the person pointed at this folder, not at what it links to
      if (real !== root && !real.startsWith(root + sep)) {
        skipped.push({ rel: relative(root, full), why: 'a link to a place outside the folder' });
        continue;
      }
      const st = statSync(real);
      if (st.isDirectory()) {
        if (depth < MAX_DOCS_DEPTH) walk(full, depth + 1);
      } else if (st.isFile() && DOC_EXTENSIONS.includes(extname(name).toLowerCase())) {
        if (st.size > MAX_DOC_BYTES) skipped.push({ rel: relative(root, full), why: 'larger than 30 MB' });
        else if (out.length >= MAX_DOC_FILES) skipped.push({ rel: relative(root, full), why: `more than ${MAX_DOC_FILES} files` });
        else out.push(full);
      }
    }
  };
  walk(root, 0);
  return out;
}

/** Reads every supported file of the folder into passages. Files that cannot be read are listed in `skipped`, never fatal. */
export async function loadDocs(dir: string): Promise<DocSet> {
  const root = checkDocsDir(dir);
  const skipped: DocSet['skipped'] = [];
  const passages: DocPassage[] = [];
  let files = 0;
  for (const full of listFiles(root, skipped)) {
    const rel = relative(root, full);
    const ext = extname(full).toLowerCase();
    let text = '';
    let title = '';
    try {
      if (ext === '.pdf') text = await pdfText(full);
      else {
        const raw = readFileSync(full, 'utf8');
        if (ext === '.html' || ext === '.htm') {
          title = extractTitle(raw);
          text = htmlToText(raw);
        } else {
          text = raw;
          title = (/^#\s+(.+)$/m.exec(raw.slice(0, 2000))?.[1] ?? '').trim();
        }
      }
    } catch (e) {
      skipped.push({ rel, why: e instanceof Error ? e.message : 'could not be read' });
      continue;
    }
    if (text.replace(/\s+/g, '').length < 40) {
      skipped.push({ rel, why: ext === '.pdf' ? 'no text in it (a scan without a text layer?)' : 'empty' });
      continue;
    }
    if (text.length > MAX_DOC_CHARS) text = text.slice(0, MAX_DOC_CHARS);
    const parts = passagesOf(text);
    files++;
    parts.forEach((p, i) => passages.push({ url: docUrl(rel, i + 1), rel, title: title || rel, part: i + 1, parts: parts.length, text: p }));
  }
  return { dir: root, files, passages, skipped };
}

const STOP = new Set('the a an and or of to in on for with by from at as is are was were be been it its this that these those which what who how why when where do does did can could should would will not no than then into over about our your their we you they i'.split(' '));
const words = (s: string): string[] => (s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).filter((w) => !STOP.has(w));

/**
 * The passages that share the most distinct words with the queries, best first. A passage must share at least two of them
 * (or the only one there is), so a folder about something else adds nothing to the run.
 */
export function searchDocs(set: DocSet, queries: string[], max = 3, skip: Set<string> = new Set()): DocPassage[] {
  const terms = [...new Set(queries.flatMap(words))];
  if (!terms.length) return [];
  // words that are in most passages tell nothing apart
  const df = new Map<string, number>();
  const bags = set.passages.map((p) => new Set(words(p.title + ' ' + p.text)));
  for (const t of terms) df.set(t, bags.filter((b) => b.has(t)).length);
  const n = Math.max(1, set.passages.length);
  const scored: { p: DocPassage; score: number; hits: number }[] = [];
  set.passages.forEach((p, i) => {
    if (skip.has(p.url)) return;
    let score = 0;
    let hits = 0;
    for (const t of terms) {
      if (!bags[i].has(t)) continue;
      hits++;
      score += Math.log(1 + n / (df.get(t) ?? 1));
    }
    if (hits >= Math.min(2, terms.length)) scored.push({ p, score, hits });
  });
  scored.sort((a, b) => b.score - a.score || a.p.url.localeCompare(b.p.url));
  // at most two passages of one file per search, so one long document does not crowd the others out
  const perFile = new Map<string, number>();
  const out: DocPassage[] = [];
  for (const s of scored) {
    const k = perFile.get(s.p.rel) ?? 0;
    if (k >= 2) continue;
    perFile.set(s.p.rel, k + 1);
    out.push(s.p);
    if (out.length >= max) break;
  }
  return out;
}

export const passageAsPage = (p: DocPassage): FetchedPage => ({ url: p.url, title: p.parts > 1 ? `${p.title} (part ${p.part} of ${p.parts})` : p.title, text: p.text });
export const passageAsResult = (p: DocPassage): SearchResult => ({ title: passageAsPage(p).title, url: p.url, snippet: p.text.replace(/\s+/g, ' ').slice(0, 200), source: DOC_SOURCE });

/** A folder this small is read whole: the requester put every file there on purpose. */
export const SMALL_DOC_SET = 8;

/**
 * The passages a scout reads for one question: the ones that match its words, and, in a small folder, the unread
 * rest in file order. Questions the model writes often share no words with a short offer or a page of meeting notes.
 */
export function pickDocs(set: DocSet, queries: string[], max = 3, skip: Set<string> = new Set()): DocPassage[] {
  const out = searchDocs(set, queries, max, skip);
  if (set.passages.length > SMALL_DOC_SET) return out;
  for (const p of set.passages) {
    if (out.length >= max) break;
    if (!skip.has(p.url) && !out.includes(p)) out.push(p);
  }
  return out;
}
