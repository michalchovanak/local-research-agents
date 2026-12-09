// Page text helpers (pure, no LLM): query-relevant passage selection for the page reader and quote verification.

export const CHUNK_CHARS = 1000;
export const TOP_CHUNKS = 4;

/** Words ignored when scoring chunks. Edit freely. */
export const STOPWORDS = new Set(
  ('a an and are as at be been but by can could did do does for from had has have how i if in into is it its may more most no not of on or our so such ' +
    'than that the their them then there these they this to was we were what when where which who why will with would you your about also any each other which ' +
    'der die das und ist ein eine von zu mit den im in auf für nicht sich auch als bei aus nach wie ' +
    'le la les des du un une et est en que qui pour dans sur pas el los las del y es por con una se').split(/\s+/),
);

export function tokens(s: string): string[] {
  return (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

/** Splits text into chunks of about `target` characters on line, then sentence boundaries (a single long sentence is cut hard). */
export function splitChunks(text: string, target = CHUNK_CHARS): string[] {
  const units: string[] = [];
  for (const line of text.split(/\n+/)) {
    const t = line.trim();
    if (!t) continue;
    if (t.length <= target) {
      units.push(t);
      continue;
    }
    const pieces: string[] = [];
    for (const sent of t.split(/(?<=[.!?])\s+/)) {
      if (sent.length <= target) pieces.push(sent);
      else for (let i = 0; i < sent.length; i += target) pieces.push(sent.slice(i, i + target));
    }
    let cur = '';
    for (const piece of pieces) {
      if (cur && cur.length + piece.length + 1 > target) {
        units.push(cur);
        cur = '';
      }
      cur = cur ? cur + ' ' + piece : piece;
    }
    if (cur) units.push(cur);
  }
  const chunks: string[] = [];
  let cur = '';
  for (const u of units) {
    if (cur && cur.length + u.length + 1 > target) {
      chunks.push(cur);
      cur = '';
    }
    cur = cur ? cur + '\n' + u : u;
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** BM25 of each chunk against weighted query terms (computed within the page itself). */
export function scoreChunks(chunks: string[], weights: Map<string, number>): number[] {
  const docs = chunks.map((c) => tokens(c));
  const N = docs.length || 1;
  const avg = docs.reduce((a, d) => a + d.length, 0) / N || 1;
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2;
  const b = 0.75;
  return docs.map((d) => {
    const tf = new Map<string, number>();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const [term, w] of weights) {
      const f = tf.get(term);
      if (!f) continue;
      const n = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += w * idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg)));
    }
    return score;
  });
}

/**
 * The text handed to the page reader: the page's first chunk (title, byline, date context) plus the TOP_CHUNKS chunks that
 * score best against the question and the search query, all in original page order; gaps are marked "[...]".
 * Short pages (at most TOP_CHUNKS + 1 chunks) are returned whole.
 */
export function selectPassages(text: string, q: { question: string; query?: string }, o: { chunk?: number; top?: number } = {}): string {
  const chunks = splitChunks(text, o.chunk ?? CHUNK_CHARS);
  const top = o.top ?? TOP_CHUNKS;
  if (chunks.length <= top + 1) return chunks.join('\n');
  const weights = new Map<string, number>();
  for (const t of tokens(q.question)) weights.set(t, 1);
  for (const t of tokens(q.query ?? '')) weights.set(t, (weights.get(t) ?? 0) + 2);
  const scores = scoreChunks(chunks, weights);
  const rest = chunks.map((_, i) => i).slice(1);
  rest.sort((a, b) => scores[b] - scores[a] || a - b);
  const picked = new Set([0, ...rest.slice(0, top)]);
  const order = [...picked].sort((a, b) => a - b);
  let out = '';
  let prev = -1;
  for (const i of order) {
    out += (prev >= 0 ? (i === prev + 1 ? '\n' : '\n[...]\n') : '') + chunks[i];
    prev = i;
  }
  return out;
}

/** Lower-case, one kind of quote mark and dash, collapsed whitespace; used to compare quotes with page text. */
export function normForQuote(s: string): string {
  return s
    .replace(/[“”„‟«»"]/g, '"')
    .replace(/[‘’‚‛`´']/g, "'")
    .replace(/[‐‑‒–—―]/g, '-')
    .replace(/…/g, '...')
    .replace(/[\s ]+/g, ' ')
    .toLowerCase()
    .trim();
}

/** true when the quote (outer quotation marks and "..." at the ends ignored) occurs in the page text after normalisation. An empty quote is not verified. */
export function quoteInText(quote: string, pageText: string): boolean {
  const q = normForQuote(quote).replace(/^["'\s.]+|["'\s.]+$/g, '');
  if (q.length < 8) return false;
  const hay = normForQuote(pageText);
  const parts = q.split(/\s*\.\.\.\s*/).filter((p) => p.length >= 8);
  return parts.length > 0 && parts.every((p) => hay.includes(p));
}
