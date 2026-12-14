// The queue of runs: tasks added while a run is active, started one after another when a run finishes.
// It is one small file in the runs folder (queue.json), so it survives a restart. This module only keeps the list;
// the server decides when the next one starts.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { runsRoot } from './store.ts';
import type { DepthPreset } from './types.ts';
import type { ReportFormat } from './format.ts';

export const MAX_QUEUE = 20;
export const QUEUE_ID_RE = /^q[0-9a-f]{8}$/;

/** What a run is started with, as validated by POST /api/runs. */
export interface RunParams {
  task: string;
  maxRounds: number;
  maxMinutes: number;
  mock: boolean;
  depth: DepthPreset | null;
  context: string | null;
  intakeWaitSec: number;
  focus?: Record<string, 'more' | 'less'> | null;
  format?: ReportFormat;
  /** a folder of the requester's own documents (real path) */
  docsDir?: string | null;
}

export interface QueueItem {
  id: string;
  addedAt: string;
  params: RunParams;
  /** the requester agreed to send this research to the cloud provider when adding it */
  cloudAck?: boolean;
  /** why it could not be started when its turn came (no model loaded, ...); it is tried again */
  hold?: string | null;
}

export class QueueError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const file = () => join(runsRoot(), 'queue.json');

function read(): QueueItem[] {
  try {
    const j = JSON.parse(readFileSync(file(), 'utf8')) as { items?: unknown };
    if (!Array.isArray(j.items)) return [];
    return j.items.filter((x): x is QueueItem => !!x && typeof x === 'object' && QUEUE_ID_RE.test((x as QueueItem).id) && typeof (x as QueueItem).params?.task === 'string');
  } catch {
    return [];
  }
}

function write(items: QueueItem[]): void {
  if (!existsSync(runsRoot())) mkdirSync(runsRoot(), { recursive: true });
  const tmp = file() + '.tmp';
  writeFileSync(tmp, JSON.stringify({ version: 1, items }, null, 2));
  renameSync(tmp, file());
}

export function listQueue(): QueueItem[] {
  return read();
}

export function enqueue(params: RunParams, cloudAck = false): { item: QueueItem; position: number } {
  const items = read();
  if (items.length >= MAX_QUEUE) throw new QueueError(409, `the queue is full (${MAX_QUEUE} runs)`);
  const item: QueueItem = { id: 'q' + randomBytes(4).toString('hex'), addedAt: new Date().toISOString(), params, ...(cloudAck ? { cloudAck: true } : {}) };
  items.push(item);
  write(items);
  return { item, position: items.length };
}

export function removeQueued(id: string): boolean {
  const items = read();
  const next = items.filter((x) => x.id !== id);
  if (next.length === items.length) return false;
  write(next);
  return true;
}

export function headOfQueue(): QueueItem | null {
  return read()[0] ?? null;
}

/** Records why the first item could not start (or clears it). */
export function holdHead(id: string, why: string | null): void {
  const items = read();
  if (!items.length || items[0].id !== id || (items[0].hold ?? null) === why) return;
  items[0] = { ...items[0], hold: why };
  write(items);
}
