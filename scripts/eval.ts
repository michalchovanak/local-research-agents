// Measures report quality from outside the research loop.
//
//   node scripts/eval.ts score <runId> [<runId> ...] [--json] [--out file] [--judge] [--sample 30] [--seed 1]
//                        [--judge-model id] [--judge-provider id] [--report-file report.recomposed.md] [--runs-dir dir]
//   node scripts/eval.ts tasks
//   node scripts/eval.ts run [--task id] [--rounds N] [--minutes N] [--mock] [--judge ...] [--allow-cloud]
//
// `score` reads finished runs from their files only; it needs no model unless --judge is given. `run` starts the tasks of
// eval/tasks.json through the engine, one after another (it uses the model: this is a long job), scores each and writes
// eval/results/<timestamp>.json. See docs/EVAL.md.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFile } from '../src/engine/config.ts';
import { helpText } from '../src/eval/definitions.ts';
import { loadRun } from '../src/eval/load.ts';
import { renderComparison, renderRun } from '../src/eval/format.ts';
import { DEFAULT_SAMPLE, DEFAULT_SEED, chatAsk, chooseJudge } from '../src/eval/judge.ts';
import { buildOutput, scoreRuns } from '../src/eval/score.ts';
import type { JudgeOptions } from '../src/eval/score.ts';
import { DEFAULT_MINUTES, DEFAULT_ROUNDS, listTasksText, loadTasks, realBackend, runTasks, serverRunActive } from '../src/eval/tasks.ts';

const VALUE_FLAGS = new Set(['out', 'sample', 'seed', 'judge-model', 'judge-provider', 'report-file', 'runs-dir', 'task', 'rounds', 'minutes', 'results-dir']);
const BOOL_FLAGS = new Set(['json', 'judge', 'help', 'mock', 'allow-cloud']);

interface Args {
  cmd: string;
  rest: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const flags = new Map<string, string | true>();
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') flags.set('help', true);
    else if (a.startsWith('--')) {
      const name = a.slice(2);
      if (BOOL_FLAGS.has(name)) flags.set(name, true);
      else if (VALUE_FLAGS.has(name)) {
        const v = argv[++i];
        if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`);
        flags.set(name, v);
      } else throw new Error(`unknown option --${name} (see --help)`);
    } else rest.push(a);
  }
  return { cmd: rest[0] ?? '', rest: rest.slice(1), flags };
}

function usage(): string {
  return [
    'Usage:',
    '  node scripts/eval.ts score <runId> [<runId> ...] [options]   score finished runs from their files',
    '  node scripts/eval.ts tasks                                    list the fixed task set',
    '  node scripts/eval.ts run [options]                            run the task set through the engine and score each run',
    '',
    'Options:',
    '  --json                 print machine-readable JSON instead of the table',
    '  --out <file>           also write the JSON to <file>',
    '  --report-file <name>   score another report file of the run (for example report.recomposed.md)',
    '  --runs-dir <dir>       read runs from <dir> (default: LRA_RUNS_DIR or ./runs)',
    `  --judge                add the model-based citation precision check (off by default; calls a model)`,
    `  --sample <n>           cited sentences to judge (default ${DEFAULT_SAMPLE}); --seed <n> makes the sample reproducible (default ${DEFAULT_SEED})`,
    '  --judge-model <id>     model that judges (default: LRA_MODEL)',
    '  --judge-provider <id>  local, openai, gemini or anthropic (default: the provider chosen in the app)',
    `  run: --task <id> one task only; --rounds <n> (default ${DEFAULT_ROUNDS}); --minutes <n> (default ${DEFAULT_MINUTES}); --mock uses the mock provider; --allow-cloud lets a run use the cloud provider chosen in the app`,
    '',
    'Metrics:',
    helpText(),
  ].join('\n');
}

function intFlag(f: Map<string, string | true>, name: string, def: number, min: number, max: number): number {
  const v = f.get(name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}
const strFlag = (f: Map<string, string | true>, name: string): string | undefined => (typeof f.get(name) === 'string' ? (f.get(name) as string) : undefined);

type RunInfo = { model?: string; provider?: string; mock?: boolean };

/** The judge for `--judge`: names the model on stderr and warns for every run the judge would grade its own work on. */
function judgeFor(f: Map<string, string | true>, runs: RunInfo[], log: (s: string) => void): JudgeOptions | undefined {
  if (!f.has('judge')) return undefined;
  const sample = intFlag(f, 'sample', DEFAULT_SAMPLE, 1, 1000);
  const seed = intFlag(f, 'seed', DEFAULT_SEED, 0, 2 ** 31);
  const pick = { model: strFlag(f, 'judge-model'), provider: strFlag(f, 'judge-provider') };
  const c = chooseJudge(runs[0] ?? {}, pick);
  log(`judge model: ${c.provider}/${c.model} (citation precision, sample ${sample}, seed ${seed})`);
  runs.forEach((r, i) => {
    for (const w of chooseJudge(r, pick).warnings) log(`WARNING${runs.length > 1 ? ` (run ${i + 1})` : ''}: ${w}`);
  });
  return { ask: chatAsk(c), provider: c.provider, model: c.model, sample, seed, onProgress: (d, t) => process.stderr.write(`\r  judging ${d}/${t}${d === t ? '\n' : ''}`) };
}

async function cmdScore(a: Args): Promise<void> {
  if (!a.rest.length) throw new Error('score needs at least one run id (see --help)');
  const log = (s: string) => console.error(s);
  const runsDir = strFlag(a.flags, 'runs-dir');
  const reportFile = strFlag(a.flags, 'report-file');
  const judge = a.flags.has('judge') ? judgeFor(a.flags, a.rest.map((id) => loadRun(id, { runsDir, reportFile }).run), log) : undefined;
  const scores = await scoreRuns(a.rest, { runsDir, reportFile, judge });
  const out = buildOutput(scores);
  const outFile = strFlag(a.flags, 'out');
  if (outFile) {
    mkdirSync(dirname(resolve(outFile)), { recursive: true });
    writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
    log(`wrote ${outFile}`);
  }
  if (a.flags.has('json')) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log(scores.map(renderRun).join('\n\n'));
  if (scores.length >= 2) console.log('\n' + renderComparison(scores));
}

async function cmdRun(a: Args): Promise<void> {
  const all = loadTasks();
  const id = strFlag(a.flags, 'task');
  const tasks = id ? all.filter((t) => t.id === id) : all;
  if (!tasks.length) throw new Error(`no task "${id}". Tasks: ${all.map((t) => t.id).join(', ')}`);
  const mock = a.flags.has('mock');
  const rounds = intFlag(a.flags, 'rounds', DEFAULT_ROUNDS, 1, 12);
  const minutes = intFlag(a.flags, 'minutes', DEFAULT_MINUTES, 1, 1440);
  const log = (s: string) => console.error(s);
  let backend: { provider: string; model: string } = { provider: 'mock', model: 'mock' };
  if (!mock) {
    if (await serverRunActive()) throw new Error('the app reports an active run: wait for it to finish, a second run would share the model and distort both');
    backend = await realBackend(a.flags.has('allow-cloud'));
    log(`run: ${tasks.length} task(s) with ${backend.provider}/${backend.model}, up to ${rounds} rounds and ${minutes} minutes each`);
  }
  const judge = judgeFor(a.flags, [{ model: backend.model, provider: backend.provider, mock }], log);
  const ac = new AbortController();
  process.on('SIGINT', () => {
    log('\nstopping after the current run ...');
    ac.abort();
  });
  const { summary, file } = await runTasks({ tasks, rounds, minutes, mock, model: backend.model, provider: backend.provider, resultsDir: strFlag(a.flags, 'results-dir'), runsDir: strFlag(a.flags, 'runs-dir'), log, signal: ac.signal, judge });
  console.log(`wrote ${file}`);
  console.log(Object.entries(summary.means).map(([k, v]) => `${k}: ${v}`).join('\n'));
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2));
  loadConfigFile(process.env.LRA_CONFIG || resolve(dirname(fileURLToPath(import.meta.url)), '..', 'lra.config'));
  if (a.flags.has('help') || !a.cmd || a.cmd === 'help') {
    console.log(usage());
    return;
  }
  if (a.cmd === 'score') await cmdScore(a);
  else if (a.cmd === 'tasks') console.log(listTasksText(loadTasks()));
  else if (a.cmd === 'run') await cmdRun(a);
  else throw new Error(`unknown command "${a.cmd}" (score, tasks, run)`);
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`eval: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
