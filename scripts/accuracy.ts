// Accuracy on short factual questions: runs a question set through the engine and grades the answers.
//   npm run accuracy -- --questions simple_qa_test_set.csv --n 50
// See docs/EVAL.md, "Accuracy on known questions".

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { configPath, loadConfigFile } from '../src/engine/config.ts';
import { chatAsk, chooseJudge } from '../src/eval/judge.ts';
import { realBackend, serverRunActive } from '../src/eval/tasks.ts';
import { searchOrder } from '../src/engine/tools.ts';
import { DEFAULT_ACC_MINUTES, DEFAULT_ACC_ROUNDS, DEFAULT_QUESTIONS, SAMPLE_FILE, SIMPLEQA_URL, loadQuestions, markdownRow, renderTotals, runAccuracy, sampleQuestions } from '../src/eval/accuracy.ts';

const VALUE = new Set(['questions', 'n', 'seed', 'rounds', 'minutes', 'grader-model', 'grader-provider', 'out-dir']);
const BOOL = new Set(['mock', 'allow-cloud', 'help', 'json']);

function usage(): string {
  return [
    'Usage: node scripts/accuracy.ts [options]',
    '',
    `  --questions <file>     the question set: SimpleQA's CSV (columns metadata, problem, answer), a CSV with question and`,
    '                         answer columns, JSON or JSON lines. Default: the 12 questions of eval/accuracy-sample.json,',
    '                         which only show that the command works.',
    `  --n <count>            how many questions to run (default ${DEFAULT_QUESTIONS}); --seed <n> picks the same ones again (default 1)`,
    `  --rounds <n>           rounds per question (default ${DEFAULT_ACC_ROUNDS}); --minutes <n> time limit per question (default ${DEFAULT_ACC_MINUTES})`,
    '  --grader-model <id>    the model that grades (default: the model that answers); --grader-provider <id> for a cloud grader',
    '  --mock                 use the mock provider and a grader that always says "not attempted" (checks the plumbing only)',
    '  --allow-cloud          let the questions run on the cloud provider chosen in the app',
    '  --out-dir <dir>        where the result file goes (default eval/results)',
    '',
    `SimpleQA is not part of this project. Download it yourself from ${SIMPLEQA_URL}`,
    'and pass the file with --questions. One question takes several minutes on a local model.',
  ].join('\n');
}

function parse(argv: string[]): Map<string, string | true> {
  const f = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') f.set('help', true);
    else if (a.startsWith('--') && BOOL.has(a.slice(2))) f.set(a.slice(2), true);
    else if (a.startsWith('--') && VALUE.has(a.slice(2))) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      f.set(a.slice(2), v);
    } else throw new Error(`unknown option ${a} (see --help)`);
  }
  return f;
}

const int = (f: Map<string, string | true>, name: string, def: number, min: number, max: number): number => {
  const v = f.get(name);
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
};
const str = (f: Map<string, string | true>, name: string): string | undefined => (typeof f.get(name) === 'string' ? (f.get(name) as string) : undefined);

async function main(): Promise<void> {
  const f = parse(process.argv.slice(2));
  if (f.has('help')) return void console.log(usage());
  loadConfigFile(configPath()); // the same settings as the app: model server, search engine
  const log = (s: string) => console.error(s);
  const file = str(f, 'questions') ?? SAMPLE_FILE;
  if (!existsSync(file)) throw new Error(`${file} not found. ${file.includes('simple_qa') ? `Download it from ${SIMPLEQA_URL}` : ''}`);
  const all = loadQuestions(file);
  const seed = int(f, 'seed', 1, 0, 2 ** 31);
  const picked = sampleQuestions(all, int(f, 'n', DEFAULT_QUESTIONS, 1, 5000), seed);
  let set = basename(file).replace(/\.(csv|jsonl?|json)$/i, '');
  if (file === SAMPLE_FILE) set = (JSON.parse(readFileSync(file, 'utf8')) as { name?: string }).name ?? set;
  const mock = f.has('mock');
  let backend = { provider: 'mock', model: 'mock' };
  let grader = 'mock (always "not attempted")';
  let ask = async (): Promise<string> => 'C';
  if (!mock) {
    if (await serverRunActive()) throw new Error('the app has an active run: the model cannot be shared. Wait for it, or stop it.');
    backend = await realBackend(f.has('allow-cloud'));
    const c = chooseJudge({}, { model: str(f, 'grader-model') ?? backend.model, provider: str(f, 'grader-provider') ?? backend.provider });
    grader = `${c.provider}/${c.model}`;
    if (c.model === backend.model && c.provider === backend.provider) log('NOTE: the grader is the model that answers. It grades against the known answer, not from its own knowledge, but a stronger grader is more reliable (--grader-model).');
    ask = chatAsk(c);
  }
  const search = mock ? 'none' : (await searchOrder()).join(' > ');
  log(`${picked.length} of ${all.length} questions from ${set}; model ${backend.provider}/${backend.model}; grader ${grader}; search ${search}`);
  const stop = new AbortController();
  process.once('SIGINT', () => {
    log('\nstopping after the current question (press Ctrl+C again to quit at once)');
    stop.abort();
    process.once('SIGINT', () => process.exit(130));
  });
  const { summary, file: out } = await runAccuracy({
    set, questions: picked, ask, grader, model: backend.model, provider: backend.provider, mock, seed, search,
    rounds: int(f, 'rounds', DEFAULT_ACC_ROUNDS, 1, 10), minutes: int(f, 'minutes', DEFAULT_ACC_MINUTES, 1, 600),
    resultsDir: str(f, 'out-dir'), log, signal: stop.signal,
  });
  if (f.has('json')) console.log(JSON.stringify(summary, null, 2));
  else {
    console.log('\n' + renderTotals(summary));
    console.log('\nRow for the table in docs/EVAL.md:\n' + markdownRow(summary));
  }
  log(`\nwritten: ${out}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
