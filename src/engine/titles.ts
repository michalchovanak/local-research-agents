// Checks for note titles: a title must name the source or the main claim, and must not repeat an existing title.

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'by', 'at', 'from', 'is', 'are', 'how', 'what', 'why', 'your', 'our', 'vs']);

// Words that make a title a topic label rather than a statement about a source. English only; for other
// languages the digit, host-name and duplicate checks still apply.
const GENERIC = new Set([
  'ai', 'tool', 'tools', 'pricing', 'price', 'prices', 'feature', 'features', 'guide', 'overview', 'introduction', 'review', 'reviews',
  'best', 'top', 'list', 'comparison', 'compare', 'platform', 'platforms', 'software', 'cost', 'costs', 'plan', 'plans', 'workflow',
  'workflows', 'studio', 'studios', 'agency', 'agencies', 'design', 'designer', 'designers', 'web', 'branding', 'brand', 'business',
  'small', 'new', 'complete', 'ultimate', 'tips', 'trends', 'benefits', 'use', 'cases', 'case', 'solutions', 'resources', 'information',
  'summary', 'general', 'key', 'main', 'article', 'page', 'blog', 'home', 'about', 'tech', 'technology', 'technologies', 'tutorial',
]);

function words(t: string): string[] {
  return t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function hostLabel(url: string): string {
  try {
    const parts = new URL(url).hostname.replace(/^www\./, '').toLowerCase().split('.');
    return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
  } catch {
    return '';
  }
}

/** True when the title looks like a topic label rather than naming a source or a claim. */
export function isGenericTitle(title: string, url = ''): boolean {
  const toks = title.trim().split(/\s+/).filter(Boolean);
  if (toks.length < 3) return true;
  const lower = title.toLowerCase();
  // a number that is not just a year ("12 EUR", "$16", "3,000 credits")
  if (/\d/.test(title.replace(/\b(19|20)\d\d\b/g, ''))) return false;
  const label = hostLabel(url);
  if (label.length >= 4 && lower.includes(label)) return false;
  if (/["“”«»]/.test(title) || /[:–—]/.test(title)) {
    // "Source: claim" form: still needs something beyond generic words after the separator
    const after = title.split(/[:–—]/).slice(1).join(' ');
    if (words(after).some((w) => !GENERIC.has(w) && !STOP.has(w) && w.length > 3)) return false;
  }
  for (let i = 0; i < toks.length; i++) {
    const raw = toks[i].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    const w = raw.toLowerCase();
    if (raw.length < 3 || GENERIC.has(w) || STOP.has(w)) continue;
    const capital = /^\p{Lu}/u.test(raw);
    const inner = /\p{Lu}/u.test(raw.slice(1));
    if (i === 0 ? inner : capital) return false;
  }
  return true;
}

function sig(t: string): Set<string> {
  return new Set(words(t).filter((w) => !STOP.has(w)));
}

/** The existing note whose title is (nearly) identical, or null. */
export function duplicateTitle(title: string, existing: { noteId: string; title: string }[]): { noteId: string; title: string } | null {
  const a = sig(title);
  if (!a.size) return null;
  for (const e of existing) {
    const b = sig(e.title);
    if (!b.size) continue;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    const union = a.size + b.size - inter;
    if (inter / union >= 0.8) return e;
  }
  return null;
}

/** A short reason when the title must be redone, else null. */
export function titleProblem(title: string, url: string, existing: { noteId: string; title: string }[]): string | null {
  const dup = duplicateTitle(title, existing);
  if (dup) return `the title "${title}" is nearly identical to the title of ${dup.noteId} ("${dup.title}")`;
  if (isGenericTitle(title, url)) return `the title "${title}" is a generic topic label`;
  return null;
}
