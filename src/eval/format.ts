// Turns scores into rows, a compact table and a side-by-side comparison. Pure.

import { lensesWith } from '../engine/lenses.ts';
import type { RunScore } from './metrics.ts';

export type Unit = 'ratio' | 'count' | 'chars' | 'minutes' | 'score';

export interface Row {
  key: string;
  label: string;
  unit: Unit;
  /** the number used for deltas; null when there is nothing to measure */
  value: number | null;
  /** how the single-run table shows it (may carry the counts behind a ratio) */
  display: string;
  /** which direction is an improvement; null = neither (size, cost) */
  better: 'higher' | 'lower' | null;
}

const pct = (v: number | null): string => (v === null ? '-' : `${(v * 100).toFixed(1)}%`);
const frac = (v: number | null, n: number, d: number): string => (v === null ? '-' : `${pct(v)} (${n}/${d})`);
const num = (v: number | null, digits = 0): string => (v === null ? '-' : v.toFixed(digits));

function row(key: string, label: string, unit: Unit, value: number | null, display: string, better: Row['better']): Row {
  return { key, label, unit, value, display, better };
}

/** Every metric of a score as a flat list of rows, in print order. */
export function rowsOf(s: RunScore): Row[] {
  const c = s.citation;
  const z = s.size;
  const rows: Row[] = [
    row('citation.all', 'Citation coverage, all sentences', 'ratio', c.all.value, frac(c.all.value, c.all.n, c.all.d), 'higher'),
    row('citation.number', 'Citation coverage, sentences with a number', 'ratio', c.withNumber.value, frac(c.withNumber.value, c.withNumber.n, c.withNumber.d), 'higher'),
    row('noteUsage', 'Note usage (usable notes cited)', 'ratio', s.noteUsage.ratio.value, frac(s.noteUsage.ratio.value, s.noteUsage.cited, s.noteUsage.usable), 'higher'),
    row('dangling', 'Dangling citations', 'count', s.dangling.count, `${s.dangling.count} of ${s.dangling.citations} (${s.dangling.missing.length} missing id, ${s.dangling.rejected.length} rejected)`, 'lower'),
    row('diversity.hosts', 'Distinct hosts cited', 'count', s.diversity.hosts, `${s.diversity.hosts} hosts, ${s.diversity.citedNotes} cited notes`, 'higher'),
    row('diversity.top', 'Share of citations to the top host', 'ratio', s.diversity.topHostShare, s.diversity.topHost ? `${pct(s.diversity.topHostShare)} (${s.diversity.topHost})` : '-', 'lower'),
    row('lens', s.lens.focus ? 'Lens coverage (lenses kept brief not counted)' : 'Lens coverage', 'ratio', s.lens.ratio.value, frac(s.lens.ratio.value, s.lens.ratio.n, s.lens.ratio.d), 'higher'),
    row('repetition', 'Repetition (sentences repeated)', 'ratio', s.repetition.share, frac(s.repetition.share, s.repetition.repeated, s.repetition.sentences), 'lower'),
    row('repetition.sections', 'Repetition outside the recommendation', 'ratio', s.repetition.betweenSections.share, frac(s.repetition.betweenSections.share, s.repetition.betweenSections.repeated, s.repetition.betweenSections.sentences), 'lower'),
  ];
  const p = s.precision;
  if (p) {
    rows.push(
      row('precision.supported', 'Citation precision: supported', 'ratio', p.supportedShare, frac(p.supportedShare, p.supported, p.answered), 'higher'),
      row('precision.partly', 'Citation precision: partly', 'ratio', p.partlyShare, frac(p.partlyShare, p.partly, p.answered), null),
      row('precision.notSupported', 'Citation precision: not supported', 'ratio', p.notSupportedShare, frac(p.notSupportedShare, p.notSupported, p.answered), 'lower'),
    );
  }
  const t = z.tokens;
  rows.push(
    row('size.chars', 'Report characters', 'chars', z.reportChars, String(z.reportChars), null),
    row('size.sections', 'Sections', 'count', z.sections, String(z.sections), null),
    row('size.rounds', 'Rounds', 'count', z.rounds, String(z.rounds), null),
    row('notes.saved', 'Notes saved', 'count', z.notes.saved, String(z.notes.saved), null),
    row('notes.kept', 'Notes kept', 'count', z.notes.kept, String(z.notes.kept), null),
    row('notes.weak', 'Notes weak', 'count', z.notes.weak, String(z.notes.weak), null),
    row('notes.rejected', 'Notes rejected', 'count', z.notes.rejected, String(z.notes.rejected), null),
    row('wall', 'Wall time (minutes)', 'minutes', z.wallSeconds === null ? null : z.wallSeconds / 60, z.wallSeconds === null ? '-' : num(z.wallSeconds / 60, 1), null),
    row('tokens', 'Tokens (input + output)', 'count', t ? t.input + t.output : null, t ? `${t.input + t.output} (${t.input} in, ${t.output} out, ${t.calls} calls)` : 'not recorded', null),
    row('inRunScore', 'In-run judge score (not independent)', 'score', z.inRunScore, z.inRunScore === null ? '-' : String(z.inRunScore), null),
  );
  return rows;
}

function pad(cells: string[][], right: boolean[] = []): string {
  const w = cells[0].map((_, i) => Math.max(...cells.map((r) => (r[i] ?? '').length)));
  return cells.map((r) => r.map((c, i) => (right[i] ? (c ?? '').padStart(w[i]) : (c ?? '').padEnd(w[i]))).join('  ').trimEnd()).join('\n');
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The header lines of one run: id, task, status, warnings. */
export function runHeader(s: RunScore, label = ''): string {
  const lines = [`${label}${s.runId}  ${s.status}${s.reason ? ` (${s.reason})` : ''}  ${s.provider}/${s.model || '-'}${s.reportFile === 'report.md' ? '' : `  [${s.reportFile}]`}`, `  task: ${clip(s.task.replace(/\s+/g, ' '), 110)}`];
  for (const w of s.warnings) lines.push(`  warning: ${w}`);
  return lines.join('\n');
}

/** The compact table of one run. */
export function renderRun(s: RunScore): string {
  const lines = [runHeader(s), pad(rowsOf(s).map((r) => [r.label, r.display]))];
  if (s.noteUsage.uncitedIds.length) lines.push(`  usable notes not cited: ${s.noteUsage.uncitedIds.join(' ')}`);
  if (s.dangling.missing.length || s.dangling.rejected.length) lines.push(`  dangling: missing ${s.dangling.missing.join(' ') || '-'}; rejected ${s.dangling.rejected.join(' ') || '-'}`);
  if (s.diversity.bySourceType) lines.push(`  cited notes by source type: ${Object.entries(s.diversity.bySourceType).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  lines.push(`  lenses asked ${s.lens.asked.join(' ')}; with a cited kept note: ${s.lens.covered.join(' ') || 'none'}`);
  if (s.lens.focus) lines.push(`  research focus: deeper on ${lensesWith(s.lens.focus, 'more').join(' ') || 'none'}; kept brief and not counted: ${lensesWith(s.lens.focus, 'less').join(' ') || 'none'}`);
  if (s.precision) {
    const p = s.precision;
    lines.push(`  precision: judged ${p.sampled} of ${p.pool} cited sentences with ${p.provider}/${p.model} (seed ${p.seed}); unreadable ${p.unreadable}, failed ${p.failed}`);
    for (const n of p.notSupportedList) lines.push(`    not supported [${n.noteIds.join(' ')}]: ${clip(n.sentence, 140)}${n.reason ? ` -- ${clip(n.reason, 100)}` : ''}`);
  }
  return lines.join('\n');
}

export interface ComparisonRow {
  key: string;
  label: string;
  unit: Unit;
  better: Row['better'];
  values: (number | null)[];
  /** value - first value; null for the first run or when either side is missing */
  deltas: (number | null)[];
}

/** Rows of all runs aligned by key, with the delta of each run against the first. */
export function compare(scores: RunScore[]): ComparisonRow[] {
  const all = scores.map(rowsOf);
  const keys: Row[] = [];
  for (const rs of all) for (const r of rs) if (!keys.some((k) => k.key === r.key)) keys.push(r);
  return keys.map((k) => {
    const values = all.map((rs) => rs.find((r) => r.key === k.key)?.value ?? null);
    const base = values[0];
    return { key: k.key, label: k.label, unit: k.unit, better: k.better, values, deltas: values.map((v, i) => (i === 0 || v === null || base === null ? null : v - base)) };
  });
}

function showValue(v: number | null, unit: Unit): string {
  if (v === null) return '-';
  if (unit === 'ratio') return pct(v);
  if (unit === 'minutes') return v.toFixed(1);
  if (unit === 'score') return String(v);
  return String(Math.round(v));
}

/** A delta as text: percentage points for ratios, signed numbers otherwise, with "better" / "worse" where a direction exists. */
export function showDelta(d: number | null, unit: Unit, better: Row['better']): string {
  if (d === null) return '-';
  const eps = unit === 'ratio' ? 0.0005 : unit === 'minutes' || unit === 'score' ? 0.05 : 0.5;
  const sign = d > 0 ? '+' : '';
  const body = unit === 'ratio' ? `${sign}${(d * 100).toFixed(1)} pp` : unit === 'minutes' || unit === 'score' ? `${sign}${d.toFixed(1)}` : `${sign}${Math.round(d)}`;
  if (Math.abs(d) < eps) return unit === 'ratio' ? '0.0 pp' : '0';
  if (!better) return body;
  return `${body} ${(d > 0) === (better === 'higher') ? 'better' : 'worse'}`;
}

/** The side-by-side table: one column per run, then one delta column per run after the first (against the first). */
export function renderComparison(scores: RunScore[]): string {
  const rows = compare(scores);
  const head = ['metric', ...scores.map((_, i) => `run ${i + 1}`), ...scores.slice(1).map((_, i) => `run ${i + 2} vs run 1`)];
  const body = rows.map((r) => [r.label, ...r.values.map((v) => showValue(v, r.unit)), ...r.deltas.slice(1).map((d) => showDelta(d, r.unit, r.better))]);
  const legend = scores.map((s, i) => `  run ${i + 1}: ${s.runId}  ${s.provider}/${s.model || '-'}  ${clip(s.task.replace(/\s+/g, ' '), 70)}`);
  const sameTask = new Set(scores.map((s) => s.task.trim())).size === 1;
  const note = sameTask ? [] : ['  note: the runs have different tasks, so the differences mix the pipeline and the topic'];
  return ['Comparison (deltas are against run 1)', ...legend, ...note, pad([head, ...body], head.map((_, i) => i > 0))].join('\n');
}
