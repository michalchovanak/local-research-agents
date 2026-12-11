// Re-runs ONLY the report composition of a finished run: outline, sections, recommendation and the engine passes,
// from the run's existing notes, with the configured model (or the mock provider). No harvest, no judge, no reader.
// Writes runs/<runId>/report.recomposed.md; the original report.md, events.jsonl, run.json, notes and sections.json
// are never touched (the section cache is in memory only, so every section is written fresh).
//
//   node scripts/recompose.ts <runId> [--mock]
//
// Model: LRA_MODEL (environment or lra.config), else the model the run used. The mock provider is used with --mock,
// LRA_MOCK=1, or when the run itself was a mock run.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFile } from '../src/engine/config.ts';
import { createLlmProvider } from '../src/engine/agents.ts';
import { createMockProvider } from '../src/engine/mock.ts';
import { assemble, buildDraft, isGateReason } from '../src/engine/compose.ts';
import { isUsable, uncoveredLenses } from '../src/engine/lenses.ts';
import { llmUrl, probeModels } from '../src/engine/llm.ts';
import { appendSources } from '../src/engine/report.ts';
import { RUN_ID_RE, emptySectionCache, humanOf, listNotes, runsRoot } from '../src/engine/store.ts';
import type { HumanView } from '../src/engine/human.ts';
import type { Ctx, Provider, Run } from '../src/engine/types.ts';

export const RECOMPOSED_FILE = 'report.recomposed.md';

export interface RecomposeResult {
  file: string;
  chars: number;
  title: string;
  usableNotes: number;
}

/** Read-only context: no events are written anywhere. `log` receives the status lines. */
function readOnlyCtx(task: string, round: number, notesOf: () => ReturnType<typeof listNotes>, log: (s: string) => void, human?: HumanView): Ctx {
  return {
    task,
    round,
    checkpoint() {},
    move() {},
    status: (_agent: string, text: string) => log(text),
    say() {},
    async callTool() {
      throw new Error('recompose: tools are not available');
    },
    toolResult() {},
    saveNote() {
      throw new Error('recompose never writes notes');
    },
    sectionEvent: (i: { heading: string; cached: boolean }) => log(`section: ${i.heading}`),
    notes: notesOf,
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    usage() {},
    ...(human ? { human: () => human } : {}),
  } as unknown as Ctx;
}

/** The `missing` list of the run's last judge verdict (read from the event log; the log is only read). */
function lastMissing(dir: string): string[] {
  try {
    const lines = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"judge.verdict"')) continue;
      const ev = JSON.parse(lines[i]) as { type: string; data?: { missing?: unknown } };
      if (ev.type === 'judge.verdict' && Array.isArray(ev.data?.missing)) return ev.data.missing.map(String);
    }
  } catch {
    /* no log: no judge list */
  }
  return [];
}

export async function recompose(runId: string, o: { mock?: boolean; provider?: Provider; log?: (s: string) => void } = {}): Promise<RecomposeResult> {
  const log = o.log ?? (() => {});
  if (!RUN_ID_RE.test(runId)) throw new Error(`not a run id: ${runId}`);
  const dir = join(runsRoot(), runId);
  const runFile = join(dir, 'run.json');
  if (!existsSync(runFile)) throw new Error(`run not found: ${runId}`);
  const run = JSON.parse(readFileSync(runFile, 'utf8')) as Run; // read directly: getRun() may write a cache back to run.json
  const notes = listNotes(runId);
  const usable = notes.filter(isUsable);
  if (!usable.length) throw new Error(`run ${runId} has no usable notes`);

  let p = o.provider;
  if (!p) {
    if (o.mock || run.mock || process.env.LRA_MOCK === '1') p = createMockProvider();
    else {
      const model = (process.env.LRA_MODEL || '').trim() || run.model;
      if (!model) throw new Error('no model: set LRA_MODEL (or lra.config)');
      if (!(await probeModels(5000)).reachable) throw new Error(`LLM unreachable at ${llmUrl()}`);
      log(`model: ${model}`);
      p = createLlmProvider(model);
    }
  }

  // what the requester told us (rebuilt from the event log, which is only read): facts, assumptions, writing instructions
  const hv = humanOf(runId).view();
  const ctx = readOnlyCtx(run.task, run.round || 1, () => notes, log, hv);
  const cache = emptySectionCache(); // in memory: every section is rewritten, nothing is saved
  const missing = lastMissing(dir).filter((m) => !isGateReason(m));
  const doc = await buildDraft({ ctx, p, round: run.round || 1, cache, saveCache() {}, facts: hv.facts }, usable, { missing, uncovered: uncoveredLenses(notes), assumptions: hv.assumptions.map((a) => a.assumption) });
  const text = appendSources(assemble(doc, new Set([...notes.map((n) => n.noteId), ...hv.facts.map((f) => f.id)])), notes, { facts: hv.facts, assumptions: hv.assumptions });
  const file = join(dir, RECOMPOSED_FILE);
  writeFileSync(file, text);
  return { file, chars: text.length, title: doc.title, usableNotes: usable.length };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const runId = args.find((a) => !a.startsWith('--'));
  if (!runId) {
    console.error('usage: node scripts/recompose.ts <runId> [--mock]');
    process.exit(2);
  }
  loadConfigFile(process.env.LRA_CONFIG || resolve(dirname(fileURLToPath(import.meta.url)), '..', 'lra.config'));
  const r = await recompose(runId, { mock: args.includes('--mock'), log: (s) => console.error(`woa: ${s}`) });
  console.log(`${r.file}\n${r.chars} characters, ${r.usableNotes} usable notes, title: ${r.title}`);
}

if (import.meta.main) {
  main().catch((e) => {
    console.error(`recompose: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  });
}
