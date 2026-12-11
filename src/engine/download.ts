// Model download through `lms get <identifier> -y`, for catalogue entries only. One download at a time, pollable
// state, cancellable. The only thing the client sends is a catalogue id; the identifier comes from model-catalog.ts.

import { spawn } from 'node:child_process';
import { CATALOG } from './model-catalog.ts';
import type { CatalogModel } from './model-catalog.ts';
import { cleanOutput, lmsBin, isLmsMissing } from './lms.ts';

export type DownloadState = 'idle' | 'running' | 'done' | 'failed' | 'cancelled';
export interface DownloadStatus {
  state: DownloadState;
  id: string | null;
  name: string | null;
  identifier: string | null;
  sizeGb: number | null;
  /** 0-100 when lms printed a percentage, else null (indeterminate). */
  percent: number | null;
  /** Last line lms printed, cleaned. */
  line: string;
  error: string | null;
  startedAt: number | null;
  endedAt: number | null;
}

export interface DownloadProcess {
  /** Resolves with the exit code (null when killed); rejects with `code: 'ENOENT'` when lms is missing. */
  done: Promise<number | null>;
  kill(): void;
}
export type DownloadSpawner = (args: string[], onData: (chunk: string) => void) => DownloadProcess;

const defaultSpawner: DownloadSpawner = (args, onData) => {
  const child = spawn(lmsBin(), args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } });
  child.stdout.on('data', (b) => onData(String(b)));
  child.stderr.on('data', (b) => onData(String(b)));
  const done = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
  return { done, kill: () => void child.kill('SIGTERM') };
};
let spawner: DownloadSpawner = defaultSpawner;
/** Tests inject a fake; no argument restores the real one. */
export function setDownloadSpawner(s?: DownloadSpawner): void {
  spawner = s ?? defaultSpawner;
}

const idle = (): DownloadStatus => ({ state: 'idle', id: null, name: null, identifier: null, sizeGb: null, percent: null, line: '', error: null, startedAt: null, endedAt: null });
let status: DownloadStatus = idle();
let current: DownloadProcess | null = null;
let cancelling = false;

export const downloadStatus = (): DownloadStatus => ({ ...status });
export const downloadActive = (): boolean => status.state === 'running';
export function resetDownload(): void {
  current?.kill();
  current = null;
  cancelling = false;
  status = idle();
}

export class DownloadError extends Error {
  status: number;
  constructor(code: number, message: string) {
    super(message);
    this.status = code;
  }
}

/** Last percentage in a chunk of lms output ("45.2%", "Downloading 45%"), or null. */
export function parsePercent(text: string): number | null {
  let last: number | null = null;
  for (const m of cleanOutput(text).matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)) {
    const n = Number(m[1]);
    if (n >= 0 && n <= 100) last = n;
  }
  return last;
}

/** Start downloading a catalogue model. `id` must be a catalogue id; anything else is a 400. */
export function startDownload(id: unknown): DownloadStatus {
  const entry: CatalogModel | undefined = typeof id === 'string' ? CATALOG.models.find((x) => x.id === id) : undefined;
  if (!entry) throw new DownloadError(400, 'id is not one of the catalogue models');
  if (downloadActive()) throw new DownloadError(409, 'a download is already running');
  status = { ...idle(), state: 'running', id: entry.id, name: entry.name, identifier: entry.identifier, sizeGb: entry.downloadGb, startedAt: Date.now() };
  cancelling = false;
  let proc: DownloadProcess;
  try {
    proc = spawner(['get', entry.identifier, '-y'], (chunk) => {
      const clean = cleanOutput(chunk);
      const line = clean.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
      if (line) status.line = line.slice(0, 200);
      const p = parsePercent(chunk);
      if (p != null) status.percent = p;
    });
  } catch (e) {
    return fail(e);
  }
  current = proc;
  const mine = proc;
  mine.done.then(
    (code) => {
      if (current !== mine) return;
      current = null;
      status.endedAt = Date.now();
      if (cancelling) status.state = 'cancelled';
      else if (code === 0) {
        status.state = 'done';
        status.percent = 100;
      } else {
        status.state = 'failed';
        status.error = status.line || `lms get exited with code ${code}`;
      }
    },
    (e) => {
      if (current === mine) {
        current = null;
        fail(e);
      }
    },
  );
  return downloadStatus();
}

function fail(e: unknown): DownloadStatus {
  status.state = 'failed';
  status.endedAt = Date.now();
  status.error = isLmsMissing(e) ? 'LM Studio CLI (lms) not found. Set LRA_LMS_BIN.' : String((e as Error)?.message ?? 'lms get failed').slice(0, 200);
  return downloadStatus();
}

/** Stop the running download (SIGTERM to lms). Partly downloaded files may stay in LM Studio's folder. */
export function cancelDownload(): DownloadStatus {
  if (!downloadActive() || !current) throw new DownloadError(409, 'no download is running');
  cancelling = true;
  current.kill();
  return downloadStatus();
}
