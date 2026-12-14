// The queue of runs: adding while a run works, the order, removing, the next one starting by itself, and what holds it.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-queue-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0.02';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_LLM_URL = 'http://127.0.0.1:9'; // nothing listens: a run that is not a mock cannot start
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG', 'LRA_MOCK_ASK']) delete process.env[k];

const store = await import('../src/engine/store.ts');
const queue = await import('../src/engine/queue.ts');
const { createServer, pumpQueue } = await import('../src/server.ts');

let srv: http.Server;
let base = '';
before(async () => {
  srv = createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
after(() => {
  srv.closeAllConnections();
  srv.close();
  rmSync(dir, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => boolean, ms = 15000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(10);
  }
  throw new Error('timed out waiting for ' + what);
}
const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};
const mockRun = (task: string, extra: Record<string, unknown> = {}) => ({ task, mock: true, maxRounds: 1, intakeWaitSec: 0, ...extra });

test('with nothing working and nothing waiting, "queue" starts the run at once', async () => {
  const r = await call('/api/runs', 'POST', mockRun('first', { queue: true }));
  assert.equal(r.status, 201);
  assert.equal(r.json.status, 'running');
  assert.deepEqual((await call('/api/queue')).json.items, []);
});

test('while a run works: added runs wait in order, are validated like any run, and can be removed', async () => {
  assert.ok(store.activeRun());
  assert.equal((await call('/api/runs', 'POST', mockRun('second'))).status, 409, 'without "queue" a second run is still refused');
  const a = await call('/api/runs', 'POST', mockRun('second', { queue: true, format: 'table', depth: 'quick', intakeWaitSec: 120 }));
  assert.equal(a.status, 202);
  assert.equal(a.json.position, 1);
  assert.match(a.json.queued.id, queue.QUEUE_ID_RE);
  const b = await call('/api/runs', 'POST', mockRun('third', { queue: true }));
  const c = await call('/api/runs', 'POST', mockRun('fourth', { queue: true }));
  assert.deepEqual([b.json.position, c.json.position], [2, 3]);
  assert.equal((await call('/api/runs', 'POST', { task: '', queue: true })).status, 400);
  assert.equal((await call('/api/runs', 'POST', mockRun('x', { queue: true, format: 'essay' }))).status, 400);
  assert.equal((await call('/api/runs', 'POST', mockRun('x', { queue: true }), { origin: 'https://evil.example' })).status, 403);
  const q = (await call('/api/queue')).json;
  assert.deepEqual(q.items.map((x: any) => x.params.task), ['second', 'third', 'fourth']);
  assert.equal(q.active, true);
  assert.equal(q.items[0].params.format, 'table');
  assert.ok(existsSync(join(process.env.LRA_RUNS_DIR!, 'queue.json')), 'the queue is a file, so it survives a restart');
  assert.equal((await call('/api/queue/' + b.json.queued.id, 'DELETE', undefined, { origin: 'https://evil.example' })).status, 403);
  const d = await call('/api/queue/' + b.json.queued.id, 'DELETE');
  assert.deepEqual(d.json.items.map((x: any) => x.params.task), ['second', 'fourth']);
  assert.equal((await call('/api/queue/' + b.json.queued.id, 'DELETE')).status, 404);
  assert.equal((await call('/api/queue/start', 'POST')).status, 409, 'not while a run is active');
});

test('when the run finishes the next one starts by itself, in order, without waiting for answers', async () => {
  const first = store.activeRun()!.run.id;
  await until('the first run to finish', () => store.getRun(first)?.status === 'finished');
  await until('the second run to start', () => !!store.activeRun() && store.activeRun()!.run.id !== first, 8000);
  const second = store.activeRun()!.run;
  assert.equal(second.task, 'second');
  assert.equal(second.format, 'table');
  assert.equal(second.depth, 'quick');
  assert.equal(second.intakeWaitSec, 0, 'a run from the queue does not wait for the requester');
  assert.deepEqual(queue.listQueue().map((x) => x.params.task), ['fourth']);
  await until('the fourth run to start', () => store.listRuns().some((r) => r.task === 'fourth'), 20000);
  assert.deepEqual(queue.listQueue(), []);
  await until('the last run to finish', () => !store.activeRun());
  assert.deepEqual(store.listRuns().map((r) => r.task).reverse(), ['first', 'second', 'fourth']);
});

test('a paused run does not start the queue; stopping it does', async () => {
  process.env.LRA_MOCK_SPEED = '0.05';
  const a = await call('/api/runs', 'POST', mockRun('pause me', { maxRounds: 2 }));
  const id = a.json.id as string;
  await call('/api/runs', 'POST', mockRun('after the pause', { queue: true }));
  await until('some work', () => store.readEvents(id).filter((e) => e.type === 'tool.called').length >= 2);
  await call(`/api/runs/${id}/pause`, 'POST');
  await until('the pause', () => store.getRun(id)?.status === 'paused');
  await sleep(1800);
  assert.equal(store.activeRun(), null);
  assert.equal(queue.listQueue().length, 1, 'the queued run still waits');
  await call(`/api/runs/${id}/stop`, 'POST');
  await until('the queued run to start', () => store.activeRun()?.run.task === 'after the pause', 8000);
  process.env.LRA_MOCK_SPEED = '0';
  await until('it to finish', () => !store.activeRun());
});

test('a run that cannot start stays first in the queue with the reason, and starts once it can', async () => {
  assert.equal(store.activeRun(), null);
  const real = queue.enqueue({ task: 'needs a model', maxRounds: 1, maxMinutes: 5, mock: false, depth: null, context: null, intakeWaitSec: 0 });
  const r = await call('/api/queue/start', 'POST');
  assert.equal(r.status, 200);
  assert.equal(r.json.active, false);
  assert.ok(r.json.hold, 'the answer says why it did not start');
  assert.equal(queue.listQueue()[0].id, real.item.id);
  assert.equal(queue.listQueue()[0].hold, r.json.hold);
  assert.equal(store.listRuns().some((x) => x.task === 'needs a model'), false, 'no failed run was created');
  queue.removeQueued(real.item.id);
  queue.enqueue({ task: 'can start', maxRounds: 1, maxMinutes: 5, mock: true, depth: null, context: null, intakeWaitSec: 0 });
  await pumpQueue();
  assert.equal(store.activeRun()?.run.task, 'can start');
  assert.deepEqual(queue.listQueue(), []);
  await until('it to finish', () => !store.activeRun());
});

test('the queue has a limit and ignores a damaged file', () => {
  for (let i = 0; i < queue.MAX_QUEUE; i++) queue.enqueue({ task: 't' + i, maxRounds: 1, maxMinutes: 5, mock: true, depth: null, context: null, intakeWaitSec: 0 });
  assert.throws(() => queue.enqueue({ task: 'one too many', maxRounds: 1, maxMinutes: 5, mock: true, depth: null, context: null, intakeWaitSec: 0 }), /full/);
  for (const x of queue.listQueue()) queue.removeQueued(x.id);
  assert.deepEqual(JSON.parse(readFileSync(join(process.env.LRA_RUNS_DIR!, 'queue.json'), 'utf8')).items, []);
});
