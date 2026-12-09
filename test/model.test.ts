// Model control API with a fake lms runner (the real lms is never called).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-model-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '1';
delete process.env.WOA_MODEL;
delete process.env.WOA_MOCK;

const lms = await import('../src/engine/lms.ts');
const { startServer } = await import('../src/server.ts');

// state of the fake LM Studio
let loaded: string[] = [];
let missing = false;
let failLoad = false;
let gate: Promise<void> | null = null;
const calls: string[][] = [];
const MODELS = [
  { type: 'llm', modelKey: 'big-model', displayName: 'Big Model', sizeBytes: 100 },
  { type: 'llm', modelKey: 'small-model', displayName: 'Small Model', sizeBytes: 10 },
  { type: 'embedding', modelKey: 'embed-model', displayName: 'Embed', sizeBytes: 1 },
];
lms.setLmsRunner(async (args) => {
  calls.push(args);
  if (missing) throw Object.assign(new Error('spawn lms ENOENT'), { code: 'ENOENT' });
  const [cmd] = args;
  if (cmd === 'ps') return { stdout: JSON.stringify([...loaded.map((k) => ({ type: 'llm', modelKey: k, sizeBytes: 5 })), { type: 'embedding', modelKey: 'embed-model' }]), stderr: '' };
  if (cmd === 'ls') return { stdout: '\u001b[2K' + JSON.stringify(MODELS), stderr: '' };
  if (cmd === 'load') {
    if (gate) await gate;
    if (failLoad) throw Object.assign(new Error('x'), { stderr: '\u001b[31mLoading... 40%\rLoading... 100%\rError: out of memory\u001b[0m\n' });
    loaded = [args[1]];
    return { stdout: '', stderr: '' };
  }
  if (cmd === 'unload') {
    loaded = [];
    return { stdout: '', stderr: '' };
  }
  return { stdout: '', stderr: '' };
});

// a tiny LLM endpoint so serverRunning is true
const llm = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ id: 'phonon-not-loaded' }] }));
});
let server: http.Server;
let base = '';
before(async () => {
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  process.env.WOA_LLM_URL = `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`;
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  lms.setLmsRunner();
  server.closeAllConnections();
  server.close();
  llm.close();
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, json: () => JSON.parse(text) };
};
const post = (path: string, body?: unknown) => api(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });

test('state: llm-only lists, selected rules, /api/config follows selected', async () => {
  lms.resetModelState();
  loaded = [];
  let s = (await api('/api/model')).json();
  assert.equal(s.lmsAvailable, true);
  assert.equal(s.serverRunning, true);
  assert.equal(s.busy, false);
  assert.equal(s.selected, null); // never "first id from /models"
  assert.deepEqual(s.available.map((m: { key: string }) => m.key), ['big-model', 'small-model']);
  assert.deepEqual(s.available[0], { key: 'big-model', name: 'Big Model', sizeBytes: 100 });
  assert.deepEqual(s.loaded, []);
  assert.equal((await api('/api/config')).json().model, null);

  loaded = ['small-model']; // exactly one loaded LLM (embeddings ignored)
  s = (await api('/api/model')).json();
  assert.deepEqual(s.loaded, [{ key: 'small-model', sizeBytes: 5 }]);
  assert.equal(s.selected, 'small-model');
  assert.equal((await api('/api/config')).json().model, 'small-model');

  loaded = ['small-model', 'big-model'];
  assert.equal((await api('/api/model')).json().selected, null); // ambiguous
  process.env.WOA_MODEL = 'big-model';
  assert.equal((await api('/api/model')).json().selected, 'big-model');
  delete process.env.WOA_MODEL;
});

test('runs: 409 "no model loaded" when nothing is loaded; mock runs never need one', async () => {
  lms.resetModelState();
  loaded = [];
  const r = await post('/api/runs', { task: 'x' });
  assert.equal(r.status, 409);
  assert.equal(r.json().error, 'no model loaded');
  const m = await post('/api/runs', { task: 'x', mock: true, maxRounds: 1 });
  assert.equal(m.status, 201);
  assert.equal((await post(`/api/runs/${m.json().id}/stop`)).status, 200);
  for (let i = 0; i < 200 && (await api('/api/runs/' + m.json().id)).json().status !== 'finished'; i++) await new Promise((r) => setTimeout(r, 25));
});

test('load: validates the key, passes fixed args, remembers selection, starts nothing it does not need', async () => {
  lms.resetModelState();
  loaded = [];
  calls.length = 0;
  assert.equal((await post('/api/model/load', { model: 'embed-model' })).status, 400); // embeddings are not available
  assert.equal((await post('/api/model/load', { model: 'nope; rm -rf /' })).status, 400);
  assert.equal((await post('/api/model/load', {})).status, 400);
  assert.ok(!calls.some((c) => c[0] === 'load'));

  const ok = await post('/api/model/load', { model: 'big-model', contextLength: 999999 });
  assert.equal(ok.status, 200);
  const load = calls.find((c) => c[0] === 'load')!;
  assert.deepEqual(load, ['load', 'big-model', '--context-length', '131072', '--gpu', 'max', '--parallel', '4', '-y']); // clamped
  assert.ok(!calls.some((c) => c[0] === 'server')); // server already reachable
  const s = ok.json();
  assert.equal(s.selected, 'big-model');
  assert.deepEqual(s.loaded.map((m: { key: string }) => m.key), ['big-model']);
  assert.equal(s.busy, false);
  assert.equal((await api('/api/config')).json().model, 'big-model');

  await post('/api/model/load', { model: 'small-model' });
  assert.deepEqual(calls.filter((c) => c[0] === 'load').at(-1), ['load', 'small-model', '--context-length', '32768', '--gpu', 'max', '--parallel', '4', '-y']);
});

test('load failure -> 502 with a short clean message; server keeps working', async () => {
  lms.resetModelState();
  failLoad = true;
  const r = await post('/api/model/load', { model: 'big-model' });
  failLoad = false;
  assert.equal(r.status, 502);
  const msg = r.json().error as string;
  assert.match(msg, /out of memory/);
  assert.ok(!msg.includes('\u001b') && !msg.includes('\r') && msg.length < 200);
  assert.equal((await api('/api/model')).status, 200);
});

test('busy: a second load/unload during a load returns 409', async () => {
  lms.resetModelState();
  let release!: () => void;
  gate = new Promise<void>((r) => (release = r));
  const first = post('/api/model/load', { model: 'big-model' });
  for (let i = 0; i < 100 && !(await api('/api/model')).json().busy; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await api('/api/model')).json().busy, true);
  assert.equal((await post('/api/model/load', { model: 'small-model' })).status, 409);
  assert.equal((await post('/api/model/unload')).status, 409);
  gate = null;
  release();
  assert.equal((await first).status, 200);
  assert.equal((await api('/api/model')).json().busy, false);
});

test('unload: frees everything, clears selection; 409 while a run is active', async () => {
  lms.resetModelState();
  await post('/api/model/load', { model: 'big-model' });
  const m = await post('/api/runs', { task: 'x', mock: true });
  assert.equal(m.status, 201);
  assert.equal((await post('/api/model/unload')).status, 409);
  await post(`/api/runs/${m.json().id}/stop`);
  for (let i = 0; i < 200 && (await api('/api/runs/' + m.json().id)).json().status !== 'finished'; i++) await new Promise((r) => setTimeout(r, 25));
  calls.length = 0;
  const r = await post('/api/model/unload');
  assert.equal(r.status, 200);
  assert.deepEqual(calls.find((c) => c[0] === 'unload'), ['unload', '--all']);
  assert.deepEqual(r.json().loaded, []);
  assert.equal(r.json().selected, null);
});

test('lms missing: lmsAvailable false, 501 for load/unload, state still answers', async () => {
  lms.resetModelState();
  missing = true;
  const s = (await api('/api/model')).json();
  assert.equal(s.lmsAvailable, false);
  assert.deepEqual(s.available, []);
  assert.deepEqual(s.loaded, []);
  assert.equal((await post('/api/model/load', { model: 'big-model' })).status, 501);
  assert.equal((await post('/api/model/unload')).status, 501);
  missing = false;
});

test('cleanOutput strips ANSI and progress redraws', () => {
  assert.equal(lms.cleanOutput('\u001b[32mLoading 10%\u001b[0m\rLoading 100%\n\u001b[2Kdone'), 'Loading 100%\ndone');
});
