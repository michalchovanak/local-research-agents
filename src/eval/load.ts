// Reads a finished run from its folder (read-only). Nothing here writes.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { HumanState } from '../engine/human.ts';
import { RUN_ID_RE, parseNote, runsRoot } from '../engine/store.ts';
import type { Note, Run, WoaEvent } from '../engine/types.ts';

export const DEFAULT_REPORT_FILE = 'report.md';

export interface RunData {
  id: string;
  dir: string;
  run: Run;
  events: WoaEvent[];
  notes: Note[];
  /** ids of the requester's facts ([c001]) known to the run */
  factIds: string[];
  report: string;
  reportFile: string;
}

function readEventsFile(path: string): WoaEvent[] {
  let text = '';
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const out: WoaEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as WoaEvent);
    } catch {
      /* a torn line is skipped */
    }
  }
  return out;
}

/** Loads the run folder `dir`. Throws when run.json is missing or unreadable. `reportFile` lets you score report.recomposed.md instead. */
export function loadRunDir(dir: string, o: { reportFile?: string } = {}): RunData {
  const runFile = join(dir, 'run.json');
  if (!existsSync(runFile)) throw new Error(`no run.json in ${dir}`);
  let run: Run;
  try {
    run = JSON.parse(readFileSync(runFile, 'utf8')) as Run;
  } catch {
    throw new Error(`run.json in ${dir} is not valid JSON`);
  }
  const events = readEventsFile(join(dir, 'events.jsonl'));
  const notes: Note[] = [];
  const drawer = join(dir, 'drawer');
  if (existsSync(drawer)) {
    for (const f of readdirSync(drawer).sort()) {
      const m = /^(n\d{3,})\.md$/.exec(f);
      if (m) notes.push(parseNote(readFileSync(join(drawer, f), 'utf8'), m[1]));
    }
  }
  let factIds: string[] = [];
  try {
    factIds = HumanState.fromEvents(events).facts.map((f) => f.id.toLowerCase());
  } catch {
    /* no usable human events */
  }
  const reportFile = o.reportFile ?? DEFAULT_REPORT_FILE;
  if (reportFile !== DEFAULT_REPORT_FILE && !/^[\w.-]+\.md$/.test(reportFile)) throw new Error(`bad report file name: ${reportFile}`);
  const rp = join(dir, reportFile);
  const report = existsSync(rp) ? readFileSync(rp, 'utf8') : '';
  return { id: run.id || dir.split('/').pop() || '', dir, run, events, notes, factIds, report, reportFile };
}

/** Loads run `id` from the runs folder (WOA_RUNS_DIR or ./runs), or from `runsDir` when given. */
export function loadRun(id: string, o: { runsDir?: string; reportFile?: string } = {}): RunData {
  if (!RUN_ID_RE.test(id)) throw new Error(`not a run id: ${id}`);
  return loadRunDir(join(o.runsDir ?? runsRoot(), id), o);
}
