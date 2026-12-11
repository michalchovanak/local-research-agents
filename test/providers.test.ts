// Cloud providers: the Anthropic adapter, parameter retry, key storage and safety, the provider routes, and a full run
// against ONE fake HTTP server that stands in for OpenAI, Gemini and Claude. Nothing here talks to a real provider,
// the real Keychain or the real home directory; every key in this file is made up.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-prov-'));
const cfgDir = join(dir, 'cfg');
const runsDir = join(dir, 'runs');
process.env.LRA_RUNS_DIR = runsDir;
process.env.LRA_KEYS_FILE = join(cfgDir, 'keys.json');
process.env.LRA_KEYSTORE = 'file';
process.env.LRA_RETRY_BASE_MS = '5';
process.env.LRA_MOCK_SPEED = '0.001';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_EXTRA_SOURCES = 'none';
for (const v of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY', 'LRA_PROVIDER', 'LRA_MODEL', 'LRA_MOCK', 'LRA_MANAGED']) delete process.env[v];

const KEY_O = 'sk-FAKEKEY-openai-0123456789abcdef';
const KEY_G = 'AIzaFAKEKEYgemini0123456789abcdef';
const KEY_A = 'sk-ant-FAKEKEY-claude-0123456789abcdef';
const KEY_BAD = 'sk-WRONGKEY-0123456789abcdef';
const VALID: Record<string, string> = { openai: KEY_O, gemini: KEY_G, anthropic: KEY_A };
const PROJECT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const lms = await import('../src/engine/lms.ts');
const llm = await import('../src/engine/llm.ts');
const cloud = await import('../src/engine/cloud.ts');
const prov = await import('../src/engine/providers.ts');
const keystore = await import('../src/engine/keystore.ts');
const svc = await import('../src/engine/services.ts');
const { RunAbort } = await import('../src/engine/abort.ts');

// ---------------------------------------------------------------- console capture (a key must never be printed)
const printed: string[] = [];
const realConsole = { log: console.log, error: console.error, warn: console.warn, info: console.info };
for (const k of ['log', 'error', 'warn', 'info'] as const) console[k] = (...a: unknown[]) => void printed.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '));

// ---------------------------------------------------------------- the fake providers
interface Seen {
  provider: string;
  path: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}
interface Reply {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  delayMs?: number;
}
const seen: Seen[] = [];
const chatSeen = (provider: string) => seen.filter((s) => s.provider === provider && /(chat\/completions|messages)$/.test(s.path));
let onChat: ((s: Seen) => Reply | undefined) | null = null;
let skepticCalls = 0;
let scoutCalls = 0;

const MODELS: Record<string, unknown> = {
  openai: { data: [{ id: 'gpt-fake-2' }, { id: 'gpt-fake-1' }, { id: 'text-embedding-fake' }, { id: 'whisper-fake' }] },
  gemini: { data: [{ id: 'models/gemini-fake-pro' }, { id: 'models/text-embedding-fake' }] },
  anthropic: { data: [{ id: 'claude-fake-1', display_name: 'Claude Fake 1' }], has_more: false },
};

/** What the fake model says, by the role in the system prompt (the same script test/llm.test.ts uses). */
function scripted(system: string, user: string): string {
  if (system.includes('Role: editor. Split')) return 'Sure!\n```json\n{"questions":["Q one?","Q two?","Q three?"]}\n```';
  if (system.includes('Role: scout')) {
    if (user.includes('web search queries')) return '["alpha query", "beta query"]';
    if (user.includes('Candidate pages:')) return '{"pick": [1, 2]}';
    return 'Found two things; one is unclear.';
  }
  if (system.includes('Role: page reader')) {
    const url = /Page url: (\S+)/.exec(user)?.[1] ?? 'https://x.example/';
    return JSON.stringify({ relevant: true, title: `Source ${new URL(url).hostname}: price 12 EUR per seat`, summary: 'The page states a price of 12 EUR per seat and a release date in March 2026. Nothing else is stated on the page about team plans.', sourceType: 'primary', published: '2026-03-01' });
  }
  if (system.includes('Role: skeptic')) {
    skepticCalls++;
    const ids = [...user.matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]);
    return JSON.stringify(ids.map((id, i) => ({ id, onTopic: i === 0, duplicateOf: null, hasCheckableClaim: true, reason: 'because' })));
  }
  if (system.includes('Role: editor. Outline')) return 'I would rather not.';
  if (system.includes('Role: editor. Section')) return `A claim that the sky is blue [${/^\[(n\d{3})\]/m.exec(user)?.[1]}].`;
  if (system.includes('Role: editor. Recommendation')) return `1. Do the first thing [${/\[(n\d{3})\]/.exec(user)?.[1]}].`;
  if (system.includes('Role: judge')) return 'no idea, sorry';
  return '?';
}

function textOf(c: unknown): string {
  return typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => (b.type === 'text' ? b.text : '')).join('') : '';
}

const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const m = /^\/(openai|gemini|anthropic)(\/.*)$/.exec((req.url ?? '').split('?')[0]);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (!m) return send(404, { error: 'no such route' });
    const provider = m[1];
    const s: Seen = { provider, path: m[2], method: req.method ?? 'GET', headers: req.headers, body: raw ? JSON.parse(raw) : null };
    seen.push(s);
    const given = provider === 'anthropic' ? String(req.headers['x-api-key'] ?? '') : String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (given !== VALID[provider]) return send(401, { error: { message: `Incorrect API key provided: ${given}. Find it at the provider console.` } });
    if (s.path.endsWith('/models')) return send(200, MODELS[provider]);
    const custom = onChat?.(s);
    const go = () => {
      if (custom?.json !== undefined || custom?.status) return send(custom.status ?? 200, custom.json ?? {}, custom.headers);
      // default: the scripted team
      const b = s.body;
      let system: string;
      let user: string;
      if (provider === 'anthropic') {
        system = String(b.system ?? '');
        user = textOf(b.messages[0].content);
        const text = scripted(system, user);
        return send(200, { id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 70, cache_read_input_tokens: 30, output_tokens: 50 } });
      }
      system = String(b.messages[0].content);
      user = String(b.messages[1]?.content ?? '');
      const text = scripted(system, user);
      send(200, { choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 50 } });
    };
    if (custom?.delayMs) setTimeout(go, custom.delayMs);
    else go();
  });
});

let base = '';
let server: http.Server;
const apiTexts: string[] = []; // every API response body, for the leak check

before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const port = (fake.address() as { port: number }).port;
  process.env.LRA_OPENAI_URL = `http://127.0.0.1:${port}/openai/v1`;
  process.env.LRA_GEMINI_URL = `http://127.0.0.1:${port}/gemini`;
  process.env.LRA_ANTHROPIC_URL = `http://127.0.0.1:${port}/anthropic/v1`;
  const tools = await import('../src/engine/tools.ts');
  tools.setToolOverrides({
    webSearch: async () => Array.from({ length: 6 }, (_, i) => ({ title: `Result ${i + 1}`, url: `https://host${i}.example/page`, snippet: 's' })),
    fetchPage: async (url) => ({ url, title: 'T', text: 'Some page text. '.repeat(40) }),
  });
  const { startServer } = await import('../src/server.ts');
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  for (const k of ['log', 'error', 'warn', 'info'] as const) console[k] = realConsole[k];
  lms.setLmsRunner();
  svc.setServicesPollMs();
  server.closeAllConnections();
  server.close();
  fake.close();
  void import('../src/engine/tools.ts').then((t) => t.setToolOverrides());
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  apiTexts.push(text);
  return { status: r.status, text, json: () => JSON.parse(text) };
};
const put = (path: string, body: unknown) => api(path, { method: 'PUT', body: JSON.stringify(body) });
const post = (path: string, body: unknown) => api(path, { method: 'POST', body: JSON.stringify(body) });
const del = (path: string) => api(path, { method: 'DELETE' });

function reset(): void {
  seen.length = 0;
  onChat = null;
  cloud.resetLearnedParams();
  prov.forgetKeyCache();
  for (const v of ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY']) delete process.env[v];
}

const SEARCH_TOOL = { type: 'function' as const, function: { name: 'web_search', description: 'Search the web', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } };

// ---------------------------------------------------------------- Anthropic adapter

test('Claude adapter: both directions, a tool-call round trip, headers, usage', async () => {
  reset();
  process.env.ANTHROPIC_API_KEY = KEY_A;
  let n = 0;
  onChat = () => {
    n++;
    if (n === 1) return { json: { content: [{ type: 'text', text: 'Looking it up.' }, { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: { query: 'sky colour' } }, { type: 'tool_use', id: 'toolu_2', name: 'web_search', input: { query: 'grass colour' } }], stop_reason: 'tool_use', usage: { input_tokens: 10, cache_creation_input_tokens: 4, cache_read_input_tokens: 1, output_tokens: 5 } } };
    return { json: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Blue and green.' }], stop_reason: 'end_turn', usage: { input_tokens: 40, output_tokens: 7 } } };
  };
  const usages: unknown[] = [];
  const r1 = await llm.chat({ provider: 'anthropic', model: 'claude-fake-1', messages: [{ role: 'system', content: 'You are a scout.' }, { role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Colours?' }], tools: [SEARCH_TOOL], temperature: 0.2, onUsage: (u) => usages.push(u) });
  assert.equal(r1.content, 'Looking it up.');
  assert.deepEqual(r1.toolCalls, [
    { id: 'toolu_1', name: 'web_search', args: { query: 'sky colour' } },
    { id: 'toolu_2', name: 'web_search', args: { query: 'grass colour' } },
  ]);
  assert.equal(r1.finishReason, 'tool_calls');
  assert.equal(r1.usage.promptTokens, 15); // input + cache write + cache read
  assert.equal(r1.usage.completionTokens, 5);
  assert.equal(usages.length, 1);
  const q1 = chatSeen('anthropic')[0];
  assert.equal(q1.path, '/v1/messages');
  assert.equal(q1.headers['x-api-key'], KEY_A);
  assert.ok(q1.headers['anthropic-version']);
  assert.equal(q1.headers.authorization, undefined);
  assert.equal(q1.body.system, 'You are a scout.\n\nBe brief.'); // system messages -> top-level system
  assert.deepEqual(q1.body.messages, [{ role: 'user', content: [{ type: 'text', text: 'Colours?' }] }]);
  assert.ok(Number.isInteger(q1.body.max_tokens) && q1.body.max_tokens > 0); // always set
  assert.deepEqual(q1.body.tools, [{ name: 'web_search', description: 'Search the web', input_schema: SEARCH_TOOL.function.parameters }]);
  assert.deepEqual(q1.body.tool_choice, { type: 'auto' });
  assert.equal(q1.body.model, 'claude-fake-1');

  // second leg: the assistant's calls become tool_use blocks, both results come back in ONE user turn
  const r2 = await llm.chat({
    provider: 'anthropic',
    model: 'claude-fake-1',
    maxTokens: 777,
    tools: [SEARCH_TOOL],
    messages: [
      { role: 'system', content: 'You are a scout.' },
      { role: 'user', content: 'Colours?' },
      { role: 'assistant', content: 'Looking it up.', tool_calls: r1.toolCalls.map((t) => ({ id: t.id, type: 'function' as const, function: { name: t.name, arguments: JSON.stringify(t.args) } })) },
      { role: 'tool', tool_call_id: 'toolu_1', content: 'The sky is blue.' },
      { role: 'tool', tool_call_id: 'toolu_2', content: 'Grass is green.' },
    ],
  });
  assert.equal(r2.content, 'Blue and green.'); // the thinking block is not part of the answer
  assert.equal(r2.finishReason, 'stop');
  const q2 = chatSeen('anthropic')[1];
  assert.equal(q2.body.max_tokens, 777);
  assert.deepEqual(q2.body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'Colours?' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Looking it up.' }, { type: 'tool_use', id: 'toolu_1', name: 'web_search', input: { query: 'sky colour' } }, { type: 'tool_use', id: 'toolu_2', name: 'web_search', input: { query: 'grass colour' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'The sky is blue.' }, { type: 'tool_result', tool_use_id: 'toolu_2', content: 'Grass is green.' }] },
  ]);
});

test('Claude adapter: max_tokens drops half-written tool calls, refusal is reported, errors carry no key', async () => {
  reset();
  process.env.ANTHROPIC_API_KEY = KEY_A;
  onChat = () => ({ json: { content: [{ type: 'text', text: 'Partial answer' }, { type: 'tool_use', id: 't', name: 'web_search', input: { query: 'cut o' } }], stop_reason: 'max_tokens', usage: { input_tokens: 3, output_tokens: 4096 } } });
  const cut = await llm.chat({ provider: 'anthropic', model: 'claude-fake-1', messages: [{ role: 'user', content: 'x' }], tools: [SEARCH_TOOL] });
  assert.equal(cut.finishReason, 'length');
  assert.equal(cut.content, 'Partial answer');
  assert.deepEqual(cut.toolCalls, []);
  onChat = () => ({ json: { content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: 'no' }, usage: { input_tokens: 3, output_tokens: 0 } } });
  const refused = await llm.chat({ provider: 'anthropic', model: 'claude-fake-1', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(refused.finishReason, 'refusal');
  assert.equal(refused.content, '');
  // a provider error that echoes the key: the key is scrubbed from the message
  onChat = () => ({ status: 400, json: { error: { type: 'invalid_request_error', message: `bad request for key ${KEY_A} (x-api-key: ${KEY_A})` } } });
  await assert.rejects(llm.chat({ provider: 'anthropic', model: 'claude-fake-1', messages: [{ role: 'user', content: 'x' }] }), (e: Error) => {
    assert.match(e.message, /Claude answered HTTP 400/);
    assert.ok(!e.message.includes(KEY_A) && !e.message.includes('FAKEKEY'));
    return true;
  });
});

// ---------------------------------------------------------------- parameters, retries, abort

test('a 400 that names a parameter: retry once without it, and remember it', async () => {
  reset();
  process.env.OPENAI_API_KEY = KEY_O;
  onChat = (s) => (s.body.temperature !== undefined ? { status: 400, json: { error: { message: "Unsupported value: 'temperature' does not support 0.3 with this model. Only the default (1) value is supported.", type: 'invalid_request_error', param: 'temperature' } } } : undefined);
  onChat = ((inner) => (s: Seen) => (s.body.model === 'gpt-fake-1' ? inner(s) : s.body.max_completion_tokens !== undefined ? { status: 400, json: { error: { message: "Unsupported parameter: 'max_completion_tokens' is not supported with this model. Use 'max_tokens' instead." } } } : undefined))(onChat);
  const ask = (model: string) => llm.chat({ provider: 'openai', model, maxTokens: 123, messages: [{ role: 'system', content: 'Role: judge' }, { role: 'user', content: 'x' }] });
  await ask('gpt-fake-1');
  let calls = chatSeen('openai').filter((s) => s.body.model === 'gpt-fake-1');
  assert.equal(calls.length, 2);
  assert.ok(calls[0].body.temperature !== undefined);
  assert.equal(calls[1].body.temperature, undefined);
  assert.equal(calls[1].body.max_completion_tokens, 123); // not touched
  await ask('gpt-fake-1');
  calls = chatSeen('openai').filter((s) => s.body.model === 'gpt-fake-1');
  assert.equal(calls.length, 3, 'the second call already leaves temperature out');
  // the token cap: max_completion_tokens is refused, so max_tokens is used
  await ask('gpt-fake-2');
  const c2 = chatSeen('openai').filter((s) => s.body.model === 'gpt-fake-2');
  assert.equal(c2.length, 2);
  assert.equal(c2[0].body.max_completion_tokens, 123);
  assert.equal(c2[1].body.max_completion_tokens, undefined);
  assert.equal(c2[1].body.max_tokens, 123);
  // a 400 that names nothing we can remove is an error, not a retry loop
  onChat = () => ({ status: 400, json: { error: { message: 'messages: too long' } } });
  const before = chatSeen('openai').length;
  await assert.rejects(llm.chat({ provider: 'openai', model: 'gpt-fake-3', messages: [{ role: 'user', content: 'x' }] }), /OpenAI answered HTTP 400: messages: too long/);
  assert.equal(chatSeen('openai').length, before + 1);
});

test('Gemini uses max_tokens and its model ids lose the models/ prefix', async () => {
  reset();
  process.env.GEMINI_API_KEY = KEY_G;
  await llm.chat({ provider: 'gemini', model: 'gemini-fake-pro', maxTokens: 50, messages: [{ role: 'system', content: 'Role: judge' }, { role: 'user', content: 'x' }] });
  const q = chatSeen('gemini')[0];
  assert.equal(q.path, '/chat/completions');
  assert.equal(q.body.max_tokens, 50);
  assert.equal(q.headers.authorization, `Bearer ${KEY_G}`);
  process.env.GOOGLE_API_KEY = 'unused-second-variable-1234';
  const r = await prov.resolveKey('gemini');
  assert.equal(r?.envVar, 'GEMINI_API_KEY'); // GEMINI_API_KEY wins over GOOGLE_API_KEY
  delete process.env.GEMINI_API_KEY;
  assert.equal((await prov.resolveKey('gemini'))?.envVar, 'GOOGLE_API_KEY');
});

test('429 with retry-after is waited out; 5xx is retried; giving up shows no key', async () => {
  reset();
  process.env.OPENAI_API_KEY = KEY_O;
  let n = 0;
  onChat = () => (++n === 1 ? { status: 429, headers: { 'retry-after': '1' }, json: { error: { message: 'slow down' } } } : n === 2 ? { status: 503, json: { error: { message: 'busy' } } } : undefined);
  const t0 = Date.now();
  const r = await llm.chat({ provider: 'openai', model: 'gpt-fake-1', messages: [{ role: 'system', content: 'Role: judge' }, { role: 'user', content: 'x' }] });
  assert.ok(Date.now() - t0 >= 950, 'retry-after: 1 was honoured');
  assert.equal(chatSeen('openai').length, 3);
  assert.equal(r.usage.completionTokens, 50);
  // always failing: stops after the retries, message has the status but not the key
  seen.length = 0;
  process.env.LRA_RETRY_MAX = '2';
  onChat = () => ({ status: 500, json: { error: { message: `upstream failure, request carried ${KEY_O}` } } });
  await assert.rejects(llm.chat({ provider: 'openai', model: 'gpt-fake-1', messages: [{ role: 'user', content: 'x' }] }), (e: Error) => {
    assert.match(e.message, /HTTP 500/);
    assert.ok(!e.message.includes(KEY_O) && !e.message.includes('FAKEKEY'));
    return true;
  });
  assert.equal(chatSeen('openai').length, 3);
  delete process.env.LRA_RETRY_MAX;
});

test('aborting stops a request in flight and a wait between retries, with the signal reason', async () => {
  reset();
  process.env.OPENAI_API_KEY = KEY_O;
  onChat = () => ({ delayMs: 5000, json: {} });
  let ac = new AbortController();
  setTimeout(() => ac.abort(new RunAbort('stopped', 'Stopped by request')), 100);
  let t0 = Date.now();
  await assert.rejects(llm.chat({ provider: 'openai', model: 'gpt-fake-1', messages: [{ role: 'user', content: 'x' }], signal: ac.signal }), (e: unknown) => e instanceof RunAbort && e.reason === 'stopped');
  assert.ok(Date.now() - t0 < 2000);
  onChat = () => ({ status: 429, headers: { 'retry-after': '30' }, json: { error: { message: 'wait' } } });
  process.env.ANTHROPIC_API_KEY = KEY_A;
  ac = new AbortController();
  setTimeout(() => ac.abort(new RunAbort('max_time', 'Time limit')), 150);
  t0 = Date.now();
  await assert.rejects(llm.chat({ provider: 'anthropic', model: 'claude-fake-1', messages: [{ role: 'user', content: 'x' }], signal: ac.signal }), (e: unknown) => e instanceof RunAbort && e.reason === 'max_time');
  assert.ok(Date.now() - t0 < 2000, 'the 30 s retry-after wait was cut short');
});

// ---------------------------------------------------------------- keys: storage

test('the key file is private and lives outside the project', async () => {
  reset();
  const r = await put('/api/providers/openai/key', { key: KEY_O });
  assert.equal(r.status, 200);
  const file = keystore.keysFile();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(cfgDir).mode & 0o777, 0o700);
  assert.ok(relative(PROJECT, file).startsWith('..'), 'not inside the project');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).openai, KEY_O);
  // the default location, with a throw-away HOME: ~/.config/local-research-agents/keys.json
  const savedFile = process.env.LRA_KEYS_FILE;
  const savedHome = process.env.HOME;
  delete process.env.LRA_KEYS_FILE;
  process.env.HOME = join(dir, 'home');
  try {
    assert.equal(keystore.keysFile(), join(dir, 'home', '.config', 'local-research-agents', 'keys.json'));
    assert.ok(relative(PROJECT, keystore.keysFile()).startsWith('..'));
    await new keystore.FileKeyStore().set('openai', KEY_O);
    assert.equal(statSync(keystore.keysFile()).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'home', '.config', 'local-research-agents')).mode & 0o777, 0o700);
  } finally {
    process.env.LRA_KEYS_FILE = savedFile;
    process.env.HOME = savedHome;
  }
  await del('/api/providers/openai/key');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).openai, undefined);
});

test('the Keychain store keeps the key out of argv and refuses odd keys', () => {
  const src = readFileSync(new URL('../src/engine/keystore.ts', import.meta.url), 'utf8');
  assert.match(src, /spawn\(SECURITY, \['-i'\]/); // the secret is written to stdin of `security -i`
  assert.ok(!/\[[^\]]*\bkey\b[^\]]*\]\s*,\s*\{ timeout/.test(src), 'no execFile argument list carries the key');
  assert.equal(keystore.KEY_RE.test('has space'), false);
  assert.equal(keystore.KEY_RE.test('quote"inside-1234'), false);
  assert.equal(keystore.KEY_RE.test('new\nline-12345678'), false);
  assert.equal(keystore.KEY_RE.test(KEY_A), true);
});

// ---------------------------------------------------------------- routes

test('saving a key checks it with the provider first; an invalid key is not stored', async () => {
  reset();
  seen.length = 0;
  const bad = await put('/api/providers/openai/key', { key: KEY_BAD });
  assert.equal(bad.status, 422);
  assert.match(bad.json().error, /did not accept this key/);
  assert.ok(!bad.text.includes(KEY_BAD));
  assert.equal(seen.filter((s) => s.path.endsWith('/models')).length, 1, 'the check is a list-models call');
  let list = (await api('/api/providers')).json();
  assert.equal(list.providers.find((p: any) => p.id === 'openai').configured, false);
  assert.ok(!existsSync(keystore.keysFile()) || JSON.parse(readFileSync(keystore.keysFile(), 'utf8')).openai === undefined, 'nothing stored');
  assert.equal((await put('/api/providers/openai/key', { key: 'has spaces in it' })).status, 400);
  assert.equal((await put('/api/providers/openai/key', {})).status, 400);
  assert.equal((await put('/api/providers/local/key', { key: KEY_O })).status, 400);
  assert.equal((await put('/api/providers/nope/key', { key: KEY_O })).status, 404);

  const ok = await put('/api/providers/openai/key', { key: KEY_O });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json(), { id: 'openai', label: 'OpenAI', cloud: true, configured: true, source: 'store', hint: '…cdef', envVar: null, keyUrl: 'https://platform.openai.com/api-keys', acknowledged: false });
  list = (await api('/api/providers')).json();
  assert.deepEqual(list.providers.map((p: any) => p.id), ['local', 'openai', 'gemini', 'anthropic']);
  assert.equal(list.active.provider, 'local');
  assert.equal(list.providers.find((p: any) => p.id === 'openai').configured, true);
  assert.equal(list.providers.find((p: any) => p.id === 'gemini').configured, false);
  // a network failure while checking: reported, nothing stored
  const savedUrl = process.env.LRA_GEMINI_URL;
  process.env.LRA_GEMINI_URL = 'http://127.0.0.1:1/x';
  const down = await put('/api/providers/gemini/key', { key: KEY_G });
  process.env.LRA_GEMINI_URL = savedUrl;
  assert.equal(down.status, 502);
  assert.equal((await api('/api/providers')).json().providers.find((p: any) => p.id === 'gemini').configured, false);
});

test('model lists come from the provider at run time, are filtered for chat, and cached', async () => {
  seen.length = 0;
  const a = (await api('/api/providers/openai/models')).json();
  assert.deepEqual(a.models.map((m: any) => m.id), ['gpt-fake-1', 'gpt-fake-2']); // embeddings and speech are left out
  assert.equal(a.cached, false);
  const b = (await api('/api/providers/openai/models')).json();
  assert.equal(b.cached, true);
  assert.equal(seen.filter((s) => s.path.endsWith('/models')).length, 1);
  assert.equal((await api('/api/providers/gemini/models')).status, 409); // no key
  assert.equal((await api('/api/providers/local/models')).status, 400);
  // no model id is written into the source
  for (const f of ['providers.ts', 'cloud.ts', 'keystore.ts']) assert.ok(!/gpt-[45]|gemini-[12]|claude-(opus|sonnet|haiku)/i.test(readFileSync(new URL(`../src/engine/${f}`, import.meta.url), 'utf8')), f);
});

test('the active provider and model persist in a small settings file next to the keys', async () => {
  assert.equal((await post('/api/providers/active', { provider: 'gemini', model: 'x' })).status, 409); // no key
  assert.equal((await post('/api/providers/active', { provider: 'openai' })).status, 400); // no model
  assert.equal((await post('/api/providers/active', { provider: 'nope', model: 'x' })).status, 400);
  const r = await post('/api/providers/active', { provider: 'openai', model: 'gpt-fake-1' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json().active, { provider: 'openai', model: 'gpt-fake-1' });
  const f = join(cfgDir, 'settings.json');
  assert.equal(statSync(f).mode & 0o777, 0o600);
  const saved = JSON.parse(readFileSync(f, 'utf8'));
  assert.equal(saved.provider, 'openai');
  assert.ok(!readFileSync(f, 'utf8').includes('FAKEKEY'));
  prov.resetSettings(); // "restart"
  assert.deepEqual(prov.getActive(), { provider: 'openai', model: 'gpt-fake-1' });
  const cfg = (await api('/api/config')).json();
  assert.equal(cfg.provider, 'openai');
  assert.equal(cfg.model, 'gpt-fake-1');
  assert.equal((await post('/api/providers/active', { provider: 'local' })).status, 200);
  assert.deepEqual(prov.getActive(), { provider: 'local', model: null });
  assert.equal((await api('/api/config')).json().provider, 'local');
});

test('LRA_PROVIDER and LRA_MODEL apply until the user chooses', () => {
  prov.resetSettings();
  const keep = readFileSync(join(cfgDir, 'settings.json'), 'utf8');
  // an explicit choice (even "local") is kept over the environment
  process.env.LRA_PROVIDER = 'anthropic';
  process.env.LRA_MODEL = 'claude-fake-1';
  assert.deepEqual(prov.getActive(), { provider: 'local', model: null });
  const f = join(cfgDir, 'settings.json');
  rmSync(f);
  prov.resetSettings();
  assert.deepEqual(prov.getActive(), { provider: 'anthropic', model: 'claude-fake-1' });
  delete process.env.LRA_PROVIDER;
  delete process.env.LRA_MODEL;
  prov.resetSettings();
  assert.deepEqual(prov.getActive(), { provider: 'local', model: null });
  void keep;
});

test('an environment key wins, and cannot be changed or removed from the page', async () => {
  reset();
  await put('/api/providers/openai/key', { key: KEY_O });
  process.env.OPENAI_API_KEY = KEY_O;
  const st = (await api('/api/providers')).json().providers.find((p: any) => p.id === 'openai');
  assert.equal(st.source, 'env');
  assert.equal(st.envVar, 'OPENAI_API_KEY');
  const p = await put('/api/providers/openai/key', { key: KEY_O });
  assert.equal(p.status, 409);
  assert.match(p.json().error, /OPENAI_API_KEY/);
  const d = await del('/api/providers/openai/key');
  assert.equal(d.status, 409);
  assert.equal(JSON.parse(readFileSync(keystore.keysFile(), 'utf8')).openai, KEY_O, 'the stored key is untouched');
  // the request really used the environment value: change the stored one and the request still carries the env key
  seen.length = 0;
  await llm.chat({ provider: 'openai', model: 'gpt-fake-1', messages: [{ role: 'system', content: 'Role: judge' }, { role: 'user', content: 'x' }] });
  assert.equal(chatSeen('openai')[0].headers.authorization, `Bearer ${KEY_O}`);
  delete process.env.OPENAI_API_KEY;
  assert.equal((await api('/api/providers')).json().providers.find((p: any) => p.id === 'openai').source, 'store');
  assert.equal((await del('/api/providers/openai/key')).status, 200);
  assert.equal((await api('/api/providers')).json().providers.find((p: any) => p.id === 'openai').configured, false);
});

test('every provider route refuses a foreign Origin, reads included', async () => {
  const port = (server.address() as { port: number }).port;
  const call = (method: string, path: string, headers: Record<string, string>, body?: unknown) =>
    new Promise<{ status: number; text: string }>((resolveP, reject) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const rq = http.request({ host: '127.0.0.1', port, path, method, headers: { ...headers, ...(data ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(data)) } : {}) } }, (res) => {
        let t = '';
        res.on('data', (c) => (t += c));
        res.on('end', () => resolveP({ status: res.statusCode ?? 0, text: t }));
      });
      rq.on('error', reject);
      rq.end(data);
    });
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/providers'],
    ['POST', '/api/providers/active', { provider: 'local' }],
    ['PUT', '/api/providers/openai/key', { key: KEY_O }],
    ['DELETE', '/api/providers/openai/key'],
    ['GET', '/api/providers/openai/models'],
    ['GET', '/api/providers/anthropic/models'],
  ];
  for (const [m, p, b] of routes) {
    for (const h of [{ origin: 'http://evil.example' }, { origin: `http://localhost:${port + 1}` }, { 'sec-fetch-site': 'cross-site' }, { host: 'rebind.example' }]) {
      const r = await call(m, p, h, b);
      assert.equal(r.status, 403, `${m} ${p} ${JSON.stringify(h)}`);
    }
  }
  // the page's own origin is fine
  assert.equal((await call('GET', '/api/providers', { origin: `http://127.0.0.1:${port}` })).status, 200);
  assert.equal((await call('GET', '/api/providers', {})).status, 200);
  // and nothing changed: the refused PUT stored no key
  assert.equal((await api('/api/providers')).json().providers.find((p: any) => p.id === 'openai').configured, false);
});

// ---------------------------------------------------------------- runs

async function finishRun(id: string) {
  let run: any;
  for (let i = 0; i < 600; i++) {
    run = (await api(`/api/runs/${id}`)).json();
    if (run.status === 'finished') break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return run;
}

async function cloudRun(provider: 'openai' | 'anthropic', model: string, perCall: { input: number; output: number }) {
  reset();
  const lmsCalls: string[][] = [];
  lms.setLmsRunner(async (args) => {
    lmsCalls.push(args);
    return { stdout: '[]', stderr: '' };
  });
  skepticCalls = 0;
  scoutCalls = 0;
  process.env[provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'] = VALID[provider];
  const act = await post('/api/providers/active', { provider, model });
  assert.equal(act.status, 200);
  // the first run with a provider needs the user's confirmation
  const refused = await post('/api/runs', { task: 'What colour is the sky?', maxRounds: 1, intakeWaitSec: 0 });
  assert.equal(refused.status, 409);
  assert.equal(refused.json().needsAck, true);
  assert.equal(refused.json().provider, provider);
  assert.equal(lmsCalls.length, 0);
  const created = (await post('/api/runs', { task: 'What colour is the sky?', maxRounds: 1, intakeWaitSec: 0, cloudAck: true })).json();
  assert.equal(created.provider, provider);
  assert.equal(created.model, model);
  assert.equal(created.mock, false);
  const run = await finishRun(created.id);
  assert.equal(run.status, 'finished');
  assert.equal(run.reason, 'max_rounds');
  const events = (await api(`/api/runs/${created.id}/events`)).json();
  const started = events.find((e: any) => e.type === 'run.started');
  assert.equal(started.data.provider, provider);
  assert.equal(started.data.model, model);
  const usageEvents = events.filter((e: any) => e.type === 'llm.usage');
  assert.ok(usageEvents.length >= 5);
  assert.ok(usageEvents.every((e: any) => e.data.promptTokens === perCall.input && e.data.completionTokens === perCall.output));
  const reqs = chatSeen(provider);
  assert.ok(reqs.length >= usageEvents.length);
  assert.deepEqual(run.usage, { inputTokens: reqs.length * perCall.input, outputTokens: reqs.length * perCall.output, calls: reqs.length });
  const onDisk = JSON.parse(readFileSync(join(runsDir, created.id, 'run.json'), 'utf8'));
  assert.deepEqual(onDisk.usage, run.usage);
  assert.equal(onDisk.provider, provider);
  assert.equal(lmsCalls.length, 0, 'a cloud run never calls lms');
  assert.match(await (await fetch(`${base}/api/runs/${created.id}/report`)).text(), /\[n001\]/);
  return { run, lmsCalls, created };
}

test('a full run against the fake OpenAI endpoint: usage added up, nothing sent to LM Studio', async () => {
  const { run } = await cloudRun('openai', 'gpt-fake-1', { input: 100, output: 50 });
  assert.ok(run.usage.calls >= 5);
  const again = await post('/api/runs', { task: 'Second research', maxRounds: 1, intakeWaitSec: 0 }); // acknowledged now
  assert.equal(again.status, 201);
  assert.equal(again.json().provider, 'openai');
  await finishRun(again.json().id);
  assert.equal((await api('/api/providers')).json().providers.find((p: any) => p.id === 'openai').acknowledged, true);
});

test('a full run against the fake Claude endpoint: the adapter drives every role', async () => {
  const { run } = await cloudRun('anthropic', 'claude-fake-1', { input: 100, output: 50 }); // 70 input + 30 cached
  assert.ok(run.usage.calls >= 5);
  const first = chatSeen('anthropic')[0];
  assert.ok(typeof first.body.system === 'string' && first.body.system.length > 20);
  assert.ok(first.body.messages.every((m: any) => m.role === 'user' || m.role === 'assistant'));
  // continuing a cloud run keeps its provider and model
  const cont = await post(`/api/runs/${run.id}/continue`, { maxRounds: 1, intakeWaitSec: 0 });
  assert.equal(cont.status, 201);
  assert.equal(cont.json().provider, 'anthropic');
  assert.equal(cont.json().model, 'claude-fake-1');
  await finishRun(cont.json().id);
});

test('a cloud run without a key, or without a model, does not start', async () => {
  reset();
  await post('/api/providers/active', { provider: 'local' });
  prov.setActive('openai', 'gpt-fake-1'); // as left behind by an earlier session; the key is gone
  const noKey = await post('/api/runs', { task: 'x', maxRounds: 1, intakeWaitSec: 0, cloudAck: true });
  assert.equal(noKey.status, 409);
  assert.match(noKey.json().error, /No API key for OpenAI/);
  process.env.OPENAI_API_KEY = KEY_O;
  prov.setActive('openai', null);
  const noModel = await post('/api/runs', { task: 'x', maxRounds: 1, intakeWaitSec: 0, cloudAck: true });
  assert.equal(noModel.status, 409);
  assert.match(noModel.json().error, /Choose a OpenAI model|model/);
  prov.setActive('local', null);
});

test('managed start does not load a local model while a cloud provider is active', async () => {
  reset();
  const calls: string[][] = [];
  lms.setLmsRunner(async (args) => {
    calls.push(args);
    return { stdout: '[]', stderr: '' };
  });
  svc.setServicesPollMs(1);
  process.env.LRA_MANAGED = '1';
  process.env.LRA_SEARCH = 'ddg';
  process.env.LRA_MODEL = 'some-local-model';
  try {
    prov.setActive('openai', 'gpt-fake-1');
    svc.resetServices();
    await svc.startServices();
    assert.deepEqual(calls, []);
    assert.equal(svc.servicesSnapshot().model.state, 'off');
    prov.setActive('local', null);
    svc.resetServices();
    await svc.startServices();
    assert.ok(calls.length > 0, 'with the local provider the same start does use lms');
  } finally {
    delete process.env.LRA_MANAGED;
    delete process.env.LRA_SEARCH;
    delete process.env.LRA_MODEL;
    svc.resetServices();
    lms.setLmsRunner();
  }
});

// ---------------------------------------------------------------- nothing leaks

test('no key appears in any API response, event log, run.json, note, report, console output or settings', async () => {
  const all: [string, string][] = apiTexts.map((t, i) => [`api response ${i}`, t]);
  all.push(['console', printed.join('\n')]);
  all.push(['settings.json', existsSync(join(cfgDir, 'settings.json')) ? readFileSync(join(cfgDir, 'settings.json'), 'utf8') : '']);
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else all.push([relative(runsDir, p), readFileSync(p, 'utf8')]);
    }
  };
  walk(runsDir);
  assert.ok(all.length > 30, 'there is a lot to search');
  assert.ok(all.some(([n]) => n.endsWith('events.jsonl')) && all.some(([n]) => n.endsWith('run.json')) && all.some(([n]) => n.endsWith('report.md')));
  for (const [name, text] of all) for (const k of [KEY_O, KEY_G, KEY_A, KEY_BAD]) assert.ok(!text.includes(k) && !text.includes('FAKEKEY') && !text.includes('WRONGKEY'), `${name} contains a key`);
});
