// The moderator: "what did we leave in the drawer?". After the editor's draft is assembled and before the reader reads it, the
// engine computes the usable notes (keep or weak) that the draft does not cite. The skeptic (one model call) picks up to 3 that
// would materially add to the report and says where each belongs; the editor then rewrites only those sections with the picked
// notes added to the section's notes. Everything that is not the model call is deterministic and lives here.
// A failure of any part of this never fails the round: the draft goes on as it was.

import { RunAbort } from './abort.ts';
import { LENS_HEADINGS } from './lenses.ts';
import { isUsable } from './lenses.ts';
import { MAX_SECTIONS, NOT_FOUND_HEADING, RECOMMENDATION_HEADING, assemble, rewriteSection } from './compose.ts';
import type { ComposeEnv, Doc, DocSection } from './compose.ts';
import { mapPool, parallelism } from './parallel.ts';
import { citedInOrder, stripGlossary, stripSources } from './report.ts';
import type { ModerateInput, Note, OutlineInput, RawModeration, SectionHint } from './types.ts';

/** picks per round at most (and therefore section rewrites per round at most) */
export const MAX_PICKS = 3;
/** the model is shown at most this many uncited notes (newest first, keep before weak) */
export const MAX_LISTED = 15;
/** no moderating when less than this share of the run's time budget is left (it costs one call and up to 3 section rewrites) */
export const MODERATOR_MIN_TIME_LEFT = 0.1;
/** open threads handed to the next round's planning at most */
export const MAX_THREADS = 5;

/** LRA_MODERATOR (env, or lra.config in managed mode): 1 = on (default), 0 / off / false = off. Read on every call. */
export function moderatorEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const raw = (env.LRA_MODERATOR ?? '').trim().toLowerCase();
  return !(raw === '0' || raw === 'off' || raw === 'false' || raw === 'no');
}

/** Usable notes (verdict keep or weak) that the report text does not cite. Sources and glossary do not count as citing. */
export function uncitedUsable(notes: Note[], report: string): Note[] {
  const cited = new Set(citedInOrder(stripGlossary(stripSources(report))));
  return notes.filter((n) => isUsable(n) && !cited.has(n.noteId));
}

/** The notes the model sees: keep before weak is NOT used for ordering; newest first, because older ones were passed over in earlier rounds already. */
export function listedNotes(uncited: Note[], max = MAX_LISTED): Note[] {
  const num = (n: Note) => Number(n.noteId.slice(1)) || 0;
  return [...uncited].sort((a, b) => b.round - a.round || num(b) - num(a)).slice(0, max);
}

export type PickKind = 'fact' | 'contradiction' | 'consequence';

export interface Pick {
  noteId: string;
  /** heading of the section the note goes to (an existing one, or the heading of the new section) */
  section: string;
  isNew: boolean;
  kind: PickKind;
  reason: string;
}

const KINDS: PickKind[] = ['fact', 'contradiction', 'consequence'];
const oneLine = (s: unknown, n: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const cleanHeading = (h: unknown) => oneLine(String(h ?? '').replace(/^[#\s]+/, ''), 100);

/** The model's reply: {"picks": [...], "later": [...]} or just the picks array. Anything else is null (the caller asks again once). */
export function validateModeration(v: unknown): RawModeration | null {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const picksRaw = Array.isArray(v) ? v : o ? o.picks ?? o.pick : null;
  if (!Array.isArray(picksRaw)) return null;
  const picks: RawModeration['picks'] = [];
  for (const e of picksRaw) {
    if (!e || typeof e !== 'object') continue;
    const x = e as Record<string, unknown>;
    const noteId = oneLine(x.noteId ?? x.id ?? x.note, 20).toLowerCase();
    if (!/^n\d{3,}$/.test(noteId)) continue;
    if (!x.section && !x.heading && !x.kind) continue; // not a pick (for example a skeptic review of a note)
    picks.push({ noteId, section: oneLine(x.section ?? x.heading, 100), heading: cleanHeading(x.heading ?? x.newHeading), kind: oneLine(x.kind, 20).toLowerCase(), reason: oneLine(x.reason ?? x.why, 220) });
  }
  const laterRaw = o && Array.isArray(o.later) ? o.later : [];
  const later: RawModeration['later'] = [];
  for (const e of laterRaw) {
    const x = e && typeof e === 'object' ? (e as Record<string, unknown>) : { noteId: e };
    const noteId = oneLine(x.noteId ?? x.id, 20).toLowerCase();
    if (/^n\d{3,}$/.test(noteId)) later.push({ noteId, reason: oneLine(x.reason ?? x.why, 160) });
  }
  return { picks, later };
}

export interface ValidatedModeration {
  picks: Pick[];
  /** relevant but not picked: the reason is the model's, handed to the next round */
  later: { noteId: string; reason: string }[];
  /** picks that have no section to go to (no section of that name, no room for a new one) */
  homeless: Pick[];
}

/**
 * Checks the model's picks against the engine's facts: every id must be in the uncited usable set (an id of a cited note, a
 * rejected note or a made-up one is dropped), each id once, at most `max`. The section must be an existing body section (never the
 * Recommendation, never "What we could not find out"); a pick that names no existing section needs a new one, which exists only
 * while `newRoom` allows it, and otherwise goes to the section whose notes share its lens, else it is homeless.
 */
export function validatePicks(raw: RawModeration | null, o: { uncited: Note[]; headings: string[]; newRoom: number; lensHome?: (n: Note) => string | null; max?: number }): ValidatedModeration {
  const max = o.max ?? MAX_PICKS;
  const byId = new Map(o.uncited.map((n) => [n.noteId, n]));
  const heads = new Map(o.headings.filter((h) => h !== RECOMMENDATION_HEADING && h !== NOT_FOUND_HEADING).map((h) => [h.toLowerCase(), h]));
  const picks: Pick[] = [];
  const homeless: Pick[] = [];
  const used = new Set<string>();
  const newHeadings = new Map<string, string>();
  for (const r of raw?.picks ?? []) {
    if (picks.length + homeless.length >= max) break;
    const note = byId.get(r.noteId);
    if (!note || used.has(r.noteId)) continue;
    used.add(r.noteId);
    const kind = (KINDS as string[]).includes(r.kind ?? '') ? (r.kind as PickKind) : 'fact';
    const reason = r.reason || 'adds to the report';
    const named = heads.get(r.section.toLowerCase());
    const base = { noteId: note.noteId, kind, reason };
    if (named) {
      picks.push({ ...base, section: named, isNew: false });
      continue;
    }
    // a new section: the heading the model gave, else the lens heading, else a plain one (never a reserved heading)
    const said = r.section.toLowerCase();
    const reserved = (h: string) => h.toLowerCase() === RECOMMENDATION_HEADING.toLowerCase() || h.toLowerCase() === NOT_FOUND_HEADING.toLowerCase();
    const given = r.heading && r.heading.toLowerCase() !== 'new' ? r.heading : /^(new|new section)?$/.test(said) || reserved(said) ? '' : r.section;
    let want = cleanHeading(given) || (note.lens && LENS_HEADINGS[note.lens]) || 'Further findings';
    if (reserved(want)) want = 'Further findings';
    const existing = heads.get(want.toLowerCase());
    if (existing) {
      picks.push({ ...base, section: existing, isNew: false });
      continue;
    }
    const already = newHeadings.get(want.toLowerCase());
    if (already || newHeadings.size < o.newRoom) {
      newHeadings.set(want.toLowerCase(), already ?? want);
      picks.push({ ...base, section: already ?? want, isNew: true });
      continue;
    }
    const home = o.lensHome?.(note) ?? null;
    if (home && heads.has(home.toLowerCase())) picks.push({ ...base, section: heads.get(home.toLowerCase())!, isNew: false });
    else homeless.push({ ...base, section: '', isNew: false });
  }
  const later = (raw?.later ?? []).filter((l, i, a) => byId.has(l.noteId) && !used.has(l.noteId) && a.findIndex((x) => x.noteId === l.noteId) === i).slice(0, 3);
  return { picks, later, homeless };
}

export interface ModerationOutcome {
  /** usable notes the draft did not cite */
  uncited: number;
  /** the model could not be asked or its reply was unusable */
  failed: boolean;
  picks: Pick[];
  homeless: Pick[];
  later: { noteId: string; reason: string }[];
  /** headings of the sections that were rewritten */
  rewritten: string[];
}

/** First 280 characters of a section, for the model to see what the report already says. */
function opening(s: DocSection): string {
  return s.text.replace(/\s+/g, ' ').trim().slice(0, 280);
}

/**
 * The whole step on the in-memory draft. Returns null when it did not apply (switched off, nothing uncited, no time left, a
 * provider without the method); otherwise the outcome (the draft's sections already rewritten). Never throws except for run aborts.
 * Call `finishModeration` with the final text afterwards (after the repeated-sentence pass) to verify and report.
 */
export async function moderate(env: ComposeEnv, doc: Doc, usable: Note[], input: OutlineInput, validIds: Set<string>): Promise<ModerationOutcome | null> {
  const { ctx, p } = env;
  if (!moderatorEnabled() || typeof p.moderate !== 'function') return null;
  if ((ctx.timeLeft?.() ?? 1) < MODERATOR_MIN_TIME_LEFT) return null;
  const uncited = uncitedUsable(usable, assemble(doc, validIds));
  if (!uncited.length) return null;
  const out: ModerationOutcome = { uncited: uncited.length, failed: false, picks: [], homeless: [], later: [], rewritten: [] };
  ctx.checkpoint();
  ctx.status('skeptic', 'Checking the drawer for unused notes');
  const body = doc.sections.filter((s) => s.heading !== NOT_FOUND_HEADING);
  const mi: ModerateInput = { sections: body.map((s) => ({ heading: s.heading, opening: opening(s) })), notes: listedNotes(uncited), max: MAX_PICKS };
  let raw: RawModeration | null = null;
  try {
    raw = await p.moderate(ctx, mi);
  } catch (e) {
    if (e instanceof RunAbort) throw e;
    console.error('woa: moderator failed:', e instanceof Error ? e.message : e);
  }
  if (!raw) {
    out.failed = true;
    ctx.say('skeptic', 'I could not go through the drawer this round, so the report stays as it is.', 'editor');
    return out;
  }
  const lensHome = (n: Note) => {
    const same = doc.sections.filter((s) => s.heading !== NOT_FOUND_HEADING && s.noteIds.some((id) => usable.find((u) => u.noteId === id)?.lens === n.lens));
    return n.lens && same.length ? same[0].heading : null;
  };
  const v = validatePicks(raw, { uncited: mi.notes, headings: body.map((s) => s.heading), newRoom: Math.max(0, MAX_SECTIONS - doc.sections.length), lensHome });
  out.picks = v.picks;
  out.homeless = v.homeless;
  out.later = v.later;
  if (!v.picks.length && !v.homeless.length) {
    ctx.say('skeptic', `I looked through the ${uncited.length} usable note${uncited.length === 1 ? '' : 's'} the report does not use. None of them adds enough to change it.`, 'editor');
    return out;
  }
  const lines = [...v.picks, ...v.homeless].map((pk) => `- ${pk.noteId} ${pk.kind === 'contradiction' ? 'disagrees with the report' : pk.kind === 'consequence' ? 'has a consequence nobody drew' : 'adds a new fact'}${pk.section ? ` (${pk.isNew ? 'new section: ' : ''}${pk.section})` : ''}: ${pk.reason}`);
  ctx.say('skeptic', `We left ${uncited.length} usable note${uncited.length === 1 ? '' : 's'} in the drawer. ${v.picks.length + v.homeless.length} would add to the report:\n${lines.join('\n')}`, 'editor');

  // group by target section; one rewrite per section
  const groups = new Map<string, { heading: string; isNew: boolean; picks: Pick[] }>();
  for (const pk of v.picks) {
    const g = groups.get(pk.section.toLowerCase()) ?? { heading: pk.section, isNew: pk.isNew, picks: [] };
    g.picks.push(pk);
    groups.set(pk.section.toLowerCase(), g);
  }
  ctx.checkpoint();
  ctx.move('editor', 'desk:editor');
  ctx.status('editor', 'Adding notes from the drawer');
  const noteById = new Map(usable.map((n) => [n.noteId, n]));
  const results = await mapPool(
    [...groups.values()],
    parallelism(),
    async (g) => {
      ctx.checkpoint();
      const existing = g.isNew ? undefined : doc.sections.find((s) => s.heading === g.heading);
      const ids = [...new Set([...(existing?.noteIds ?? []), ...g.picks.map((x) => x.noteId)])];
      const hints: SectionHint[] = g.picks.map((x) => ({ noteId: x.noteId, kind: x.kind, reason: x.reason }));
      const sec = await rewriteSection(env, { heading: g.heading, noteIds: ids }, noteById, input, hints);
      return { g, existing, sec };
    },
    (e) => ctx.cancelLanes?.(e),
  );
  for (const { g, existing, sec } of results) {
    if (!sec || sec.source === 'placeholder') {
      out.homeless.push(...g.picks); // not placed: the notes become open threads
      out.picks = out.picks.filter((x) => !g.picks.includes(x));
      continue;
    }
    if (existing) doc.sections[doc.sections.indexOf(existing)] = sec;
    else {
      const last = doc.sections.length - 1;
      if (last >= 0 && doc.sections[last].heading === NOT_FOUND_HEADING) doc.sections.splice(last, 0, sec);
      else doc.sections.push(sec);
    }
    out.rewritten.push(g.heading);
  }
  return out;
}

export interface ModerationReport {
  /** the data of the `notes.unused` event */
  event: { round: number; uncited: number; picked: { noteId: string; section: string; isNew: boolean; kind: PickKind; reason: string; placed: boolean }[]; placed: number; later: string[]; failed?: true };
  /** open threads for the next round's planning, one line each */
  threads: string[];
}

/** After the final assembly: how many picked notes the text really cites, and the open threads (unplaced picks, relevant leftovers). */
export function finishModeration(o: ModerationOutcome, round: number, text: string, notes: Note[]): ModerationReport {
  const cited = new Set(citedInOrder(stripGlossary(stripSources(text))));
  const picked = [...o.picks, ...o.homeless].map((pk) => ({ noteId: pk.noteId, section: pk.section, isNew: pk.isNew, kind: pk.kind, reason: pk.reason, placed: cited.has(pk.noteId) && o.picks.includes(pk) }));
  const title = (id: string) => notes.find((n) => n.noteId === id)?.title ?? id;
  const threads = [
    ...picked.filter((x) => !x.placed).map((x) => `${title(x.noteId)} (${x.noteId}) was left out of the report: ${x.reason}`),
    ...o.later.map((l) => `${title(l.noteId)} (${l.noteId}) was left out of the report${l.reason ? ': ' + l.reason : ''}`),
  ].slice(0, MAX_THREADS);
  return {
    event: { round, uncited: o.uncited, picked, placed: picked.filter((x) => x.placed).length, later: o.later.map((l) => l.noteId), ...(o.failed ? { failed: true as const } : {}) },
    threads,
  };
}
