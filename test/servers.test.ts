// Connected local servers (Ollama, llama.cpp, any OpenAI-compatible address): the table, the address, the setting, the
// model list and choice, and the routes that are refused. The server is a FAKE http server on a random port started here;
// a real Ollama or llama.cpp and the real lms are never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-servers-'));
process.env.WOA_CONFIG = join(dir, 'woa.config');
process.env.WOA_RUNS_DIR = join(dir, 'runs');
process.env.WOA_KEYS_FILE = join(dir, 'cfg', 'keys.json');
process.env.WOA_KEYSTORE = 'file';
process.env.WOA_LMS_BIN = '/nonexistent/lms';
const OURS = ['WOA_LLM_URL', 'WOA_LOCAL_SERVER', 'WOA_LOCAL_MODEL', 'SPLASH_PORT', 'WOA_MODEL', 'WOA_MOCK', 'WOA_MANAGED', 'WOA_PROVIDER'];
for (const k of OURS) delete process.env[k];

const lms = await import('../src/engine/lms.ts');
const ls = await import('../src/engine/local-server.ts');
const st = await import('../src/engine/settings.ts');
const { fileSupplied } = await import('../src/engine/config.ts');
const { chat } = await import('../src/engine/llm.ts');
const { startServer } = await import('../src/server.ts');

// anything that would call `lms` is a failure with a connected server
const lmsCalls: string[][] = [];
lms.setLmsRunner(async (args) => {
  lmsCalls.push(args);
  throw Object.assign(new Error('lms must not be called'), { code: 'ENOENT' });
});

// ---- a fake OpenAI-compatible server that lists several models, the way Ollama does
let models: string[] = ['qwen3:30b', 'gemma3:27b'];
const seen: { url: string; model?: unknown }[] = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url ?? '', model: body ? JSON.parse(body).model : undefined });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: models.map((id) => ({ id, object: 'model' })) }));
    if (req.url === '/v1/chat/completions') return res.end(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }));
    res.writeHead(404).end('{}');
  });
});
let fakeUrl = '';
let server: http.Server;
let base = '';

before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  lms.setLmsRunner();
  server.closeAllConnections();
  server.close();
  fake.closeAllConnections();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, json: () => JSON.parse(text) };
};
const post = (path: string, body?: unknown) => api(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
const put = (settings: Record<string, unknown>) => api('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings }) });
/** Back to a clean LM Studio default, through the page's own route so the file and the environment agree. */
const reset = async () => {
  await put({ WOA_LOCAL_SERVER: null, WOA_LLM_URL: null, WOA_LOCAL_MODEL: null });
  for (const k of OURS) { delete process.env[k]; fileSupplied.delete(k); }
};

test('the table: only LM Studio is managed, every server has a label and an address', () => {
  assert.deepEqual([...ls.LOCAL_SERVERS], ['lmstudio', 'ollama', 'llamacpp', 'splash', 'custom']);
  assert.deepEqual(ls.LOCAL_SERVERS.filter((s) => ls.LOCAL_SERVER_DEFS[s].managed), ['lmstudio']);
  for (const s of ls.LOCAL_SERVERS) {
    assert.ok(ls.LOCAL_SERVER_LABEL[s]);
    assert.match(ls.defaultBaseUrl(s, {}), /^http:\/\/localhost:\d+\/v1$/);
  }
  assert.equal(ls.parseLocalServer(' Ollama '), 'ollama');
  assert.equal(ls.parseLocalServer('llamacpp'), 'llamacpp');
  assert.equal(ls.parseLocalServer('custom'), 'custom');
  assert.equal(ls.parseLocalServer('vllm'), 'lmstudio');
  assert.equal(ls.localServerManaged({}), true);
  assert.equal(ls.localServerManaged({ WOA_LOCAL_SERVER: 'ollama' }), false);
});

test('base URL: each server has its usual address, WOA_LLM_URL wins over all of them', () => {
  assert.equal(ls.localBaseUrl({ WOA_LOCAL_SERVER: 'ollama' }), 'http://localhost:11434/v1');
  assert.equal(ls.localBaseUrl({ WOA_LOCAL_SERVER: 'llamacpp' }), 'http://localhost:8080/v1');
  assert.equal(ls.localBaseUrl({ WOA_LOCAL_SERVER: 'ollama', SPLASH_PORT: '8123' }), 'http://localhost:11434/v1');
  for (const s of ls.LOCAL_SERVERS) assert.equal(ls.localBaseUrl({ WOA_LOCAL_SERVER: s, WOA_LLM_URL: 'http://10.0.0.5:9000/v1/' }), 'http://10.0.0.5:9000/v1');
});

test('an address as typed: scheme and /v1 are filled in, anything that is not a plain http(s) URL is refused', () => {
  assert.equal(ls.normalizeBaseUrl('localhost:11434'), 'http://localhost:11434/v1');
  assert.equal(ls.normalizeBaseUrl(' http://localhost:11434/ '), 'http://localhost:11434/v1');
  assert.equal(ls.normalizeBaseUrl('http://localhost:8080/v1/'), 'http://localhost:8080/v1');
  assert.equal(ls.normalizeBaseUrl('https://box.lan/openai/v1'), 'https://box.lan/openai/v1');
  assert.equal(ls.normalizeBaseUrl('http://[::1]:8080'), 'http://[::1]:8080/v1');
  for (const bad of ['', 'ftp://x/v1', 'file:///etc/passwd', 'http://user:pw@host/v1', 'http://host/v1?key=1', 'http://host/v1#a', 'http://a b/v1', 'javascript:alert(1)', 'x'.repeat(400)]) assert.equal(ls.normalizeBaseUrl(bad), null, bad);
});

test('settings: the address and the model are written to the file, cleaned up, and removed when emptied', async () => {
  await reset();
  assert.ok(st.SETTING_KEYS.includes('WOA_LLM_URL') && st.SETTING_KEYS.includes('WOA_LOCAL_MODEL'));
  const r = await put({ WOA_LOCAL_SERVER: 'ollama', WOA_LLM_URL: fakeUrl.replace('/v1', '').replace('http://', ''), WOA_LOCAL_MODEL: ' gemma3:27b ' });
  assert.equal(r.status, 200);
  assert.equal(r.json().settings.WOA_LLM_URL.value, fakeUrl);
  assert.equal(r.json().settings.WOA_LOCAL_MODEL.value, 'gemma3:27b');
  assert.equal(process.env.WOA_LLM_URL, fakeUrl);
  const file = readFileSync(process.env.WOA_CONFIG as string, 'utf8');
  assert.match(file, /^WOA_LOCAL_SERVER=ollama$/m);
  assert.ok(file.includes(`WOA_LLM_URL=${fakeUrl}\n`));
  assert.match(file, /^WOA_LOCAL_MODEL=gemma3:27b$/m);
  for (const bad of ['ftp://x', 'http://u:p@h/v1', 7, {}]) assert.equal((await put({ WOA_LLM_URL: bad })).status, 400);
  for (const bad of ['a"b', 'x'.repeat(201), 3]) assert.equal((await put({ WOA_LOCAL_MODEL: bad })).status, 400);
  const cleared = await put({ WOA_LLM_URL: '', WOA_LOCAL_MODEL: '' });
  assert.equal(cleared.json().settings.WOA_LLM_URL.value, '');
  assert.equal(process.env.WOA_LLM_URL, undefined);
  assert.equal(readFileSync(process.env.WOA_CONFIG as string, 'utf8'), 'WOA_LOCAL_SERVER=ollama\n');
  await reset();
});

test('settings: an address set in the environment is locked', () => {
  const ctx = { path: join(dir, 'locked.config'), env: { WOA_LLM_URL: 'http://localhost:9/v1' } as NodeJS.ProcessEnv, supplied: new Set<string>() };
  assert.equal(st.readSettings(ctx).settings.WOA_LLM_URL.locked, true);
  assert.throws(() => st.writeSettings({ WOA_LLM_URL: 'http://localhost:11434/v1' }, ctx), /environment variable/);
});

test('model state: the list the server gives, and the choice (saved, else the only one, else none)', async () => {
  await reset();
  lmsCalls.length = 0;
  models = ['qwen3:30b', 'gemma3:27b'];
  await put({ WOA_LOCAL_SERVER: 'ollama', WOA_LLM_URL: fakeUrl });
  let s = (await api('/api/model')).json();
  assert.equal(s.server, 'ollama');
  assert.equal(s.serverRunning, true);
  assert.equal(s.lmsAvailable, false);
  assert.deepEqual(s.available.map((m: { key: string }) => m.key), ['qwen3:30b', 'gemma3:27b']);
  assert.equal(s.selected, null); // two models and no choice yet
  assert.deepEqual(s.loaded, []);
  const refused = await post('/api/runs', { task: 'x' });
  assert.equal(refused.status, 409);
  assert.match(refused.json().error, /Ollama lists more than one model\. Choose one in Settings\./);

  await put({ WOA_LOCAL_MODEL: 'gemma3:27b' });
  s = (await api('/api/model')).json();
  assert.equal(s.selected, 'gemma3:27b');
  assert.deepEqual(s.loaded.map((m: { key: string }) => m.key), ['gemma3:27b']);
  const c = (await api('/api/config')).json();
  assert.deepEqual([c.localServer, c.model, c.llmReachable, c.llmUrl], ['ollama', 'gemma3:27b', true, fakeUrl]);

  // a saved choice the server no longer lists is ignored; with one model left, that one is used
  models = ['qwen3:30b'];
  assert.equal((await api('/api/model')).json().selected, 'qwen3:30b');
  models = [];
  s = (await api('/api/model')).json();
  assert.equal(s.selected, null);
  assert.match((await post('/api/runs', { task: 'x' })).json().error, /Ollama is running but lists no model\./);
  models = ['qwen3:30b', 'gemma3:27b'];
  assert.deepEqual(lmsCalls, []);
  await reset();
});

test('the same for llama.cpp and for any other address, and the chat request carries the chosen model', async () => {
  await reset();
  for (const kind of ['llamacpp', 'custom'] as const) {
    await put({ WOA_LOCAL_SERVER: kind, WOA_LLM_URL: fakeUrl, WOA_LOCAL_MODEL: 'qwen3:30b' });
    const s = (await api('/api/model')).json();
    assert.deepEqual([s.server, s.selected], [kind, 'qwen3:30b']);
  }
  seen.length = 0;
  const r = await chat({ model: 'qwen3:30b', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(r.content, 'hello');
  assert.deepEqual(seen, [{ url: '/v1/chat/completions', model: 'qwen3:30b' }]);
  await reset();
});

test('a server that does not answer: not running, no model, and a message that says how to start it', async () => {
  await reset();
  await put({ WOA_LOCAL_SERVER: 'ollama', WOA_LLM_URL: 'http://127.0.0.1:1/v1' }); // nothing listens there; never port 11434
  const s = (await api('/api/model')).json();
  assert.deepEqual([s.server, s.serverRunning, s.selected], ['ollama', false, null]);
  assert.equal((await api('/api/config')).json().llmReachable, false);
  const r = await post('/api/runs', { task: 'x' });
  assert.equal(r.status, 409);
  assert.match(r.json().error, /^Ollama is not running\. Start it in a terminal with `ollama serve`/);
  assert.match(ls.notRunningMessage('custom'), /^The model server does not answer\./);
  await reset();
});

test('load, unload and download answer 409 for a connected server and never call lms', async () => {
  await reset();
  await put({ WOA_LOCAL_SERVER: 'ollama', WOA_LLM_URL: fakeUrl });
  lmsCalls.length = 0;
  for (const [path, body] of [['/api/model/load', { model: 'qwen3:30b' }], ['/api/model/unload', undefined], ['/api/models/download', { id: 'x' }]] as const) {
    const r = await post(path, body);
    assert.equal(r.status, 409, path);
    assert.match(r.json().error, /^Ollama is not controlled by this app/);
  }
  assert.deepEqual(lmsCalls, []);
  await reset();
});

test('every route refuses a foreign host name, and anything but a read from another site', async () => {
  const raw = (path: string, method: string, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const u = new URL(base + path);
      const req = http.request({ host: u.hostname, port: u.port, path, method, headers }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end(method === 'POST' ? '{"task":"x","mock":true}' : undefined);
    });
  const host = new URL(base).host;
  // a page on another site whose name resolves to 127.0.0.1 (DNS rebinding) reads nothing
  for (const path of ['/api/runs', '/api/config', '/']) assert.equal(await raw(path, 'GET', { host: 'evil.example:4317' }), 403, path);
  // a page on another site cannot start or stop a run, or load a model
  for (const path of ['/api/runs', '/api/runs/x/stop', '/api/model/load', '/api/model/unload']) {
    assert.equal(await raw(path, 'POST', { host, origin: 'https://evil.example' }), 403, path);
    assert.equal(await raw(path, 'POST', { host, 'sec-fetch-site': 'cross-site' }), 403, path);
  }
  assert.equal(await raw('/api/config', 'GET', { host }), 200);
});
