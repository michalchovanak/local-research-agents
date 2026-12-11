// The fixed task set and the `run` command: start each task through the engine, one after another, and score it when it finishes.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getModelState, noModelMessage } from '../engine/lms.ts';
import { httpText } from '../engine/llm.ts';
import { getActive } from '../engine/providers.ts';
import { startRun } from '../engine/run.ts';
import type { RunHandle } from '../engine/store.ts';
import { loadRun } from './load.ts';
import type { RunScore } from './metrics.ts';
import { scoreData } from './score.ts';
import type { JudgeOptions } from './score.ts';
import { rowsOf, renderRun } from './format.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TASKS_FILE = join(ROOT, 'eval', 'tasks.json');
export const RESULTS_DIR = join(ROOT, 'eval', 'results');
/** the same limits as the "standard" depth of the app */
export const DEFAULT_ROUNDS = 4;
export const DEFAULT_MINUTES = 150;

export interface EvalTask {
  id: string;
  kind: string;
  task: string;
}

export function loadTasks(path = TASKS_FILE): EvalTask[] {
  const j = JSON.parse(readFileSync(path, 'utf8')) as { tasks?: unknown };
  if (!Array.isArray(j.tasks) || !j.tasks.length) throw new Error(`${path}: no tasks`);
  const seen = new Set<string>();
  return j.tasks.map((t: unknown, i) => {
    const o = (t ?? {}) as Record<string, unknown>;
    const id = typeof o.id === 'string' ? o.id : '';
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`${path}: task ${i + 1} has no valid id`);
    if (seen.has(id)) throw new Error(`${path}: duplicate task id ${id}`);
    seen.add(id);
    if (typeof o.task !== 'string' || !o.task.trim()) throw new Error(`${path}: task ${id} has no text`);
    return { id, kind: typeof o.kind === 'string' ? o.kind : '', task: o.task.trim() };
  });
}

export interface TaskResult {
  taskId: string;
  kind: string;
  runId: string | null;
  /** the run's finish reason, or the error that stopped the evaluation of this task */
  outcome: string;
  score: RunScore | null;
}

export interface RunSummary {
  version: 1;
  startedAt: string;
  finishedAt: string | null;
  options: { rounds: number; minutes: number; mock: boolean; model: string; provider: string };
  results: TaskResult[];
  /** mean of each ratio-type metric over the tasks that have a value */
  means: Record<string, number>;
}

/** Mean of every ratio metric (and the count metrics) over the scored tasks that have a value for it. */
export function meansOf(results: TaskResult[]): Record<string, number> {
  const sums = new Map<string, { s: number; n: number }>();
  for (const r of results) {
    if (!r.score) continue;
    for (const row of rowsOf(r.score)) {
      if (row.value === null) continue;
      const e = sums.get(row.key) ?? { s: 0, n: 0 };
      e.s += row.value;
      e.n++;
      sums.set(row.key, e);
    }
  }
  return Object.fromEntries([...sums].map(([k, e]) => [k, Math.round((e.s / e.n) * 10000) / 10000]));
}

const stamp = (d: Date): string => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function writeJson(path: string, v: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(v, null, 2) + '\n');
  renameSync(tmp, path);
}

/** True when the app's server (default port) reports an active run: a real evaluation must not share the model with it. */
export async function serverRunActive(): Promise<boolean> {
  try {
    const r = await httpText(`http://127.0.0.1:${process.env.PORT || '4317'}/api/services`, { timeoutMs: 3000 });
    if (r.status < 200 || r.status >= 300) return false;
    return !!(JSON.parse(r.text) as { runActive?: unknown }).runActive;
  } catch {
    return false;
  }
}

/** Provider and model for a real run: the app's saved choice. A cloud provider is used only with `allowCloud`. */
export async function realBackend(allowCloud: boolean): Promise<{ provider: string; model: string }> {
  const act = getActive();
  if (act.provider !== 'local') {
    if (!allowCloud) throw new Error(`the app is set to ${act.provider}: a cloud provider receives the research of all tasks. Pass --allow-cloud to use it, or switch the app to the local model.`);
    if (!act.model) throw new Error(`no model chosen for ${act.provider}`);
    return { provider: act.provider, model: act.model };
  }
  const ms = await getModelState();
  const why = noModelMessage(ms); // the same check as the app's Start button, for every kind of local server
  if (why) throw new Error(why === 'no model loaded' ? 'no model loaded in LM Studio' : why);
  return { provider: 'local', model: ms.selected };
}

export interface RunTasksOptions {
  tasks: EvalTask[];
  rounds?: number;
  minutes?: number;
  mock?: boolean;
  /** model and provider of a real run (ignored for mock) */
  model?: string;
  provider?: string;
  resultsDir?: string;
  runsDir?: string;
  pollMs?: number;
  log?: (s: string) => void;
  /** stops after the current task when aborted, and asks the active run to stop */
  signal?: AbortSignal;
  judge?: JudgeOptions;
  now?: () => Date;
}

function waitFinished(h: RunHandle, pollMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const onAbort = () => h.requestStop();
    signal?.addEventListener('abort', onAbort, { once: true });
    const tick = () => {
      if (h.run.status === 'finished') {
        signal?.removeEventListener('abort', onAbort);
        done();
      } else setTimeout(tick, pollMs);
    };
    if (signal?.aborted) onAbort();
    tick();
  });
}

/**
 * Starts every task through the engine, one after another (the model is shared, so never two at once), scores each finished
 * run and writes `<resultsDir>/<timestamp>.json` after every task. Returns the summary and the file written.
 */
export async function runTasks(o: RunTasksOptions): Promise<{ summary: RunSummary; file: string }> {
  const log = o.log ?? (() => {});
  const now = o.now ?? (() => new Date());
  const rounds = o.rounds ?? DEFAULT_ROUNDS;
  const minutes = o.minutes ?? DEFAULT_MINUTES;
  const mock = !!o.mock;
  const file = join(o.resultsDir ?? RESULTS_DIR, `${stamp(now())}.json`);
  const summary: RunSummary = {
    version: 1,
    startedAt: now().toISOString(),
    finishedAt: null,
    options: { rounds, minutes, mock, model: mock ? 'mock' : o.model ?? '', provider: mock ? 'mock' : o.provider ?? 'local' },
    results: [],
    means: {},
  };
  const save = () => {
    summary.means = meansOf(summary.results);
    writeJson(file, summary);
  };
  for (const t of o.tasks) {
    if (o.signal?.aborted) break;
    log(`task ${t.id}: starting (${rounds} rounds, ${minutes} minutes at most)`);
    let result: TaskResult = { taskId: t.id, kind: t.kind, runId: null, outcome: 'not started', score: null };
    try {
      const h = startRun({ task: t.task, maxRounds: rounds, maxMinutes: minutes, mock, model: o.model, provider: o.provider, depth: null, context: null, intakeWaitSec: 0 });
      result.runId = h.run.id;
      await waitFinished(h, o.pollMs ?? 500, o.signal);
      result.outcome = h.run.reason ?? 'finished';
      const score = await scoreData(loadRun(h.run.id, { runsDir: o.runsDir }), { judge: o.judge });
      result = { ...result, score };
      log(renderRun(score));
    } catch (e) {
      result.outcome = `error: ${e instanceof Error ? e.message : String(e)}`;
      log(`task ${t.id}: ${result.outcome}`);
    }
    summary.results.push(result);
    save();
  }
  summary.finishedAt = now().toISOString();
  save();
  return { summary, file };
}

export function listTasksText(tasks: EvalTask[]): string {
  const w = Math.max(...tasks.map((t) => t.id.length));
  return tasks.map((t) => `${t.id.padEnd(w)}  [${t.kind}]\n${' '.repeat(w)}  ${t.task}`).join('\n');
}
