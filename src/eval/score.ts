// Ties loading, the deterministic metrics, the optional judge and the comparison together. Used by scripts/eval.ts and by `run`.

import { compare } from './format.ts';
import type { ComparisonRow } from './format.ts';
import { chooseJudge, judgeCitations } from './judge.ts';
import type { Ask } from './judge.ts';
import { loadRun } from './load.ts';
import type { RunData } from './load.ts';
import { scoreRun } from './metrics.ts';
import type { RunScore } from './metrics.ts';

export interface JudgeOptions {
  ask: Ask;
  provider: string;
  model: string;
  sample?: number;
  seed?: number;
  onProgress?: (done: number, total: number) => void;
}

/** Scores a loaded run; with `judge` it also runs the citation precision check. */
export async function scoreData(data: RunData, o: { judge?: JudgeOptions } = {}): Promise<RunScore> {
  const s = scoreRun(data);
  if (o.judge) s.precision = await judgeCitations(data, o.judge);
  return s;
}

export interface EvalOutput {
  version: 1;
  scoredAt: string;
  runs: RunScore[];
  /** present with two or more runs; deltas are against the first run */
  comparison?: ComparisonRow[];
}

export function buildOutput(runs: RunScore[], now: Date = new Date()): EvalOutput {
  return { version: 1, scoredAt: now.toISOString(), runs, ...(runs.length >= 2 ? { comparison: compare(runs) } : {}) };
}

/** Loads and scores runs by id. */
export async function scoreRuns(ids: string[], o: { runsDir?: string; reportFile?: string; judge?: JudgeOptions } = {}): Promise<RunScore[]> {
  const out: RunScore[] = [];
  for (const id of ids) out.push(await scoreData(loadRun(id, o), { judge: o.judge }));
  return out;
}

export { chooseJudge };
