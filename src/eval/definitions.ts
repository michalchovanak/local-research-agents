// One line per metric. `--help` prints these and docs/EVAL.md explains them (a test keeps the two in step).

export interface MetricDef {
  id: string;
  title: string;
  /** one-line definition */
  line: string;
}

export const METRICS: MetricDef[] = [
  { id: 'citation-coverage', title: 'Citation coverage', line: 'Share of claim sentences in the report body (no headings, Sources, glossary, "What we could not find out", not-found sentences) that carry at least one [n###] or [c###] citation; also given for sentences that contain a digit.' },
  { id: 'note-usage', title: 'Note usage', line: 'Usable notes (verdict keep or weak) that the report body cites, divided by all usable notes; lists the usable notes nobody cited.' },
  { id: 'dangling', title: 'Dangling citations', line: 'Citations that point at a note or fact id that does not exist, or at a rejected note (count and share of all citation marks).' },
  { id: 'source-diversity', title: 'Source diversity', line: 'Distinct hosts among the cited notes, the share of citations that go to the single most cited host, and the cited notes counted by source type.' },
  { id: 'lens-coverage', title: 'Lens coverage', line: 'Lenses (research angles) with at least one cited kept note, divided by the lenses the run asked about. When the run has a research focus, the lenses the requester kept brief are not counted, and the score output says so.' },
  { id: 'repetition', title: 'Repetition', line: 'Share of body sentences that repeat an earlier sentence (Dice overlap of content words at least 0.7, sentences of 5 content words or more).' },
  { id: 'size-cost', title: 'Size and cost', line: 'Report characters, sections, rounds, notes saved/kept/weak/rejected, wall time, tokens when recorded; plus the in-run judge score, shown for reference and NOT independent.' },
  { id: 'citation-precision', title: 'Citation precision (model-based, --judge)', line: 'For a seeded sample of cited sentences, a model says whether the cited notes support the sentence: supported, partly or not supported.' },
];

export function helpText(): string {
  const width = Math.max(...METRICS.map((m) => m.id.length));
  return METRICS.map((m) => `  ${m.id.padEnd(width)}  ${m.line}`).join('\n');
}
