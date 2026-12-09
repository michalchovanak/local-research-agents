// Hardware detection, recommendation logic and the download API (all external tools are stubbed).
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-rec-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '1';
delete process.env.WOA_MODEL;
delete process.env.WOA_MOCK;

const lms = await import('../src/engine/lms.ts');
const hwm = await import('../src/engine/hardware.ts');
const { recommend, fitOf, installedFit } = await import('../src/engine/recommend.ts');
const { CATALOG, MODELS, TIERS } = await import('../src/engine/model-catalog.ts');
const dl = await import('../src/engine/download.ts');
const { startServer } = await import('../src/server.ts');
const store = await import('../src/engine/store.ts');
type Hardware = import('../src/engine/hardware.ts').Hardware;

const mac = (gb: number): Hardware => ({ platform: 'darwin', arch: 'arm64', chip: 'Apple M5 Pro', appleSilicon: true, totalMemGb: gb, perfCores: 6, cores: 18, gpu: null, memoryKind: 'unified' });

test('catalogue: unique ids, tiers refer to real models, only the one measured entry has a speed', () => {
  assert.equal(new Set(MODELS.map((m) => m.id)).size, MODELS.length);
  for (const t of TIERS) for (const id of [t.recommended, t.alternative]) if (id) assert.ok(MODELS.some((m) => m.id === id), id);
  assert.deepEqual(MODELS.filter((m) => m.measured).map((m) => m.id), ['qwen3.6-35b-a3b']);
  for (const m of MODELS) assert.match(m.identifier, /^[a-z0-9-]+\/[a-z0-9._-]+$/);
});

test('recommend: every tier gets a model that fits in 70% of memory, never more', () => {
  const expect: Record<number, string> = { 8: 'qwen3.5-2b', 16: 'qwen3.5-9b', 24: 'gemma-4-12b', 32: 'gemma-4-26b-a4b', 48: 'qwen3.6-35b-a3b', 64: 'qwen3.6-35b-a3b', 96: 'qwen3.6-35b-a3b', 128: 'qwen3.6-35b-a3b' };
  for (const [gb, id] of Object.entries(expect)) {
    const r = recommend(mac(Number(gb)), CATALOG);
    assert.equal(r.tooSmall, false, gb);
    assert.equal(r.recommended!.model.id, id, gb);
    assert.ok(r.recommended!.model.memoryGb <= Number(gb) * 0.7, gb);
    if (r.alternative) assert.ok(r.alternative.model.memoryGb <= Number(gb) * 0.7, gb);
    assert.equal(r.recommended!.installed, false);
  }
});

test('recommend: in-between memory falls to the tier below; a 16 GB Mac reporting 15.9 still gets the 16 tier', () => {
  assert.equal(recommend(mac(40), CATALOG).recommended!.model.id, 'gemma-4-26b-a4b');
  assert.equal(recommend(mac(15.9), CATALOG).recommended!.model.id, 'qwen3.5-9b');
});

test('recommend: below the smallest tier is plainly too small', () => {
  const r = recommend(mac(4), CATALOG);
  assert.equal(r.tooSmall, true);
  assert.equal(r.recommended, null);
  assert.match(r.reason, /too small/);
});

test('recommend: the measured model says so, unmeasured ones warn', () => {
  assert.ok(!recommend(mac(64), CATALOG).warnings.some((w) => /Not measured/.test(w)));
  assert.ok(recommend(mac(16), CATALOG).warnings.some((w) => /Not measured/.test(w)));
});

test('recommend: an installed catalogue model beats a download, but never one that does not fit', () => {
  const r = recommend(mac(32), CATALOG, [{ key: 'google/gemma-4-12b' }]);
  assert.equal(r.recommended!.model.id, 'gemma-4-26b-a4b');
  // 12B is under 60% of the tier pick (19 GB): not close enough, the better download stays recommended
  const r2 = recommend(mac(64), CATALOG, [{ key: 'qwen3.6-27b' }]);
  assert.equal(r2.recommended!.model.id, 'qwen3.6-27b');
  assert.equal(r2.recommended!.installed, true);
  assert.equal(r2.recommended!.installedKey, 'qwen3.6-27b');
  assert.equal(r2.alternative!.model.id, 'qwen3.6-35b-a3b'); // the download is offered as the upgrade
  // installed but too big for this Mac: ignored
  const r3 = recommend(mac(32), CATALOG, [{ key: 'qwen/qwen3.6-35b-a3b' }]);
  assert.equal(r3.recommended!.model.id, 'gemma-4-26b-a4b');
  assert.equal(r3.recommended!.installed, false);
  // top pick installed under a publisher-prefixed key
  const r4 = recommend(mac(64), CATALOG, [{ key: 'qwen/qwen3.6-35b-a3b' }]);
  assert.equal(r4.recommended!.installed, true);
  assert.match(r4.reason, /already installed/);
});

test('recommend: no GPU on a non-Mac warns about CPU speed; GPU memory is what counts', () => {
  const pc: Hardware = { ...mac(64), platform: 'linux', arch: 'x64', chip: 'Intel', appleSilicon: false, memoryKind: 'system' };
  assert.ok(recommend(pc, CATALOG).warnings.some((w) => /CPU/.test(w)));
  const gpu: Hardware = { ...pc, memoryKind: 'gpu', gpu: { name: 'RTX', memoryGb: 12 } };
  assert.equal(recommend(gpu, CATALOG).recommended!.model.id, 'qwen3.5-4b'); // 12 GB of GPU memory, not the 64 GB of RAM
});

test('fit helpers', () => {
  assert.equal(fitOf(mac(64), 25), 'fits');
  assert.equal(fitOf(mac(32), 20), 'tight');
  assert.equal(fitOf(mac(16), 20), 'too-large');
  assert.equal(installedFit(mac(64), 0), null);
  assert.equal(installedFit(mac(8), 22 * 1024 ** 3), 'too-large');
});

test('detectHardware: sysctl values, fail-soft when probes break', async () => {
  hwm.setHardwareProbe(async (cmd, args) => {
    const k = args[args.length - 1];
    if (cmd === 'sysctl') return { 'machdep.cpu.brand_string': 'Apple M5 Pro\n', 'hw.memsize': '68719476736\n', 'hw.perflevel0.physicalcpu': '6\n' }[k] ?? '';
    throw new Error('no');
  });
  const h = await hwm.detectHardware();
  if (process.platform === 'darwin') {
    assert.equal(h.chip, 'Apple M5 Pro');
    assert.equal(h.totalMemGb, 64);
    assert.equal(h.perfCores, 6);
  }
  hwm.setHardwareProbe(async () => {
    throw new Error('nothing works');
  });
  const h2 = await hwm.detectHardware();
  assert.ok(h2.totalMemGb > 0 && h2.cores >= 1 && h2.chip.length > 0);
  hwm.setHardwareProbe();
  assert.equal(hwm.hardwareLine(mac(64)), 'Apple M5 Pro · 64 GB');
});

// ---- API ----
let server: import('node:http').Server;
let base = '';
let finish: (code: number | null) => void = () => {};
let emit: (s: string) => void = () => {};
let killed = false;
let spawned: string[][] = [];
lms.setLmsRunner(async (args) => {
  if (args[0] === 'ps') return { stdout: '[]', stderr: '' };
  if (args[0] === 'ls') return { stdout: JSON.stringify([{ type: 'llm', modelKey: 'qwen3.6-35b-a3b', displayName: 'Q', sizeBytes: 22.7 * 1024 ** 3 }, { type: 'llm', modelKey: 'huge', displayName: 'H', sizeBytes: 90 * 1024 ** 3 }]), stderr: '' };
  return { stdout: '', stderr: '' };
});
before(async () => {
  hwm.setHardwareProbe(async (cmd, args) => (cmd === 'sysctl' ? { 'machdep.cpu.brand_string': 'Apple M5 Pro', 'hw.memsize': '68719476736', 'hw.perflevel0.physicalcpu': '6' }[args[args.length - 1]] ?? '' : Promise.reject(new Error('x'))));
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  lms.setLmsRunner();
  dl.setDownloadSpawner();
  hwm.setHardwareProbe();
  dl.resetDownload();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  dl.resetDownload();
  killed = false;
  spawned = [];
  dl.setDownloadSpawner((args, onData) => {
    spawned.push(args);
    emit = onData;
    let res: (c: number | null) => void = () => {};
    const done = new Promise<number | null>((r) => (res = r));
    finish = res;
    return { done, kill: () => { killed = true; res(null); } };
  });
});
const call = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  return { status: r.status, body: (await r.json()) as any };
};
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => call(path, { method: 'POST', headers, body: body === undefined ? undefined : JSON.stringify(body) });
const settle = () => new Promise((r) => setTimeout(r, 20));

test('GET /api/hardware: hardware, recommendation, installed fit', { skip: process.platform !== 'darwin' }, async () => {
  const r = await call('/api/hardware');
  assert.equal(r.status, 200);
  assert.equal(r.body.line, 'Apple M5 Pro · 64 GB');
  assert.equal(r.body.recommendation.recommended.model.id, 'qwen3.6-35b-a3b');
  assert.equal(r.body.recommendation.recommended.installed, true);
  assert.equal(r.body.installedFit['qwen3.6-35b-a3b'], 'fits');
  assert.equal(r.body.installedFit.huge, 'too-large');
  assert.equal((await post('/api/hardware', {})).status, 405);
});

test('download: only catalogue ids, runs lms get with the catalogue identifier, progress, done', async () => {
  assert.equal((await post('/api/models/download', { id: 'qwen/evil; rm -rf' })).status, 400);
  assert.equal((await post('/api/models/download', { identifier: 'qwen/qwen3.5-4b' })).status, 400);
  assert.equal(spawned.length, 0);
  const r = await post('/api/models/download', { id: 'qwen3.5-4b' });
  assert.equal(r.status, 202);
  assert.deepEqual(spawned[0], ['get', 'qwen/qwen3.5-4b', '-y']);
  assert.equal((await post('/api/models/download', { id: 'qwen3.5-2b' })).status, 409);
  emit('\u001b[2KDownloading 12.5%\r');
  emit('Downloading 41.0%\r');
  let s = (await call('/api/models/download')).body;
  assert.equal(s.state, 'running');
  assert.equal(s.percent, 41);
  assert.equal(s.name, 'Qwen3.5 4B');
  finish(0);
  await settle();
  s = (await call('/api/models/download')).body;
  assert.equal(s.state, 'done');
  assert.equal(s.percent, 100);
});

test('download: failure carries the last line; cancel kills and reports cancelled', async () => {
  await post('/api/models/download', { id: 'qwen3.5-4b' });
  emit('Error: disk full\n');
  finish(1);
  await settle();
  let s = (await call('/api/models/download')).body;
  assert.equal(s.state, 'failed');
  assert.match(s.error, /disk full/);
  assert.equal((await post('/api/models/download/cancel')).status, 409);
  await post('/api/models/download', { id: 'qwen3.5-9b' });
  assert.equal((await post('/api/models/download/cancel')).status, 200);
  await settle();
  assert.equal(killed, true);
  s = (await call('/api/models/download')).body;
  assert.equal(s.state, 'cancelled');
});

test('download: lms missing reports failed; cross-origin refused; refused while a run is active', async () => {
  dl.setDownloadSpawner(() => ({ done: Promise.reject(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), kill() {} }));
  await post('/api/models/download', { id: 'qwen3.5-4b' });
  await settle();
  assert.match((await call('/api/models/download')).body.error, /not found/);
  assert.equal((await post('/api/models/download', { id: 'qwen3.5-4b' }, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await post('/api/models/download/cancel', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  const run = await post('/api/runs', { task: 'x', mock: true });
  assert.equal(run.status, 201);
  assert.equal((await post('/api/models/download', { id: 'qwen3.5-4b' })).status, 409);
  store.getHandle(run.body.id)?.requestStop();
  await new Promise((r) => setTimeout(r, 300));
});

test('parsePercent', () => {
  assert.equal(dl.parsePercent('a 3% b 44.5%'), 44.5);
  assert.equal(dl.parsePercent('nothing'), null);
  assert.equal(dl.parsePercent('150%'), null);
});
