// Local model control through the LM Studio CLI (`lms`). See "Local model control" in docs/PROTOCOL.md.
// Always execFile with argument arrays, never a shell. An lms failure never throws out of this module
// except as LmsError, which the HTTP layer turns into a short 4xx/5xx answer.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { probeModels } from './llm.ts';
import { parallelism } from './parallel.ts';
import { SPLASH_NOT_RUNNING, SPLASH_NO_CONTROL, localServer, type LocalServer } from './local-server.ts';

export interface LmsResult {
  stdout: string;
  stderr: string;
}
/** Runs the lms binary with these arguments. Rejects with an error whose `code` is 'ENOENT' if lms is missing. */
export type LmsRunner = (args: string[], timeoutMs: number) => Promise<LmsResult>;

export interface LoadedModel {
  key: string;
  sizeBytes: number;
}
export interface AvailableModel {
  key: string;
  name: string;
  sizeBytes: number;
}
export interface ModelState {
  /** the local model server this state describes */
  server: LocalServer;
  lmsAvailable: boolean;
  serverRunning: boolean;
  busy: boolean;
  selected: string | null;
  loaded: LoadedModel[];
  available: AvailableModel[];
}

export class LmsError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function lmsBin(): string {
  if (process.env.WOA_LMS_BIN) return process.env.WOA_LMS_BIN;
  const home = join(homedir(), '.lmstudio', 'bin', 'lms');
  return existsSync(home) ? home : 'lms';
}

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/** Remove ANSI escapes and carriage-return progress redraws (keep only the final state of each line). */
export function cleanOutput(s: string): string {
  return String(s)
    .replace(ANSI_RE, '')
    .split('\n')
    .map((l) => l.split('\r').filter(Boolean).pop() ?? '')
    .join('\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim();
}

const defaultRunner: LmsRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(lmsBin(), args, { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' } }, (err, stdout, stderr) => {
      if (err) {
        const e = err as NodeJS.ErrnoException & { killed?: boolean };
        const out = Object.assign(new Error(e.killed ? 'lms timed out' : e.message), { code: e.code, stdout: String(stdout), stderr: String(stderr) });
        reject(out);
      } else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });

let runner: LmsRunner = defaultRunner;
/** Tests inject a fake runner here; call with no argument to restore the real one. */
export function setLmsRunner(r?: LmsRunner): void {
  runner = r ?? defaultRunner;
}

// --- state kept in memory ---
let lastLoaded: string | null = null;
let busy = false;

// What THIS woa session changed in LM Studio; the managed shutdown only undoes these.
const loadedByUs = new Set<string>();
let serverStartedByUs = false;
export const sessionLoadedModels = (): string[] => [...loadedByUs];
export const lmsServerStartedByUs = (): boolean => serverStartedByUs;
export function markLmsServerStartedByUs(v = true): void {
  serverStartedByUs = v;
}
export function markModelLoadedByUs(key: string): void {
  loadedByUs.add(key);
}
export function forgetModelLoadedByUs(key: string): void {
  loadedByUs.delete(key);
}

/** Run one lms command through the same (injectable) runner. Rejects like the runner does. */
export function runLms(args: string[], timeoutMs = 60_000): Promise<LmsResult> {
  return runner(args, timeoutMs);
}
export { isMissing as isLmsMissing, shortError as lmsShortError };

/** Test helper. */
export function resetModelState(): void {
  lastLoaded = null;
  busy = false;
  loadedByUs.clear();
  serverStartedByUs = false;
}

function isMissing(e: unknown): boolean {
  const code = (e as { code?: unknown })?.code;
  return code === 'ENOENT' || code === 'EACCES';
}

function shortError(e: unknown): string {
  const x = e as { stderr?: string; stdout?: string; message?: string };
  const text = cleanOutput(x.stderr || '') || cleanOutput(x.stdout || '') || cleanOutput(x.message || '') || 'lms failed';
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.at(-1) ?? 'lms failed').slice(0, 200);
}

async function lmsJson(args: string[]): Promise<unknown[]> {
  const r = await runner(args, 30_000);
  const text = cleanOutput(r.stdout);
  const start = text.indexOf('[');
  const parsed = JSON.parse(start >= 0 ? text.slice(start) : text);
  if (!Array.isArray(parsed)) throw new Error('unexpected lms output');
  return parsed;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Splash: the state is what GET {base}/models says, nothing else (`lms` is never called). `loaded` is the model(s) the
 * server reports, `selected` the first of them (a saved WOA_MODEL that Splash does not serve is ignored), `available` stays empty.
 */
async function getSplashState(): Promise<ModelState> {
  const probe = await probeModels(1500);
  const loaded = probe.models.map((key) => ({ key, sizeBytes: 0 }));
  return { server: 'splash', lmsAvailable: false, serverRunning: probe.reachable, busy: false, selected: loaded[0]?.key ?? null, loaded, available: [] };
}

/** Why a run cannot start on the selected local server, or null when it can. */
export function noModelMessage(ms: ModelState): string | null {
  if (ms.server === 'splash') {
    if (!ms.serverRunning) return SPLASH_NOT_RUNNING;
    return ms.selected ? null : 'Splash is running but reports no model. Restart it with `splash serve --model <model>`.';
  }
  return !ms.selected || (ms.lmsAvailable && !ms.loaded.length) ? 'no model loaded' : null;
}

export async function getModelState(): Promise<ModelState> {
  if (localServer() === 'splash') return getSplashState();
  const state: ModelState = { server: 'lmstudio', lmsAvailable: true, serverRunning: false, busy, selected: null, loaded: [], available: [] };
  const probe = probeModels(1500);
  try {
    const ps = await lmsJson(['ps', '--json']);
    state.loaded = ps
      .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && (m as Record<string, unknown>).type === 'llm')
      .map((m) => ({ key: String(m.modelKey ?? m.identifier ?? ''), sizeBytes: num(m.sizeBytes) }))
      .filter((m) => m.key);
  } catch (e) {
    if (isMissing(e)) state.lmsAvailable = false;
  }
  if (state.lmsAvailable) {
    try {
      const ls = await lmsJson(['ls', '--json']);
      state.available = ls
        .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object' && (m as Record<string, unknown>).type === 'llm')
        .map((m) => ({ key: String(m.modelKey ?? ''), name: String(m.displayName ?? m.modelKey ?? ''), sizeBytes: num(m.sizeBytes) }))
        .filter((m) => m.key);
    } catch (e) {
      if (isMissing(e)) state.lmsAvailable = false;
    }
  }
  state.serverRunning = (await probe).reachable;
  const stillLoaded = (k: string) => !state.lmsAvailable || state.loaded.some((m) => m.key === k);
  if (lastLoaded && stillLoaded(lastLoaded)) state.selected = lastLoaded;
  else if (process.env.WOA_MODEL) state.selected = process.env.WOA_MODEL;
  else if (state.loaded.length === 1) state.selected = state.loaded[0].key;
  return state;
}

async function ensureFree(): Promise<void> {
  if (busy) throw new LmsError(409, 'a model load or unload is already in progress');
}

export async function loadModel(model: unknown, contextLength: unknown): Promise<ModelState> {
  if (localServer() === 'splash') throw new LmsError(409, SPLASH_NO_CONTROL);
  await ensureFree();
  busy = true;
  try {
    const before = await getModelState();
    busy = true; // getModelState reads the flag; it stays set
    if (!before.lmsAvailable) throw new LmsError(501, 'LM Studio CLI (lms) not found. Set WOA_LMS_BIN.');
    const key = typeof model === 'string' ? model.trim() : '';
    if (!key || !before.available.some((m) => m.key === key)) throw new LmsError(400, 'model is not one of the available models');
    const n = typeof contextLength === 'number' && Number.isFinite(contextLength) ? contextLength : 32768;
    const ctxLen = Math.round(Math.min(131072, Math.max(4096, n)));
    try {
      await runner(['load', key, '--context-length', String(ctxLen), '--gpu', 'max', '--parallel', String(Math.max(4, parallelism())), '-y'], 5 * 60_000);
    } catch (e) {
      if (isMissing(e)) throw new LmsError(501, 'LM Studio CLI (lms) not found. Set WOA_LMS_BIN.');
      throw new LmsError(502, `lms load failed: ${shortError(e)}`);
    }
    lastLoaded = key;
    if (!before.loaded.some((m) => m.key === key)) loadedByUs.add(key);
    if (!(await probeModels(1500)).reachable) {
      try {
        await runner(['server', 'start'], 60_000);
        serverStartedByUs = true;
      } catch (e) {
        throw new LmsError(502, `model loaded, but lms server start failed: ${shortError(e)}`);
      }
    }
  } finally {
    busy = false;
  }
  return getModelState();
}

export async function unloadModels(): Promise<ModelState> {
  if (localServer() === 'splash') throw new LmsError(409, SPLASH_NO_CONTROL);
  await ensureFree();
  busy = true;
  try {
    const before = await getModelState();
    busy = true;
    if (!before.lmsAvailable) throw new LmsError(501, 'LM Studio CLI (lms) not found. Set WOA_LMS_BIN.');
    try {
      await runner(['unload', '--all'], 2 * 60_000);
    } catch (e) {
      if (isMissing(e)) throw new LmsError(501, 'LM Studio CLI (lms) not found. Set WOA_LMS_BIN.');
      throw new LmsError(502, `lms unload failed: ${shortError(e)}`);
    }
    lastLoaded = null;
    loadedByUs.clear();
  } finally {
    busy = false;
  }
  return getModelState();
}
