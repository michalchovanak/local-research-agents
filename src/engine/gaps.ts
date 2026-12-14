// Gaps the judge keeps asking for: an item that was researched in GIVE_UP_AFTER rounds without a new kept note is not asked again.
// Before this module the engine passed the judge's `missing` list on to the editor in every round without remembering it, so a
// price or a legal detail that no scout could find was asked again until the round limit.
//
// Matching between rounds tolerates rewording (the judge rephrases) by reusing sameQuestion from human.ts. Whether a kept note
// of the round "answers" an item is a different test (a note is not a question): at least half of the item's significant words
// (the tokenizer of sameQuestion) appear in the note's title and body.

import { isGateReason } from './compose.ts';
import { sameQuestion, tokens } from './human.ts';
import type { Note } from './types.ts';

/** rounds an item is researched without a new kept note before the team stops asking for it */
export const GIVE_UP_AFTER = 2;
/** the share of an item's significant words a note must contain to count as an answer to it */
const ANSWER_SHARE = 0.5;

interface Gap {
  text: string;
  /** rounds in which it was researched without a new kept note */
  strikes: number;
}

/** True when a kept note (title and body) contains at least half of the item's significant words. */
export function noteAnswers(item: string, n: Pick<Note, 'title' | 'body'>): boolean {
  const want = tokens(item);
  if (!want.size) return false;
  const have = tokens(`${n.title} ${n.body}`);
  return [...want].filter((w) => have.has(w)).length / want.size >= ANSWER_SHARE;
}

export class GapTracker {
  private open: Gap[] = [];
  private given: string[] = [];

  /** the tracker's state for the run's checkpoint (state.json), and back */
  toJSON(): { open: Gap[]; given: string[] } {
    return { open: this.open.map((g) => ({ ...g })), given: [...this.given] };
  }
  restore(v: unknown): void {
    const j = v as { open?: unknown; given?: unknown } | null;
    if (!j || typeof j !== 'object') return;
    if (Array.isArray(j.open)) this.open = j.open.filter((g): g is Gap => !!g && typeof (g as Gap).text === 'string' && Number.isFinite((g as Gap).strikes)).map((g) => ({ text: g.text, strikes: g.strikes }));
    if (Array.isArray(j.given)) this.given = j.given.filter((x): x is string => typeof x === 'string');
  }

  /** items given up so far, in the order they were given up */
  gaveUp(): string[] {
    return [...this.given];
  }

  private isGivenUp(text: string): boolean {
    return this.given.some((g) => sameQuestion(g, text));
  }

  /** the items of a list that were not given up */
  filterOpen(items: string[]): string[] {
    return items.filter((m) => !this.isGivenUp(m));
  }

  /**
   * The judge's new list. Returns the items still worth asking: engine gate reasons stay (they are not research questions),
   * items that were given up are removed, and an item that is the judge's rewording of an open one keeps its strikes.
   */
  update(judged: string[]): string[] {
    const next: Gap[] = [];
    const out: string[] = [];
    for (const m of judged) {
      if (!m.trim()) continue;
      if (isGateReason(m)) {
        out.push(m);
        continue;
      }
      if (this.isGivenUp(m)) continue;
      const prev = this.open.find((g) => sameQuestion(g.text, m));
      if (!next.some((g) => sameQuestion(g.text, m))) next.push({ text: m, strikes: prev?.strikes ?? 0 });
      out.push(m);
    }
    this.open = next;
    return out;
  }

  /**
   * A round of research is over. Every open item was researched in it: it gets a strike unless a kept note of this round answers it.
   * Returns the items that reached GIVE_UP_AFTER strikes (they are removed from the open list and join `gaveUp()`).
   */
  recordRound(keptThisRound: Pick<Note, 'title' | 'body'>[]): string[] {
    const gone: string[] = [];
    for (const g of this.open) {
      if (keptThisRound.some((n) => noteAnswers(g.text, n))) g.strikes = 0;
      else g.strikes++;
      if (g.strikes >= GIVE_UP_AFTER) gone.push(g.text);
    }
    this.open = this.open.filter((g) => !gone.includes(g.text));
    this.given.push(...gone);
    return gone;
  }
}

/** The line the editor says in the feed when it stops chasing an item. */
export function giveUpLine(items: string[]): string {
  const list = items.map((t) => `"${t.replace(/\s+/g, ' ').trim().slice(0, 140)}"`).join('; ');
  return `I am not asking for ${items.length === 1 ? 'this' : 'these'} again: ${list}. The team searched for ${items.length === 1 ? 'it' : 'them'} in ${GIVE_UP_AFTER} rounds and found no usable source, so ${items.length === 1 ? 'it goes' : 'they go'} under "What we could not find out".`;
}
