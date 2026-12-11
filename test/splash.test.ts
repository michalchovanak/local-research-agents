// The local model server choice (LM Studio or Splash): the setting, the base URL, model state, run start and the 409s.
// Splash is a FAKE http server on a random port started here; the real Splash (port 8000) and the real lms are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-splash-'));
process.env.LRA_CONFIG = join(dir, 'lra.config');
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_KEYS_FILE = join(dir, 'cfg', 'keys.json');
process.env.LRA_KEYSTORE = 'file';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
for (const k of ['LRA_LLM_URL', 'LRA_LOCAL_SERVER', 'SPLASH_PORT', 'LRA_MODEL', 'LRA_MOCK', 'LRA_MANAGED', 'LRA_PROVIDER']) delete process.env[k];

const lms = await import('../src/engine/lms.ts');
const ls = await import('../src/engine/local-server.ts');
const st = await import('../src/engine/settings.ts');
const cfg = await import('../src/engine/config.ts');
const { llmUrl, chat } = await import('../src/engine/llm.ts');
const { baseUrl } = await import('../src/engine/providers.ts');
const { startServer } = await import('../src/server.ts');

// anything that would call `lms` is a failure in Splash mode
const lmsCalls: string[][] = [];
lms.setLmsRunner(async (args) => {
  lmsCalls.push(args);
  throw Object.assign(new Error('lms must not be called'), { code: 'ENOENT' });
});

// ---- fake Splash
let models: string[] = ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M'];
const seen: { url: string; body?: Record<string, unknown> }[] = [];
const hang = new Set<http.ServerResponse>();
const splash = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const entry: { url: string; body?: Record<string, unknown> } = { url: req.url ?? '' };
    if (body) entry.body = JSON.parse(body);
    seen.push(entry);
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
    }
    if (req.url === '/v1/chat/completions') {
      if (entry.body && entry.body.hangs) return void hang.add(res); // never answered: a run that has started waits here
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ choices: [{ message: { content: '<think>hm</think>hello' } }], usage: { prompt_tokens: 3, completion_tokens: 2 } }));
    }
    res.writeHead(404).end();
  });
});
let splashPort = 0;
let server: http.Server;
let base = '';
const mainHangs = { on: false };
// make the run's own chat calls hang (the request body of a run does not say "hangs"), so no search or network is ever reached
const origEmit = splash.emit.bind(splash);
splash.emit = ((ev: string, ...a: unknown[]) => {
  if (ev === 'request' && mainHangs.on) {
    const [req, res] = a as [http.IncomingMessage, http.ServerResponse];
    if (req.url === '/v1/chat/completions') {
      seen.push({ url: req.url });
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => { try { seen[seen.length - 1].body = JSON.parse(b); } catch { /* ignore */ } });
      hang.add(res);
      return true;
    }
  }
  return origEmit(ev, ...a);
}) as typeof splash.emit;

before(async () => {
  await new Promise<void>((r) => splash.listen(0, '127.0.0.1', r));
  splashPort = (splash.address() as { port: number }).port;
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  lms.setLmsRunner();
  for (const r of hang) r.destroy();
  server.closeAllConnections();
  server.close();
  splash.closeAllConnections();
  splash.close();
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, json: () => JSON.parse(text) };
};
const post = (path: string, body?: unknown) => api(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const useSplash = () => {
  process.env.LRA_LOCAL_SERVER = 'splash';
  process.env.SPLASH_PORT = String(splashPort);
  delete process.env.LRA_LLM_URL;
};
const useLmStudio = () => {
  delete process.env.LRA_LOCAL_SERVER;
  delete process.env.SPLASH_PORT;
  delete process.env.LRA_LLM_URL;
};

// ---------------------------------------------------------------- base URL

test('base URL: LM Studio by default, Splash on SPLASH_PORT or 8000, LRA_LLM_URL always wins', () => {
  assert.equal(ls.localBaseUrl({}), 'http://localhost:1234/v1');
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'lmstudio' }), 'http://localhost:1234/v1');
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'splash' }), 'http://localhost:8000/v1');
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'splash', SPLASH_PORT: '8123' }), 'http://localhost:8123/v1');
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'splash', SPLASH_PORT: 'abc' }), 'http://localhost:8000/v1');
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'splash', SPLASH_PORT: '99999' }), 'http://localhost:8000/v1');
  assert.equal(ls.localBaseUrl({ SPLASH_PORT: '8123' }), 'http://localhost:1234/v1'); // the port only matters for Splash
  assert.equal(ls.localBaseUrl({ LRA_LOCAL_SERVER: 'splash', LRA_LLM_URL: 'http://10.0.0.5:9/v1/' }), 'http://10.0.0.5:9/v1');
  assert.equal(ls.localBaseUrl({ LRA_LLM_URL: 'http://10.0.0.5:9/v1' }), 'http://10.0.0.5:9/v1');
  assert.equal(ls.localServer({ LRA_LOCAL_SERVER: ' SPLASH ' }), 'splash');
  assert.equal(ls.localServer({ LRA_LOCAL_SERVER: 'nonsense' }), 'lmstudio');
});

test('llm.ts and providers.ts use the same base URL', () => {
  useSplash();
  assert.equal(llmUrl(), `http://localhost:${splashPort}/v1`);
  assert.equal(baseUrl('local'), llmUrl());
  useLmStudio();
  assert.equal(llmUrl(), 'http://localhost:1234/v1');
  assert.equal(baseUrl('local'), 'http://localhost:1234/v1');
  process.env.LRA_LLM_URL = 'http://127.0.0.1:5/v1/';
  assert.equal(baseUrl('local'), 'http://127.0.0.1:5/v1');
  assert.equal(llmUrl(), 'http://127.0.0.1:5/v1');
  delete process.env.LRA_LLM_URL;
});

// ---------------------------------------------------------------- the setting

const ctxOf = (env: NodeJS.ProcessEnv = {}, name = 'a.config') => ({ path: join(dir, name), env, supplied: new Set<string>() });

test('setting: whitelisted, default lmstudio, validated, written and removed in the file', () => {
  assert.ok(cfg.CONFIG_KEYS.includes('LRA_LOCAL_SERVER' as never));
  assert.ok(st.SETTING_KEYS.includes('LRA_LOCAL_SERVER'));
  const ctx = ctxOf();
  let s = st.readSettings(ctx).settings.LRA_LOCAL_SERVER;
  assert.equal(s.value, 'lmstudio');
  assert.equal(s.locked, false);
  assert.equal(s.apply, 'next-run');
  for (const bad of ['lmStudio', 'vllm', '', 1, true, {}]) assert.throws(() => st.writeSettings({ LRA_LOCAL_SERVER: bad }, ctx), /must be one of: lmstudio, ollama, llamacpp, splash, custom/);
  const r = st.writeSettings({ LRA_LOCAL_SERVER: 'splash' }, ctx);
  assert.deepEqual(r.changed, ['LRA_LOCAL_SERVER']);
  assert.equal(readFileSync(ctx.path, 'utf8'), 'LRA_LOCAL_SERVER=splash\n');
  assert.equal(ctx.env.LRA_LOCAL_SERVER, 'splash'); // applies from the next run: the engine reads the environment
  assert.equal(ls.localServer(ctx.env), 'splash');
  assert.equal(r.snapshot.settings.LRA_LOCAL_SERVER.value, 'splash');
  assert.equal(r.snapshot.settings.LRA_LOCAL_SERVER.source, 'file');
  st.writeSettings({ LRA_LOCAL_SERVER: 'lmstudio' }, ctx);
  assert.equal(readFileSync(ctx.path, 'utf8'), '');
  assert.equal(ctx.env.LRA_LOCAL_SERVER, undefined);
});

test('setting: an environment variable locks it, and a hand-edited file is picked up by syncEnv', () => {
  const ctx = ctxOf({ LRA_LOCAL_SERVER: 'splash' }, 'locked.config');
  const s = st.readSettings(ctx).settings.LRA_LOCAL_SERVER;
  assert.equal(s.locked, true);
  assert.equal(s.value, 'splash');
  assert.throws(() => st.writeSettings({ LRA_LOCAL_SERVER: 'lmstudio' }, ctx), /environment variable/);
  const c2 = ctxOf({}, 'hand.config');
  writeFileSync(c2.path, 'LRA_LOCAL_SERVER=splash\n');
  st.syncEnv(c2);
  assert.equal(c2.env.LRA_LOCAL_SERVER, 'splash');
});

test('setting: PUT /api/settings changes it, and is refused (409) while a run is active', async () => {
  useLmStudio();
  const put = (v: unknown) => api('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: { LRA_LOCAL_SERVER: v } }) });
  assert.equal((await put('nope')).status, 400);
  const ok = await put('splash');
  assert.equal(ok.status, 200);
  assert.equal(ok.json().settings.LRA_LOCAL_SERVER.value, 'splash');
  assert.equal(process.env.LRA_LOCAL_SERVER, 'splash');
  const back = await put('lmstudio');
  assert.equal(back.json().settings.LRA_LOCAL_SERVER.value, 'lmstudio');
  assert.equal(process.env.LRA_LOCAL_SERVER, undefined);
  // while a run is active (a mock run held open by a long wait for the person's answers)
  const run = await post('/api/runs', { task: 'x', mock: true, intakeWaitSec: 60 });
  assert.equal(run.status, 201);
  assert.equal((await put('splash')).status, 409);
  await post(`/api/runs/${run.json().id}/stop`);
  for (let i = 0; i < 200 && (await api('/api/runs/' + run.json().id)).json().status !== 'finished'; i++) await new Promise((r) => setTimeout(r, 25));
  useLmStudio();
});

// ---------------------------------------------------------------- model state

test('model state: what Splash reports on /v1/models, never lms', async () => {
  useSplash();
  lmsCalls.length = 0;
  models = ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M'];
  let s = (await api('/api/model')).json();
  assert.equal(s.server, 'splash');
  assert.equal(s.serverRunning, true);
  assert.equal(s.selected, 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M');
  assert.deepEqual(s.loaded.map((m: { key: string }) => m.key), ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M']);
  assert.deepEqual(s.available, []);
  assert.equal(s.lmsAvailable, false);
  // a saved LRA_MODEL that Splash does not serve is ignored: the first reported model is used
  process.env.LRA_MODEL = 'qwen3.6-35b-a3b';
  assert.equal((await api('/api/model')).json().selected, 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M');
  delete process.env.LRA_MODEL;
  models = ['a/first', 'b/second'];
  s = (await api('/api/model')).json();
  assert.equal(s.selected, 'a/first');
  const c = (await api('/api/config')).json();
  assert.equal(c.localServer, 'splash');
  assert.equal(c.model, 'a/first');
  assert.equal(c.llmReachable, true);
  assert.equal(c.llmUrl, `http://localhost:${splashPort}/v1`);
  models = ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M'];
  assert.deepEqual(lmsCalls, []);
  useLmStudio();
});

test('model state: Splash not answering means not running, with no model', async () => {
  useSplash();
  process.env.SPLASH_PORT = '1'; // nothing listens there; never port 8000
  const s = (await api('/api/model')).json();
  assert.equal(s.server, 'splash');
  assert.equal(s.serverRunning, false);
  assert.equal(s.selected, null);
  assert.deepEqual(s.loaded, []);
  assert.equal((await api('/api/config')).json().llmReachable, false);
  useLmStudio();
});

test('the LM Studio state says which server it is', async () => {
  useLmStudio();
  process.env.LRA_LLM_URL = `http://127.0.0.1:${splashPort}/v1`;
  lms.resetModelState();
  assert.equal((await api('/api/model')).json().server, 'lmstudio');
  assert.equal((await api('/api/config')).json().localServer, 'lmstudio');
  delete process.env.LRA_LLM_URL;
});

// ---------------------------------------------------------------- the 409s

test('with Splash, load, unload and download answer 409 and never call lms', async () => {
  useSplash();
  lmsCalls.length = 0;
  for (const [path, body] of [['/api/model/load', { model: 'x' }], ['/api/model/load', {}], ['/api/model/unload', undefined], ['/api/models/download', { id: 'x' }]] as const) {
    const r = await post(path, body);
    assert.equal(r.status, 409, path);
    assert.match(r.json().error, /^Splash loads its model when you start it: splash serve --model /);
  }
  assert.deepEqual(lmsCalls, []);
  useLmStudio();
});

test('with LM Studio selected the same routes are not answered with the Splash 409', async () => {
  useLmStudio();
  const r = await post('/api/model/load', { model: 'nope' });
  assert.doesNotMatch(JSON.stringify(r.json()), /Splash/);
});

// ---------------------------------------------------------------- starting a run

test('a run starts when Splash answers /v1/models, with the first model it reports', async () => {
  useSplash();
  models = ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M'];
  process.env.LRA_MODEL = 'something-splash-does-not-serve';
  mainHangs.on = true;
  seen.length = 0;
  lmsCalls.length = 0;
  const r = await post('/api/runs', { task: 'a question', maxRounds: 1, intakeWaitSec: 0 });
  assert.equal(r.status, 201);
  assert.equal(r.json().model, 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M');
  assert.equal(r.json().provider, 'local');
  for (let i = 0; i < 200 && !seen.some((e) => e.url === '/v1/chat/completions' && e.body); i++) await new Promise((x) => setTimeout(x, 25));
  const chatReq = seen.find((e) => e.url === '/v1/chat/completions' && e.body);
  assert.ok(chatReq, 'the run talked to the fake Splash on /v1/chat/completions');
  assert.equal((chatReq.body as { model: string }).model, 'unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M');
  // a plain OpenAI-compatible request: only these fields
  const allowed = new Set(['model', 'messages', 'temperature', 'stream', 'max_tokens', 'tools', 'tool_choice']);
  for (const k of Object.keys(chatReq.body as object)) assert.ok(allowed.has(k), `unexpected field ${k}`);
  assert.equal((chatReq.body as { stream: boolean }).stream, false);
  await post(`/api/runs/${r.json().id}/stop`);
  for (let i = 0; i < 200 && (await api('/api/runs/' + r.json().id)).json().status !== 'finished'; i++) await new Promise((x) => setTimeout(x, 25));
  mainHangs.on = false;
  delete process.env.LRA_MODEL;
  assert.deepEqual(lmsCalls, []);
  useLmStudio();
});

test('a run does not start when Splash is not running: the answer says how to start it', async () => {
  useSplash();
  process.env.SPLASH_PORT = '1';
  const r = await post('/api/runs', { task: 'x' });
  assert.equal(r.status, 409);
  assert.equal(r.json().error, 'Splash is not running. Start it in Terminal with `splash serve --model <model>`.');
  // a mock run never needs a model server
  const m = await post('/api/runs', { task: 'x', mock: true, maxRounds: 1 });
  assert.equal(m.status, 201);
  await post(`/api/runs/${m.json().id}/stop`);
  for (let i = 0; i < 200 && (await api('/api/runs/' + m.json().id)).json().status !== 'finished'; i++) await new Promise((x) => setTimeout(x, 25));
  useLmStudio();
});

test('a run does not start when Splash answers but reports no model', async () => {
  useSplash();
  models = [];
  const r = await post('/api/runs', { task: 'x' });
  assert.equal(r.status, 409);
  assert.match(r.json().error, /Splash is running but reports no model/);
  models = ['unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M'];
  useLmStudio();
});

// ---------------------------------------------------------------- the chat call

test('chat() talks plain OpenAI to Splash and drops the thinking text of the answer', async () => {
  useSplash();
  seen.length = 0;
  const r = await chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.content, 'hello');
  assert.equal(seen[0].url, '/v1/chat/completions');
  assert.deepEqual(Object.keys(seen[0].body as object).sort(), ['messages', 'model', 'stream', 'temperature']);
  useLmStudio();
});
