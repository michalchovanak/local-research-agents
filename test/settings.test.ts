// Settings: the lra.config text editing, the whitelist and validation, precedence of the environment, what the engine reads
// afterwards, and the /api/settings routes. Everything uses a throw-away config file and a private environment object;
// the real lra.config is never touched.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-settings-'));
const cfgFile = join(dir, 'lra.config');
process.env.LRA_CONFIG = cfgFile;
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_KEYS_FILE = join(dir, 'cfg', 'keys.json');
process.env.LRA_KEYSTORE = 'file';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
for (const k of ['LRA_FOLLOWUPS', 'LRA_MODERATOR', 'LRA_PARALLEL', 'LRA_AGENT_NAMES', 'LRA_HUMAN_NAME', 'LRA_INTAKE_WAIT', 'LRA_SEARCH', 'LRA_EXTRA_SOURCES', 'LRA_MOCK', 'LRA_MANAGED']) delete process.env[k];

const cfg = await import('../src/engine/config.ts');
const st = await import('../src/engine/settings.ts');
const { followupLimit } = await import('../src/engine/followups.ts');
const { parallelism } = await import('../src/engine/parallel.ts');
const { humanName, intakeWaitDefault } = await import('../src/engine/human.ts');
const { enabledSources } = await import('../src/engine/sources.ts');

after(() => rmSync(dir, { recursive: true, force: true }));

const ctxOf = (env: NodeJS.ProcessEnv = {}, name = 'a.config') => ({ path: join(dir, name), env, supplied: new Set<string>() });

// ---------------------------------------------------------------- the file text

test('updateConfigText keeps comments, unknown lines, order and line endings', () => {
  const text = '# my notes\nFOO_UNKNOWN=keep me\n\nLRA_FOLLOWUPS=2   # trailing\n# LRA_MODERATOR=1\nexport LRA_PARALLEL=3\n';
  const out = cfg.updateConfigText(text, { LRA_FOLLOWUPS: '1', LRA_PARALLEL: null, LRA_MODERATOR: '0' });
  assert.equal(out, '# my notes\nFOO_UNKNOWN=keep me\n\nLRA_FOLLOWUPS=1\n# LRA_MODERATOR=1\nLRA_MODERATOR=0\n');
  assert.equal(cfg.updateConfigText('A=1\r\nLRA_SEARCH=ddg\r\n', { LRA_SEARCH: 'searxng' }), 'A=1\r\nLRA_SEARCH=searxng\r\n');
  assert.equal(cfg.updateConfigText('', { LRA_FOLLOWUPS: '0' }), 'LRA_FOLLOWUPS=0\n');
  assert.equal(cfg.updateConfigText('LRA_FOLLOWUPS=2', { LRA_HUMAN_NAME: 'Mia' }), 'LRA_FOLLOWUPS=2\nLRA_HUMAN_NAME=Mia\n');
});

test('updateConfigText keeps a single line for a repeated key and removes only what it is told to', () => {
  const out = cfg.updateConfigText('LRA_FOLLOWUPS=1\nX=1\nLRA_FOLLOWUPS=2\n', { LRA_FOLLOWUPS: '0' });
  assert.equal(out, 'LRA_FOLLOWUPS=0\nX=1\n');
  assert.equal(cfg.updateConfigText('LRA_FOLLOWUPS=1\nX=1\n', { LRA_FOLLOWUPS: null }), 'X=1\n');
});

test('values with spaces, # or non-ascii text are quoted and read back unchanged; a quote or newline is refused', () => {
  const out = cfg.updateConfigText('', { LRA_HUMAN_NAME: 'Ján # Novák', LRA_AGENT_NAMES: 'scout-a=Maroš,scout-b=A B' });
  const back = cfg.parseConfig(out);
  assert.equal(back.LRA_HUMAN_NAME, 'Ján # Novák');
  assert.equal(back.LRA_AGENT_NAMES, 'scout-a=Maroš,scout-b=A B');
  assert.throws(() => cfg.updateConfigText('', { LRA_HUMAN_NAME: 'a"b' }));
  assert.throws(() => cfg.updateConfigText('', { LRA_HUMAN_NAME: 'a\nLRA_SEARCH=ddg' }));
});

// ---------------------------------------------------------------- reading

test('without a file every setting shows its default, unlocked', () => {
  const s = st.readSettings(ctxOf());
  assert.equal(s.file.exists, false);
  assert.deepEqual(Object.keys(s.settings).sort(), [...st.SETTING_KEYS].sort());
  assert.equal(s.settings.LRA_FOLLOWUPS.value, 2);
  assert.equal(s.settings.LRA_MODERATOR.value, true);
  assert.equal(s.settings.LRA_PARALLEL.value, 2);
  assert.equal(s.settings.LRA_HUMAN_NAME.value, 'You');
  assert.equal(s.settings.LRA_INTAKE_WAIT.value, 120);
  assert.equal(s.settings.LRA_SEARCH.value, 'ddg');
  assert.deepEqual(s.settings.LRA_EXTRA_SOURCES.value, ['arxiv', 'openalex', 'hn']);
  assert.equal((s.settings.LRA_AGENT_NAMES.value as Record<string, string>)['scout-a'], 'Ada');
  assert.deepEqual(s.agents.map((a) => a.id), ['scout-a', 'scout-b', 'skeptic', 'editor', 'reader', 'judge']);
  for (const x of Object.values(s.settings)) { assert.equal(x.locked, false); assert.equal(x.source, 'default'); }
});

test('values saved in the file are shown; the file name is shown, never its folder', () => {
  const c = ctxOf({}, 'b.config');
  writeFileSync(c.path, 'LRA_FOLLOWUPS=1\nLRA_MODERATOR=off\nLRA_AGENT_NAMES=scout-a=Maroš,nobody=X\nLRA_EXTRA_SOURCES=arxiv\nLRA_SEARCH=searxng\n');
  const s = st.readSettings(c, true);
  assert.equal(s.file.name, 'b.config');
  assert.equal(s.file.read, true);
  assert.equal(s.settings.LRA_FOLLOWUPS.value, 1);
  assert.equal(s.settings.LRA_FOLLOWUPS.source, 'file');
  assert.equal(s.settings.LRA_MODERATOR.value, false);
  assert.equal((s.settings.LRA_AGENT_NAMES.value as Record<string, string>)['scout-a'], 'Maroš');
  assert.equal((s.settings.LRA_AGENT_NAMES.value as Record<string, string>)['scout-b'], 'Bruno');
  assert.deepEqual(s.settings.LRA_EXTRA_SOURCES.value, ['arxiv']);
  assert.equal(JSON.stringify(s).includes(dir), false);
});

test('a variable set outside the file wins and the setting is locked; one the file supplied is not', () => {
  const c = ctxOf({ LRA_FOLLOWUPS: '0' }, 'c.config');
  writeFileSync(c.path, 'LRA_FOLLOWUPS=1\nLRA_PARALLEL=3\n');
  // what the app does at start-up: the file only fills in what is missing
  assert.deepEqual(cfg.loadConfigFile(c.path, c.env, c.supplied), ['LRA_PARALLEL']);
  const s = st.readSettings(c);
  assert.equal(s.settings.LRA_FOLLOWUPS.locked, true);
  assert.equal(s.settings.LRA_FOLLOWUPS.source, 'env');
  assert.equal(s.settings.LRA_FOLLOWUPS.value, 0); // the environment's value, not the file's
  assert.match(s.settings.LRA_FOLLOWUPS.lockedReason as string, /environment variable LRA_FOLLOWUPS/);
  assert.equal(s.settings.LRA_PARALLEL.locked, false);
  assert.equal(s.settings.LRA_PARALLEL.value, 3);
  assert.throws(() => st.writeSettings({ settings: 1 }, c), (e: any) => e.status === 400);
  assert.throws(() => st.writeSettings({ LRA_FOLLOWUPS: 2 }, c), (e: any) => e.status === 409);
  assert.equal(readFileSync(c.path, 'utf8'), 'LRA_FOLLOWUPS=1\nLRA_PARALLEL=3\n');
  assert.equal(c.env.LRA_FOLLOWUPS, '0');
});

// ---------------------------------------------------------------- writing

test('a write validates everything first and changes nothing when one value is wrong', () => {
  const c = ctxOf({}, 'd.config');
  writeFileSync(c.path, '# keep\nLRA_FOLLOWUPS=2\n');
  const bad: Record<string, unknown>[] = [
    { LRA_FOLLOWUPS: 3 }, { LRA_FOLLOWUPS: -1 }, { LRA_FOLLOWUPS: 1.5 }, { LRA_FOLLOWUPS: '1' },
    { LRA_PARALLEL: 0 }, { LRA_PARALLEL: 5 }, { LRA_MODERATOR: 1 }, { LRA_MODERATOR: 'yes' },
    { LRA_INTAKE_WAIT: 601 }, { LRA_INTAKE_WAIT: -5 }, { LRA_INTAKE_WAIT: NaN }, { LRA_SEARCH: 'bing' },
    { LRA_HUMAN_NAME: 'x'.repeat(41) }, { LRA_HUMAN_NAME: 'a"b' }, { LRA_HUMAN_NAME: 'a\nb' }, { LRA_HUMAN_NAME: 7 },
    { LRA_AGENT_NAMES: { 'scout-a': 'x'.repeat(25) } }, { LRA_AGENT_NAMES: { 'scout-a': 'A,B' } }, { LRA_AGENT_NAMES: { hacker: 'X' } },
    { LRA_AGENT_NAMES: ['x'] }, { LRA_AGENT_NAMES: { 'scout-a': 3 } }, { LRA_EXTRA_SOURCES: 'arxiv' }, { LRA_EXTRA_SOURCES: ['arxiv'] },
    { LRA_LMS_BIN: '/tmp/evil' }, { LRA_SEARXNG_URL: 'http://evil.example' }, { LRA_MODEL: 'x' }, { OPENAI_API_KEY: 'sk-x' }, { PATH: '/tmp' }, { __proto__x: 1 },
  ];
  for (const b of bad) {
    assert.throws(() => st.writeSettings(b, c), (e: any) => e instanceof st.SettingsError && e.status === 400, JSON.stringify(b));
  }
  assert.throws(() => st.writeSettings({ LRA_FOLLOWUPS: 1, LRA_PARALLEL: 9 }, c), (e: any) => e.status === 400);
  assert.equal(readFileSync(c.path, 'utf8'), '# keep\nLRA_FOLLOWUPS=2\n');
  assert.deepEqual(c.env, {});
});

test('a write changes the file and, for what the engine reads on every call, the environment at once', () => {
  const c = ctxOf({}, 'e.config');
  writeFileSync(c.path, '# my config\nLRA_MODEL=some-model\nLRA_SEARCH=searxng\n');
  const r = st.writeSettings({
    LRA_FOLLOWUPS: 1, LRA_MODERATOR: false, LRA_PARALLEL: 1, LRA_HUMAN_NAME: 'Mia', LRA_INTAKE_WAIT: 0,
    LRA_AGENT_NAMES: { 'scout-a': ' Maroš ', judge: 'Evka' }, LRA_EXTRA_SOURCES: false,
  }, c, true);
  assert.deepEqual(r.changed.sort(), ['LRA_AGENT_NAMES', 'LRA_EXTRA_SOURCES', 'LRA_FOLLOWUPS', 'LRA_HUMAN_NAME', 'LRA_INTAKE_WAIT', 'LRA_MODERATOR', 'LRA_PARALLEL']);
  const file = readFileSync(c.path, 'utf8');
  assert.match(file, /^# my config\nLRA_MODEL=some-model\nLRA_SEARCH=searxng\n/);
  const back = cfg.parseConfig(file);
  assert.equal(back.LRA_FOLLOWUPS, '1');
  assert.equal(back.LRA_MODERATOR, '0');
  assert.equal(back.LRA_HUMAN_NAME, 'Mia');
  assert.equal(back.LRA_EXTRA_SOURCES, 'none');
  assert.equal(back.LRA_AGENT_NAMES, 'scout-a=Maroš,judge=Evka');
  // the engine's own readers see the new values straight away
  assert.equal(followupLimit(c.env), 1);
  assert.equal(parallelism(c.env), 1);
  assert.equal(humanName(c.env), 'Mia');
  assert.equal(intakeWaitDefault(null, c.env), 0);
  assert.deepEqual(enabledSources(c.env.LRA_EXTRA_SOURCES), []);
  assert.equal(cfg.parseAgentNames(c.env.LRA_AGENT_NAMES)['scout-a'], 'Maroš');
  assert.equal(r.snapshot.settings.LRA_FOLLOWUPS.value, 1);
  assert.equal(r.snapshot.settings.LRA_FOLLOWUPS.source, 'file');
  assert.equal(r.snapshot.settings.LRA_FOLLOWUPS.pendingRestart, false);
});

test('null puts a setting back to its default; the default for names, name and sources leaves no line', () => {
  const c = ctxOf({}, 'f.config');
  st.writeSettings({ LRA_FOLLOWUPS: 0, LRA_HUMAN_NAME: 'Mia', LRA_AGENT_NAMES: { editor: 'Edi' }, LRA_EXTRA_SOURCES: false }, c);
  st.writeSettings({ LRA_FOLLOWUPS: null, LRA_HUMAN_NAME: 'You', LRA_AGENT_NAMES: { editor: '' }, LRA_EXTRA_SOURCES: true }, c);
  assert.equal(readFileSync(c.path, 'utf8'), '');
  assert.deepEqual(c.env, {});
  assert.equal(followupLimit(c.env), 2);
});

test('the search engine is saved but applies after a restart: the running value is not changed', () => {
  const c = ctxOf({ LRA_SEARCH: 'ddg' }, 'g.config');
  c.supplied.add('LRA_SEARCH'); // it came from the file at start-up
  writeFileSync(c.path, 'LRA_SEARCH=ddg\n');
  const r = st.writeSettings({ LRA_SEARCH: 'searxng' }, c, true);
  assert.equal(readFileSync(c.path, 'utf8'), 'LRA_SEARCH=searxng\n');
  assert.equal(c.env.LRA_SEARCH, 'ddg');
  assert.equal(r.snapshot.settings.LRA_SEARCH.value, 'searxng');
  assert.equal(r.snapshot.settings.LRA_SEARCH.apply, 'restart');
  assert.equal(r.snapshot.settings.LRA_SEARCH.pendingRestart, true);
  assert.equal(r.snapshot.settings.LRA_FOLLOWUPS.apply, 'next-run');
  assert.equal(r.snapshot.settings.LRA_FOLLOWUPS.pendingRestart, false);
});

test('syncEnv re-reads the file at the start of a run, but never overrides a locked setting', () => {
  const c = ctxOf({ LRA_PARALLEL: '4' }, 'h.config');
  writeFileSync(c.path, 'LRA_FOLLOWUPS=0\nLRA_PARALLEL=1\n');
  st.syncEnv(c);
  assert.equal(c.env.LRA_FOLLOWUPS, '0');
  assert.equal(c.env.LRA_PARALLEL, '4');
  writeFileSync(c.path, 'LRA_PARALLEL=1\n'); // edited by hand: the follow-up line is gone
  st.syncEnv(c);
  assert.equal(c.env.LRA_FOLLOWUPS, undefined);
  assert.equal(c.env.LRA_PARALLEL, '4');
});

test('secrets and anything outside the whitelist are never written', () => {
  const c = ctxOf({ OPENAI_API_KEY: 'sk-FAKE-0123456789abcdefgh' }, 'i.config');
  const all = st.writeSettings({ LRA_FOLLOWUPS: 1, LRA_HUMAN_NAME: 'Mia' }, c).snapshot;
  const file = readFileSync(c.path, 'utf8');
  assert.equal(file.includes('sk-FAKE'), false);
  assert.equal(JSON.stringify(all).includes('sk-FAKE'), false);
  for (const line of file.split('\n').filter(Boolean)) assert.ok(st.SETTING_KEYS.includes(line.split('=')[0]), line);
  // the whitelist is a subset of what the file loader accepts at start-up
  for (const k of st.SETTING_KEYS) assert.ok((cfg.CONFIG_KEYS as readonly string[]).includes(k), k);
  // the one address the page may change is the local model server's (validated as a plain http(s) URL); never a key, token or secret
  assert.deepEqual(st.SETTING_KEYS.filter((k) => /KEY|TOKEN|SECRET|URL/.test(k)), ['LRA_LLM_URL']);
});

test('without LRA_CONFIG a test never gets the real lra.config', () => {
  const p = cfg.configPath({ NODE_TEST_CONTEXT: 'child-v8' });
  assert.ok(p.startsWith(tmpdir()), p);
  assert.ok(!p.endsWith('/woa/lra.config'));
  assert.equal(cfg.configPath({ LRA_CONFIG: '/x/y.config' }), '/x/y.config');
});

test('no temporary file is left behind', () => {
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

// ---------------------------------------------------------------- routes

let server: import('node:http').Server;
let base = '';
before(async () => {
  const { startServer } = await import('../src/server.ts');
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => { server?.closeAllConnections(); server?.close(); });

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method, headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text, json: () => JSON.parse(text) };
};

test('GET /api/settings answers the snapshot, PUT writes and answers it again', async () => {
  writeFileSync(cfgFile, '# hello\nLRA_MODEL=keep\n');
  const g = await call('GET', '/api/settings');
  assert.equal(g.status, 200);
  const j = g.json();
  assert.equal(j.runActive, false);
  assert.equal(j.file.name, 'lra.config');
  assert.equal(j.file.read, true); // LRA_CONFIG names the file
  assert.equal(j.settings.LRA_FOLLOWUPS.value, 2);
  const p = await call('PUT', '/api/settings', { settings: { LRA_FOLLOWUPS: 0, LRA_HUMAN_NAME: 'Mia' } });
  assert.equal(p.status, 200);
  assert.equal(p.json().settings.LRA_FOLLOWUPS.value, 0);
  assert.equal(readFileSync(cfgFile, 'utf8'), '# hello\nLRA_MODEL=keep\nLRA_FOLLOWUPS=0\nLRA_HUMAN_NAME=Mia\n');
  assert.equal(followupLimit(), 0);
  assert.equal((await call('GET', '/api/settings')).json().settings.LRA_HUMAN_NAME.value, 'Mia');
  await call('PUT', '/api/settings', { settings: { LRA_FOLLOWUPS: null, LRA_HUMAN_NAME: null } });
  assert.equal(readFileSync(cfgFile, 'utf8'), '# hello\nLRA_MODEL=keep\n');
  assert.equal(followupLimit(), 2);
});

test('PUT /api/settings: bad values 400, unknown keys 400, locked 409, wrong method 405, bad body 400', async () => {
  const before = readFileSync(cfgFile, 'utf8');
  assert.equal((await call('PUT', '/api/settings', { settings: { LRA_FOLLOWUPS: 9 } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { settings: { LRA_LMS_BIN: '/tmp/x' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { settings: { LRA_LLM_URL: 'ftp://x' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { settings: [] })).status, 400);
  assert.equal((await call('PUT', '/api/settings', {})).status, 400);
  assert.equal((await call('PUT', '/api/settings', '{not json')).status, 400);
  assert.equal((await call('POST', '/api/settings', { settings: {} })).status, 405);
  assert.equal((await call('DELETE', '/api/settings')).status, 405);
  process.env.LRA_PARALLEL = '3'; // set outside the file
  try {
    const r = await call('PUT', '/api/settings', { settings: { LRA_PARALLEL: 1 } });
    assert.equal(r.status, 409);
    const g = (await call('GET', '/api/settings')).json();
    assert.equal(g.settings.LRA_PARALLEL.locked, true);
    assert.equal(g.settings.LRA_PARALLEL.value, 3);
  } finally {
    delete process.env.LRA_PARALLEL;
  }
  assert.equal(readFileSync(cfgFile, 'utf8'), before);
});

test('the settings routes refuse another origin, a foreign host and a cross-site request, reads included', async () => {
  const before = readFileSync(cfgFile, 'utf8');
  const port = new URL(base).port;
  for (const h of [{ origin: 'http://evil.example' }, { origin: `http://localhost:${Number(port) + 1}` }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }]) {
    assert.equal((await call('GET', '/api/settings', undefined, h)).status, 403, JSON.stringify(h));
    assert.equal((await call('PUT', '/api/settings', { settings: { LRA_FOLLOWUPS: 1 } }, h)).status, 403, JSON.stringify(h));
  }
  assert.equal((await call('GET', '/api/settings', undefined, { origin: base })).status, 200);
  assert.equal(readFileSync(cfgFile, 'utf8'), before);
});

test('a run in progress blocks writes (409) and a new run reads the file first', async () => {
  writeFileSync(cfgFile, 'LRA_FOLLOWUPS=1\n');
  process.env.LRA_MOCK_SPEED = '0.001';
  const r = await call('POST', '/api/runs', { task: 'settings test run', mock: true });
  assert.equal(r.status, 201);
  assert.equal(followupLimit(), 1, 'the file was re-read when the run started');
  const w = await call('PUT', '/api/settings', { settings: { LRA_FOLLOWUPS: 0 } });
  if (w.status !== 409) assert.ok((await call('GET', '/api/runs')).json().every((x: any) => x.status !== 'running'), 'finished already');
  else assert.equal(w.json().error.includes('run is active'), true);
  await call('POST', `/api/runs/${r.json().id}/stop`);
  for (let i = 0; i < 200 && (await call('GET', '/api/runs')).json().some((x: any) => x.status === 'running'); i++) await new Promise((x) => setTimeout(x, 25));
});

test('the settings do not leak a path or a secret into any answer', async () => {
  const g = await call('GET', '/api/settings');
  assert.equal(g.text.includes(dir), false);
  assert.equal(existsSync(cfgFile), true);
});
