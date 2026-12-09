// Managed-mode companions with fake docker/lms runners and a fake LLM + search endpoint (nothing real is called).
import { test, after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-svc-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '1';
process.env.WOA_MANAGED = '1';
process.env.WOA_SEARXNG_URL = 'http://127.0.0.1:9';
delete process.env.WOA_MODEL;
delete process.env.WOA_MOCK;
delete process.env.WOA_SEARCH;

const lms = await import('../src/engine/lms.ts');
const svc = await import('../src/engine/services.ts');
const srv = await import('../src/server.ts');
const { parseConfig, loadConfigFile, parseAgentNames, namedAgents } = await import('../src/engine/config.ts');
const { AGENTS } = await import('../src/engine/types.ts');

// ---- fakes ----
const log: string[] = [];
let llmUp = false; // is the LM Studio server answering
let loaded: string[] = [];
let lmsMissing = false;
let lmsServerStartFails = false;
let container: 'running' | 'stopped' | 'missing' | 'no-docker' | 'daemon-down' = 'running';

const llm = http.createServer((_q, r) => {
  if (!llmUp) return r.destroy();
  r.writeHead(200, { 'content-type': 'application/json' });
  r.end(JSON.stringify({ data: [] }));
});
const MODELS = [{ type: 'llm', modelKey: 'qwen-x', displayName: 'Qwen X', sizeBytes: 1 }];

before(async () => {
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  process.env.WOA_LLM_URL = `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`;
});
after(() => {
  lms.setLmsRunner();
  svc.setDockerRunner();
  svc.setSearchProbe();
  llm.close();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  log.length = 0;
  llmUp = false;
  loaded = [];
  lmsMissing = false;
  lmsServerStartFails = false;
  container = 'running';
  delete process.env.WOA_MODEL;
  lms.resetModelState();
  svc.resetServices();
  svc.setServicesPollMs(5);
  svc.setSearchProbe(async () => true);
  svc.setAppOpener(async () => false);
  svc.setDockerWaitMs(200);
  delete process.env.WOA_SEARCH;
  svc.setDockerRunner(async (args) => {
    log.push('docker ' + args.join(' '));
    if (container === 'no-docker') throw Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' });
    if (container === 'daemon-down') throw Object.assign(new Error('x'), { stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock' });
    if (container === 'missing') throw Object.assign(new Error('x'), { stderr: 'Error: No such object: woa-searxng' });
    if (args[0] === 'inspect') return { stdout: container === 'running' ? 'true\n' : 'false\n', stderr: '' };
    if (args[0] === 'start') {
      container = 'running';
      return { stdout: '', stderr: '' };
    }
    if (args[0] === 'stop') {
      container = 'stopped';
      return { stdout: '', stderr: '' };
    }
    throw new Error('unexpected docker ' + args.join(' '));
  });
  lms.setLmsRunner(async (args) => {
    log.push('lms ' + args.join(' '));
    if (lmsMissing) throw Object.assign(new Error('spawn lms ENOENT'), { code: 'ENOENT' });
    const [cmd] = args;
    if (cmd === 'ps') return { stdout: JSON.stringify(loaded.map((k) => ({ type: 'llm', modelKey: k, sizeBytes: 5 }))), stderr: '' };
    if (cmd === 'ls') return { stdout: JSON.stringify(MODELS), stderr: '' };
    if (cmd === 'load') {
      loaded = [args[1]];
      return { stdout: '', stderr: '' };
    }
    if (cmd === 'unload') {
      loaded = args[1] ? loaded.filter((k) => k !== args[1]) : [];
      return { stdout: '', stderr: '' };
    }
    if (cmd === 'server' && args[1] === 'start') {
      if (lmsServerStartFails) throw Object.assign(new Error('x'), { stderr: 'boom' });
      llmUp = true;
      return { stdout: '', stderr: '' };
    }
    if (cmd === 'server' && args[1] === 'stop') {
      llmUp = false;
      return { stdout: '', stderr: '' };
    }
    throw new Error('unexpected lms ' + args.join(' '));
  });
});

const sequence = () => log.filter((l) => !/^lms (ps|ls)/.test(l) && !l.startsWith('docker inspect'));

test('start sequence: container, then LM Studio server, then the model (32768 ctx, gpu max)', async () => {
  container = 'stopped';
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices();
  assert.deepEqual(sequence(), ['docker start woa-searxng', 'lms server start', 'lms load qwen-x --context-length 32768 --gpu max --parallel 4 -y']);
  const s = svc.servicesSnapshot();
  assert.equal(s.phase, 'ready');
  assert.equal(s.search.provider, 'searxng');
  assert.equal(s.search.state, 'ready');
  assert.equal(s.search.startedByUs, true);
  assert.equal(s.lmStudio.startedByUs, true);
  assert.equal(s.model.state, 'ready');
  assert.equal(s.model.startedByUs, true);
});

test('soft failures: no docker, daemon down, missing container fall back to DuckDuckGo and the rest still starts', async () => {
  for (const c of ['no-docker', 'daemon-down', 'missing'] as const) {
    log.length = 0;
    llmUp = false;
    loaded = [];
    lms.resetModelState();
    svc.resetServices();
    container = c;
    process.env.WOA_MODEL = 'qwen-x';
    await svc.startServices();
    const s = svc.servicesSnapshot();
    assert.equal(s.search.provider, 'ddg', c);
    assert.equal(s.search.state, 'unavailable', c);
    assert.match(s.search.detail, /DuckDuckGo/, c);
    assert.ok(!log.some((l) => l === 'docker start woa-searxng' || l === 'docker stop woa-searxng'), c);
    assert.equal(s.model.state, 'ready', c);
    assert.equal(svc.searchProvider(), 'ddg');
  }
  svc.resetServices();
  container = 'missing';
  await svc.startServices();
  assert.match(svc.servicesSnapshot().search.detail, /does not exist/);
});

test('daemon down: tries OrbStack once, waits, then continues with the container', async () => {
  container = 'daemon-down';
  const opened: string[] = [];
  svc.setAppOpener(async (app) => {
    opened.push(app);
    setTimeout(() => (container = 'running'), 30); // the engine comes up
    return true;
  });
  await svc.startServices();
  assert.deepEqual(opened, ['OrbStack']);
  assert.equal(svc.servicesSnapshot().search.provider, 'searxng');
  // opened but never comes up: falls back
  svc.resetServices();
  container = 'daemon-down';
  svc.setAppOpener(async () => true);
  await svc.startServices();
  assert.equal(svc.servicesSnapshot().search.provider, 'ddg');
  assert.match(svc.servicesSnapshot().search.detail, /Docker is not running/);
});

test('WOA_SEARCH=ddg never touches Docker', async () => {
  process.env.WOA_SEARCH = 'ddg';
  await svc.startServices();
  assert.ok(!log.some((l) => l.startsWith('docker')));
  assert.equal(svc.servicesSnapshot().search.provider, 'ddg');
  assert.equal(svc.servicesSnapshot().search.state, 'off');
});

test('lms missing: model unavailable with a reason, search unaffected', async () => {
  lmsMissing = true;
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices();
  const s = svc.servicesSnapshot();
  assert.equal(s.model.state, 'unavailable');
  assert.match(s.model.detail, /lms/);
  assert.equal(s.search.provider, 'searxng');
  assert.equal(s.lmStudio.startedByUs, false);
  await svc.stopServices(); // nothing of ours to undo
  assert.ok(!log.some((l) => l.startsWith('lms unload') || l === 'lms server stop'));
});

test('lms server start failure is soft', async () => {
  lmsServerStartFails = true;
  await svc.startServices();
  const s = svc.servicesSnapshot();
  assert.equal(s.model.state, 'unavailable');
  assert.match(s.model.detail, /boom/);
  assert.equal(s.lmStudio.startedByUs, false);
  assert.equal(s.phase, 'ready');
});

test('no WOA_MODEL: nothing is loaded for the user; an already loaded model is reported ready', async () => {
  await svc.startServices();
  assert.ok(!log.some((l) => l.startsWith('lms load')));
  assert.equal(svc.servicesSnapshot().model.state, 'off');
  svc.resetServices();
  loaded = ['other'];
  llmUp = true;
  await svc.startServices();
  assert.equal(svc.servicesSnapshot().model.state, 'ready');
});

test('only stop what we started: everything pre-existing is left alone', async () => {
  container = 'running';
  llmUp = true;
  loaded = ['qwen-x'];
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices();
  const s = svc.servicesSnapshot();
  assert.deepEqual([s.search.startedByUs, s.lmStudio.startedByUs, s.model.startedByUs], [false, false, false]);
  await svc.stopServices();
  assert.ok(!log.some((l) => l === 'docker stop woa-searxng' || l.startsWith('lms unload') || l === 'lms server stop'), log.join('\n'));
  assert.deepEqual(loaded, ['qwen-x']);
  assert.equal(container, 'running');
  assert.equal(svc.searchProvider(), 'ddg'); // back to the safe default
});

test('stop undoes our own work in order: unload our model, stop our server, stop our container', async () => {
  container = 'stopped';
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices();
  log.length = 0;
  await svc.stopServices();
  assert.deepEqual(log, ['lms unload qwen-x', 'lms server stop', 'docker stop woa-searxng']);
  assert.equal(svc.servicesSnapshot().phase, 'stopped');
});

test('a server we started but a model that was already loaded: server stops, model stays', async () => {
  loaded = ['qwen-x'];
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices(); // lms server start only
  log.length = 0;
  await svc.stopServices();
  assert.deepEqual(log, ['lms server stop']);
  assert.deepEqual(loaded, ['qwen-x']);
});

test('provider switch: runtime choice wins over WOA_SEARCH and can be released', () => {
  svc.resetServices();
  assert.equal(svc.searchProvider(), 'ddg');
  process.env.WOA_SEARCH = 'searxng';
  assert.equal(svc.searchProvider(), 'searxng');
  svc.setSearchProvider('ddg');
  assert.equal(svc.searchProvider(), 'ddg');
  svc.setSearchProvider(null);
  assert.equal(svc.searchProvider(), 'searxng');
  delete process.env.WOA_SEARCH;
});

test('search never gets switched before the container answers; falls back when it does not', async () => {
  svc.setSearchProbe(async () => false);
  const t = Date.now();
  // shorten the 30 s deadline by faking the clock-free path: probe is false, so run it with a patched Date
  const realNow = Date.now;
  let calls = 0;
  Date.now = () => realNow() + (calls++ > 3 ? 60_000 : 0);
  try {
    await svc.startServices();
  } finally {
    Date.now = realNow;
  }
  assert.ok(Date.now() - t < 5000);
  const s = svc.servicesSnapshot();
  assert.equal(s.search.provider, 'ddg');
  assert.match(s.search.detail, /does not answer/);
});

// ---- HTTP: /api/services and /api/shutdown ----
let server: http.Server;
let base = '';
let exited = 0;
before(async () => {
  server = await srv.startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  srv.setExitHandler(() => void exited++);
  srv.setShutdownRunWaitMs(5000);
});
after(() => {
  srv.setExitHandler();
  server.closeAllConnections();
  server.close();
});
const call = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, json: () => JSON.parse(text) };
};

test('GET /api/services exposes the state; wrong method is 405', async () => {
  process.env.WOA_MODEL = 'qwen-x';
  container = 'stopped';
  await svc.startServices();
  const r = await call('/api/services');
  assert.equal(r.status, 200);
  const j = r.json();
  assert.equal(j.managed, true);
  assert.equal(j.search.provider, 'searxng');
  assert.equal(j.search.startedByUs, true);
  assert.equal(j.model.startedByUs, true);
  assert.equal(j.lmStudio.startedByUs, true);
  assert.equal((await call('/api/services', { method: 'POST' })).status, 405);
  assert.equal((await call('/api/config')).json().search, 'searxng');
});

test('/api/shutdown: GET is 405, foreign Origin is 403, nothing is stopped by either', async () => {
  srv.resetShutdown();
  exited = 0;
  assert.equal((await call('/api/shutdown')).status, 405);
  assert.equal((await call('/api/shutdown', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('/api/shutdown', { method: 'POST', headers: { origin: 'http://localhost:9999' } })).status, 403);
  assert.equal((await call('/api/shutdown', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(exited, 0);
  assert.ok(!log.some((l) => l.startsWith('lms unload') || l === 'docker stop woa-searxng'));
});

test('/api/shutdown stops the active run, undoes our services, then exits', async () => {
  srv.resetShutdown();
  svc.resetServices();
  exited = 0;
  container = 'stopped';
  loaded = [];
  llmUp = false;
  process.env.WOA_MODEL = 'qwen-x';
  await svc.startServices();
  const run = await call('/api/runs', { method: 'POST', body: JSON.stringify({ task: 'x', mock: true, maxRounds: 3 }) });
  assert.equal(run.status, 201);
  const id = run.json().id;
  log.length = 0;
  const host = new URL(base).host;
  const r = await call('/api/shutdown', { method: 'POST', headers: { origin: 'http://' + host } });
  assert.equal(r.status, 202);
  for (let i = 0; i < 100 && !exited; i++) await new Promise((x) => setTimeout(x, 50));
  assert.equal(exited, 1);
  const fin = (await call('/api/runs/' + id)).json();
  assert.equal(fin.status, 'finished');
  assert.equal(fin.reason, 'stopped');
  assert.deepEqual(log, ['lms unload qwen-x', 'lms server stop', 'docker stop woa-searxng']);
  // a second call does not repeat anything
  await call('/api/shutdown', { method: 'POST' });
  await new Promise((x) => setTimeout(x, 50));
  assert.equal(exited, 1);
});

test('/api/shutdown without a managed session is refused', async () => {
  srv.resetShutdown();
  process.env.WOA_MANAGED = '0';
  try {
    assert.equal((await call('/api/shutdown', { method: 'POST' })).status, 409);
  } finally {
    process.env.WOA_MANAGED = '1';
  }
});

// ---- woa.config parser ----
test('parseConfig: KEY=VALUE lines only, comments, quotes, export, junk ignored', () => {
  const t = [
    '# comment',
    '',
    'WOA_MODEL=qwen3.6-35b-a3b',
    '  WOA_SEARCH = searxng  # trailing',
    'export WOA_SEARXNG_URL="http://127.0.0.1:8899"',
    "WOA_LLM_URL='http://x/v1'",
    'lowercase=ignored',
    'NOT A LINE',
    'BAD=$(touch /tmp/pwned)',
    '',
  ].join('\r\n');
  const p = parseConfig(t);
  assert.equal(p.WOA_MODEL, 'qwen3.6-35b-a3b');
  assert.equal(p.WOA_SEARCH, 'searxng');
  assert.equal(p.WOA_SEARXNG_URL, 'http://127.0.0.1:8899');
  assert.equal(p.WOA_LLM_URL, 'http://x/v1');
  assert.equal(p.lowercase, undefined);
  assert.equal(p.BAD, '$(touch /tmp/pwned)'); // kept as inert text, never executed
});

test('WOA_AGENT_NAMES: overrides display names only, unknown ids ignored, trimmed and capped', () => {
  assert.deepEqual(AGENTS.map((a) => a.name), ['Ada', 'Bruno', 'Sol', 'Edith', 'Nora', 'Jude']);
  assert.deepEqual(namedAgents(AGENTS, undefined), AGENTS);
  assert.deepEqual(namedAgents(AGENTS, ''), AGENTS);
  const long = 'x'.repeat(40);
  const out = namedAgents(AGENTS, ` scout-a = Zoë ,skeptic=Mira,nobody=Ghost,judge=${long},reader=,junk,=x`);
  assert.deepEqual(out.map((a) => a.name), ['Zoë', 'Bruno', 'Mira', 'Edith', 'Nora', 'x'.repeat(24)]);
  assert.deepEqual(out.map((a) => a.id), AGENTS.map((a) => a.id));
  assert.deepEqual(out.map((a) => a.color), AGENTS.map((a) => a.color));
  assert.equal(parseAgentNames('nobody=Ghost').nobody, 'Ghost'); // filtered by namedAgents, not the parser
  assert.equal(AGENTS[0].name, 'Ada'); // the defaults are not mutated
  const f = join(dir, 'names.config');
  writeFileSync(f, 'WOA_AGENT_NAMES=scout-a=Zed,editor=Eve\n');
  const env: NodeJS.ProcessEnv = {};
  assert.deepEqual(loadConfigFile(f, env), ['WOA_AGENT_NAMES']);
  assert.equal(namedAgents(AGENTS, env.WOA_AGENT_NAMES)[3].name, 'Eve');
});

test('loadConfigFile: allowed keys only, existing env wins, missing file is fine', () => {
  const f = join(dir, 'woa.config');
  writeFileSync(f, 'WOA_MODEL=m1\nWOA_SEARCH=searxng\nPATH=/evil\nNODE_OPTIONS=--require x\n');
  const env: NodeJS.ProcessEnv = { WOA_SEARCH: 'ddg', PATH: '/usr/bin' };
  assert.deepEqual(loadConfigFile(f, env), ['WOA_MODEL']);
  assert.equal(env.WOA_MODEL, 'm1');
  assert.equal(env.WOA_SEARCH, 'ddg');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.deepEqual(loadConfigFile(join(dir, 'nope'), {}), []);
});
