// The skeptic's verdict is derived by the engine from three LLM answers and the note's own flags.

import { NOTE_ID_RE } from './store.ts';
import { WEAK_FLAGGED } from './human.ts';
import type { Note, Review, Verdict } from './types.ts';

export const WEAK_VENDOR = 'vendor claim';
export const WEAK_AGGREGATOR = 'aggregator';
export const WEAK_OTHER_SOURCE = 'unclassified source';
export const WEAK_UNDATED = 'undated and quote not verified';
export { WEAK_FLAGGED };

export interface Derived {
  verdict: Verdict;
  weakReasons: string[];
  reason: string;
}

/** The derived flags that make a note weak, in a fixed order. Empty for a note with none. */
export function weakReasonsOf(n: Pick<Note, 'vendorClaim' | 'sourceType' | 'published' | 'quoteVerified'> & { flagged?: boolean }): string[] {
  const out: string[] = [];
  if (n.vendorClaim) out.push(WEAK_VENDOR);
  if (n.sourceType === 'aggregator') out.push(WEAK_AGGREGATOR);
  else if (n.sourceType === 'other') out.push(WEAK_OTHER_SOURCE);
  if (!n.published && n.quoteVerified === false) out.push(WEAK_UNDATED);
  if (n.flagged) out.push(WEAK_FLAGGED); // the requester doubts this source: never raises a verdict, at most weak
  return out;
}

/**
 * reject: not on topic, a duplicate of another note, or no checkable claim (a named person's or organisation's stated
 * opinion counts as checkable). Otherwise weak when a weak flag applies, else keep.
 */
export function deriveVerdict(n: Note, r: Pick<Review, 'onTopic' | 'duplicateOf' | 'hasCheckableClaim' | 'reason'>): Derived {
  const why = r.reason.replace(/\s+/g, ' ').trim();
  const dup = r.duplicateOf && NOTE_ID_RE.test(r.duplicateOf) && r.duplicateOf !== n.noteId ? r.duplicateOf : null;
  const join = (head: string) => (why ? `${head}: ${why}` : head);
  if (!r.onTopic) return { verdict: 'reject', weakReasons: [], reason: join('off topic') };
  if (dup) return { verdict: 'reject', weakReasons: [], reason: join(`duplicate of ${dup}`) };
  if (!r.hasCheckableClaim) return { verdict: 'reject', weakReasons: [], reason: join('no checkable claim') };
  const weakReasons = weakReasonsOf(n);
  if (weakReasons.length) return { verdict: 'weak', weakReasons, reason: join(`weak (${weakReasons.join('; ')})`) };
  return { verdict: 'keep', weakReasons: [], reason: why || 'on topic, checkable, no weak flag' };
}
