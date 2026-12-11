// Inference parameters: what the engine reads from LRA_TEMPERATURE and LRA_MAX_REPLY, how they change a model call,
// and the Settings entries for them. Uses a throw-away config file and a fake OpenAI-compatible server.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-inference-'));
process.env.LRA_LMS_BIN = '/nonexistent/lms';
delete process.env.LRA_TEMPERATURE;
delete process.env.LRA_MAX_REPLY;

const { temperatureSetting, maxTokensSetting, withInference } = await import('../src/engine/inference.ts');
const st = await import('../src/engine/settings.ts');
const { chat } = await import('../src/engine/llm.ts');

const bodies: Record<string, unknown>[] = [];
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    bodies.push(JSON.parse(body));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
});
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
});
after(() => {
  fake.closeAllConnections();
  fake.close();
  delete process.env.LRA_TEMPERATURE;
  delete process.env.LRA_MAX_REPLY;
  rmSync(dir, { recursive: true, force: true });
});

test('the settings are read strictly: unset, empty, out of range and not-a-number all mean "not set"', () => {
  assert.equal(temperatureSetting({}), null);
  assert.equal(temperatureSetting({ LRA_TEMPERATURE: ' ' }), null);
  assert.equal(temperatureSetting({ LRA_TEMPERATURE: '0' }), 0);
  assert.equal(temperatureSetting({ LRA_TEMPERATURE: ' 0.7 ' }), 0.7);
  assert.equal(temperatureSetting({ LRA_TEMPERATURE: '2' }), 2);
  for (const bad of ['2.1', '-0.1', 'warm', '0,7', '1e1', '.5']) assert.equal(temperatureSetting({ LRA_TEMPERATURE: bad }), null, bad);
  assert.equal(maxTokensSetting({}), null);
  assert.equal(maxTokensSetting({ LRA_MAX_REPLY: '4096' }), 4096);
  for (const bad of ['255', '200001', '1024.5', 'many', '-1', '0']) assert.equal(maxTokensSetting({ LRA_MAX_REPLY: bad }), null, bad);
});

test('withInference: nothing set leaves the call alone; a temperature replaces the engine\'s; a cap never raises the engine\'s own', () => {
  const call = { temperature: 0.2, maxTokens: 600, model: 'm' };
  assert.equal(withInference(call, {}), call);
  assert.deepEqual(withInference(call, { LRA_TEMPERATURE: '0.7' }), { temperature: 0.7, maxTokens: 600, model: 'm' });
  assert.deepEqual(withInference({ model: 'm' }, { LRA_TEMPERATURE: '0' }), { model: 'm', temperature: 0 });
  assert.deepEqual(withInference(call, { LRA_MAX_REPLY: '4096' }), { temperature: 0.2, maxTokens: 600, model: 'm' });
  assert.deepEqual(withInference(call, { LRA_MAX_REPLY: '300' }), { temperature: 0.2, maxTokens: 300, model: 'm' });
  assert.deepEqual(withInference({ model: 'm' }, { LRA_MAX_REPLY: '4096' }), { model: 'm', maxTokens: 4096 });
  assert.equal(call.maxTokens, 600); // the caller's object is not changed
});

test('chat() sends the engine\'s values when nothing is set and the person\'s when it is', async () => {
  const msgs = [{ role: 'user' as const, content: 'hi' }];
  await chat({ model: 'm', messages: msgs, temperature: 0.2 });
  assert.equal(bodies.at(-1)?.temperature, 0.2);
  assert.equal('max_tokens' in (bodies.at(-1) as object), false);
  await chat({ model: 'm', messages: msgs });
  assert.equal(bodies.at(-1)?.temperature, 0.3);

  process.env.LRA_TEMPERATURE = '0.7';
  process.env.LRA_MAX_REPLY = '2000';
  await chat({ model: 'm', messages: msgs, temperature: 0.2 });
  assert.equal(bodies.at(-1)?.temperature, 0.7);
  assert.equal(bodies.at(-1)?.max_tokens, 2000);
  await chat({ model: 'm', messages: msgs, maxTokens: 600 });
  assert.equal(bodies.at(-1)?.max_tokens, 600);
  delete process.env.LRA_TEMPERATURE;
  delete process.env.LRA_MAX_REPLY;
});

test('Settings: both are empty by default, are validated, written to the file and removed again by null', () => {
  const ctx = { path: join(dir, 'a.config'), env: {} as NodeJS.ProcessEnv, supplied: new Set<string>() };
  const snap = st.readSettings(ctx);
  assert.equal(snap.settings.LRA_TEMPERATURE.value, null);
  assert.equal(snap.settings.LRA_MAX_REPLY.value, null);
  assert.deepEqual([snap.limits.temperatureMax, snap.limits.maxTokensMin, snap.limits.maxTokensMax], [2, 256, 200000]);

  const w = st.writeSettings({ LRA_TEMPERATURE: 0.666, LRA_MAX_REPLY: 4096 }, ctx);
  assert.deepEqual(w.changed.sort(), ['LRA_MAX_REPLY', 'LRA_TEMPERATURE']);
  assert.equal(w.snapshot.settings.LRA_TEMPERATURE.value, 0.67);
  assert.equal(w.snapshot.settings.LRA_MAX_REPLY.value, 4096);
  assert.equal(readFileSync(ctx.path, 'utf8'), 'LRA_TEMPERATURE=0.67\nLRA_MAX_REPLY=4096\n');
  assert.equal(temperatureSetting(ctx.env), 0.67); // the engine reads it from the next call on
  assert.equal(maxTokensSetting(ctx.env), 4096);

  assert.equal(st.writeSettings({ LRA_TEMPERATURE: 0 }, ctx).snapshot.settings.LRA_TEMPERATURE.value, 0);
  assert.equal(temperatureSetting(ctx.env), 0);

  for (const bad of [{ LRA_TEMPERATURE: 2.5 }, { LRA_TEMPERATURE: '0.7' }, { LRA_TEMPERATURE: -1 }, { LRA_MAX_REPLY: 100 }, { LRA_MAX_REPLY: 1000.5 }, { LRA_MAX_REPLY: '4096' }]) {
    assert.throws(() => st.writeSettings(bad, ctx), (e: unknown) => e instanceof st.SettingsError && e.status === 400, JSON.stringify(bad));
  }

  const back = st.writeSettings({ LRA_TEMPERATURE: null, LRA_MAX_REPLY: null }, ctx);
  assert.equal(back.snapshot.settings.LRA_TEMPERATURE.value, null);
  assert.equal(readFileSync(ctx.path, 'utf8'), '');
  assert.equal(temperatureSetting(ctx.env), null);
  assert.equal(maxTokensSetting(ctx.env), null);
});

test('Settings: a variable set outside the file locks the field and shows its value', () => {
  const ctx = { path: join(dir, 'b.config'), env: { LRA_TEMPERATURE: '0.6' } as NodeJS.ProcessEnv, supplied: new Set<string>() };
  const s = st.readSettings(ctx).settings.LRA_TEMPERATURE;
  assert.equal(s.locked, true);
  assert.equal(s.value, 0.6);
  assert.throws(() => st.writeSettings({ LRA_TEMPERATURE: 0.2 }, ctx), (e: unknown) => e instanceof st.SettingsError && e.status === 409);
});
