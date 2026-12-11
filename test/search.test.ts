// Search engines: Brave Search with the person's own key, and the fallback from one engine to the next.
// Brave and SearXNG are small local servers; DuckDuckGo is a fake fetch. No test reaches the network.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

for (const k of ['LRA_SEARCH', 'LRA_SEARCH_FALLBACK', 'LRA_SEARXNG_URL', 'LRA_MANAGED', 'BRAVE_API_KEY', 'LRA_KEYS_FILE', 'LRA_KEYSTORE', 'LRA_CONFIG']) delete process.env[k];

const tools = await import('../src/engine/tools.ts');
const brave = await import('../src/engine/brave.ts');
const services = await import('../src/engine/services.ts');
const { setKeyStore, MemoryKeyStore } = await import('../src/engine/keystore.ts');
const { createServer } = await import('../src/server.ts');

const GOOD = 'BSAgoodkey1234567890';
interface Hit { path: string; token: string | undefined; at: number }
let braveHits: Hit[] = [];
let braveStatus = 200;
let searxHits = 0;
let searxMode: 'ok' | '429' | 'down' = 'ok';
let ddgHits = 0;
let ddgStatus = 200;

const braveSrv = http.createServer((req, res) => {
  const token = req.headers['x-subscription-token'] as string | undefined;
  braveHits.push({ path: req.url ?? '', token, at: Date.now() });
  if (token !== GOOD) { res.writeHead(422, { 'content-type': 'application/json' }); return void res.end('{"error":{"code":"SUBSCRIPTION_TOKEN_INVALID"}}'); }
  if (braveStatus !== 200) { res.writeHead(braveStatus, { 'content-type': 'application/json' }); return void res.end('{}'); }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ web: { results: [
    { title: 'A <strong>bold</strong> title', url: 'https://example.org/a', description: 'First &amp; <strong>best</strong>', page_age: '2026-03-04T10:00:00' },
    { title: 'No url', description: 'x' },
    { title: 'Script', url: 'javascript:alert(1)' },
    { title: 'Second', url: 'https://example.com/b', description: 'Other' },
  ] } }));
});
const searxSrv = http.createServer((_req, res) => {
  searxHits++;
  if (searxMode === '429') { res.writeHead(429); return void res.end(); }
  res.writeHead(200, { 'content-type': 'application/json' });
  if (searxMode === 'down') return void res.end(JSON.stringify({ results: [], unresponsive_engines: [['google', 'CAPTCHA']] }));
  res.end(JSON.stringify({ results: [{ title: 'From SearXNG', url: 'https://example.net/s', content: 'snip' }] }));
});
const app = createServer();
let appUrl = '';
const realFetch = globalThis.fetch;

before(async () => {
  for (const s of [braveSrv, searxSrv, app]) await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
  process.env.LRA_BRAVE_URL = `http://127.0.0.1:${(braveSrv.address() as AddressInfo).port}`;
  process.env.LRA_SEARXNG_URL = `http://127.0.0.1:${(searxSrv.address() as AddressInfo).port}`;
  appUrl = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  // DuckDuckGo is the only host that is faked in fetch; everything else is a real request to the local servers
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const u = String(input instanceof URL ? input.href : input);
    if (!u.includes('duckduckgo.com')) return realFetch(input as URL, init);
    ddgHits++;
    if (ddgStatus !== 200) return new Response('', { status: ddgStatus });
    const rows = Array.from({ length: 9 }, (_, i) => `<a class="result__a" href="https://site${i}.example/p">DDG ${i}</a><a class="result__snippet">s${i}</a>`).join('');
    return new Response(`<html>${rows}</html>`, { status: 200 });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  for (const s of [braveSrv, searxSrv, app]) { s.closeAllConnections(); s.close(); }
  setKeyStore();
  for (const k of ['LRA_BRAVE_URL', 'LRA_SEARXNG_URL', 'LRA_SEARCH', 'LRA_SEARCH_FALLBACK', 'BRAVE_API_KEY']) delete process.env[k];
});
beforeEach(() => {
  setKeyStore(new MemoryKeyStore());
  brave.forgetBraveKey();
  services.resetServices();
  tools.setBackoffMs(1);
  tools.setBraveIntervalMs(0);
  tools.setSearchCoolMs(0);
  braveHits = [];
  braveStatus = 200;
  searxHits = 0;
  searxMode = 'ok';
  ddgHits = 0;
  ddgStatus = 200;
  delete process.env.BRAVE_API_KEY;
  delete process.env.LRA_SEARCH_FALLBACK;
  process.env.LRA_SEARCH = 'brave';
});

test('the Brave key is checked before it is stored, and never comes back', async () => {
  await assert.rejects(brave.saveBraveKey('BSAwrongkey000000000'), (e: Error & { status: number }) => e.status === 422 && /did not accept/.test(e.message) && !e.message.includes('BSAwrong'));
  assert.equal((await brave.braveStatus()).configured, false, 'a key that failed is not stored');
  await assert.rejects(brave.saveBraveKey('has spaces in it'), (e: Error & { status: number }) => e.status === 400);
  await brave.saveBraveKey(`  ${GOOD}  `);
  const s = await brave.braveStatus();
  assert.deepEqual({ configured: s.configured, source: s.source, hint: s.hint, envVar: s.envVar }, { configured: true, source: 'store', hint: '…7890', envVar: null });
  assert.ok(!JSON.stringify(s).includes(GOOD));
  await brave.removeBraveKey();
  assert.equal((await brave.braveStatus()).configured, false);
});

test('a key from the environment wins and cannot be changed from the page', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  const s = await brave.braveStatus();
  assert.deepEqual([s.configured, s.source, s.envVar], [true, 'env', 'BRAVE_API_KEY']);
  await assert.rejects(brave.saveBraveKey(GOOD), (e: Error & { status: number }) => e.status === 409);
  await assert.rejects(brave.removeBraveKey(), (e: Error & { status: number }) => e.status === 409);
});

test('Brave results: tags and entities are removed, rows without a web address are dropped, the date is kept', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  const r = await tools.webSearch('what is new');
  assert.deepEqual(r, [
    { title: 'A bold title', url: 'https://example.org/a', snippet: 'First & best', published: '2026-03-04' },
    { title: 'Second', url: 'https://example.com/b', snippet: 'Other' },
  ]);
  assert.equal(braveHits.length, 1);
  assert.match(braveHits[0].path, /^\/res\/v1\/web\/search\?q=what\+is\+new&count=20$/);
  assert.equal(braveHits[0].token, GOOD);
  assert.equal(ddgHits + searxHits, 0);
});

test('the order: the chosen engine, then the others that are set up, DuckDuckGo last', async () => {
  delete process.env.LRA_SEARXNG_URL;
  assert.deepEqual(await tools.searchOrder(), ['ddg'], 'Brave chosen without a key is left out');
  process.env.BRAVE_API_KEY = GOOD;
  assert.deepEqual(await tools.searchOrder(), ['brave', 'ddg']);
  process.env.LRA_SEARCH = 'ddg';
  assert.deepEqual(await tools.searchOrder(), ['ddg', 'brave']);
  process.env.LRA_SEARCH = 'searxng';
  assert.deepEqual(await tools.searchOrder(), ['searxng', 'brave', 'ddg']);
  services.setSearchProvider('ddg'); // a managed session found the container is not there
  assert.deepEqual(await tools.searchOrder(), ['brave', 'ddg']);
  services.setSearchProvider('searxng');
  process.env.LRA_SEARCH = 'ddg';
  assert.deepEqual(await tools.searchOrder(), ['searxng', 'brave', 'ddg'], 'a container that is ready goes first');
  process.env.LRA_SEARCH_FALLBACK = '0';
  assert.deepEqual(await tools.searchOrder(), ['searxng']);
  process.env.LRA_SEARXNG_URL = `http://127.0.0.1:${(searxSrv.address() as AddressInfo).port}`;
});

test('a rate-limited engine hands over to the next one and says so; the failed one is passed over for a while', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  braveStatus = 429;
  tools.setSearchCoolMs(60_000);
  const said: string[] = [];
  const r = await tools.webSearch('q1', (m) => said.push(m));
  assert.equal(r[0].title, 'From SearXNG');
  assert.equal(braveHits.length, 2, 'one retry, then the next engine');
  assert.match(said.join('\n'), /Brave Search answered HTTP 429; waiting[\s\S]*Brave Search failed \(.*rate-limiting.*\); trying SearXNG/);
  await tools.webSearch('q2');
  assert.equal(braveHits.length, 2, 'Brave is not asked again while it is paused');
  assert.equal(searxHits, 2);
  tools.setSearchCoolMs(0);
  braveStatus = 200;
  assert.equal((await tools.webSearch('q3'))[0].title, 'A bold title', 'and it is used again afterwards');
});

test('every engine failing is reported as rate-limited when one of them said so', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  braveStatus = 500;
  searxMode = 'down';
  ddgStatus = 202;
  const said: string[] = [];
  await assert.rejects(tools.webSearch('q', (m) => said.push(m)), (e: Error) => e instanceof tools.SearchRateLimited && /SearXNG: no engine answered \(google CAPTCHA\)/.test(e.message));
  assert.match(said.join('\n'), /Brave Search failed \(Brave Search answered HTTP 500\); trying SearXNG[\s\S]*SearXNG failed[\s\S]*trying DuckDuckGo/);
  assert.equal(ddgHits, 2);
  ddgStatus = 200;
  assert.equal((await tools.webSearch('q')).length, 9, 'with everything paused the engines are still asked');
});

test('with the fallback off only the chosen engine is asked', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  process.env.LRA_SEARCH_FALLBACK = '0';
  braveStatus = 500;
  await assert.rejects(tools.webSearch('q'), /Brave Search answered HTTP 500/);
  assert.equal(searxHits + ddgHits, 0);
});

test('a key Brave refuses during a run falls back, and the message has no key in it', async () => {
  process.env.BRAVE_API_KEY = 'BSArevoked0000000000';
  delete process.env.LRA_SEARXNG_URL;
  const said: string[] = [];
  const r = await tools.webSearch('q', (m) => said.push(m));
  assert.equal(r.length, 9);
  assert.match(said[0], /Brave Search failed \(Brave Search answered HTTP 422\); trying DuckDuckGo/);
  assert.ok(!said.join(' ').includes('BSArevoked'));
  process.env.LRA_SEARXNG_URL = `http://127.0.0.1:${(searxSrv.address() as AddressInfo).port}`;
});

test('Brave requests keep their distance when two searches start at once', async () => {
  process.env.BRAVE_API_KEY = GOOD;
  tools.setBraveIntervalMs(120);
  await Promise.all([tools.webSearch('a'), tools.webSearch('b'), tools.webSearch('c')]);
  const gaps = braveHits.slice(1).map((h, i) => h.at - braveHits[i].at);
  assert.equal(braveHits.length, 3);
  assert.ok(gaps.every((g) => g >= 100), `gaps ${gaps.join(', ')}`);
});

test('/api/search: the state, saving and removing the key, and no key in any answer', async () => {
  const get = async () => (await realFetch(appUrl + '/api/search')).json() as Promise<Record<string, any>>;
  let s = await get();
  assert.deepEqual([s.chosen, s.order, s.fallback, s.brave.configured], ['brave', ['searxng', 'ddg'], true, false]);
  let r = await realFetch(appUrl + '/api/search/brave/key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'BSAwrongkey000000000' }) });
  assert.equal(r.status, 422);
  r = await realFetch(appUrl + '/api/search/brave/key', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: GOOD }) });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.ok(!text.includes(GOOD));
  s = JSON.parse(text);
  assert.deepEqual([s.order, s.brave.configured, s.brave.hint], [['brave', 'searxng', 'ddg'], true, '…7890']);
  assert.equal(((await (await realFetch(appUrl + '/api/config')).json()) as { search: string }).search, 'brave');
  r = await realFetch(appUrl + '/api/search/brave/key', { method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ key: GOOD }) });
  assert.equal(r.status, 403);
  r = await realFetch(appUrl + '/api/search/brave/key', { method: 'DELETE' });
  assert.equal(((await r.json()) as { brave: { configured: boolean } }).brave.configured, false);
});

test('settings: Brave is a valid engine and the fallback is a switch that is on by default', async () => {
  const st = await import('../src/engine/settings.ts');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'lra-test-search-'));
  try {
    const ctx = { path: join(dir, 'lra.config'), env: {} as NodeJS.ProcessEnv, supplied: new Set<string>() };
    assert.equal(st.readSettings(ctx).settings.LRA_SEARCH_FALLBACK.value, true);
    st.writeSettings({ LRA_SEARCH: 'brave', LRA_SEARCH_FALLBACK: false }, ctx);
    assert.equal(readFileSync(ctx.path, 'utf8'), 'LRA_SEARCH=brave\nLRA_SEARCH_FALLBACK=0\n');
    assert.equal(ctx.env.LRA_SEARCH_FALLBACK, '0', 'read on every search: applies at once');
    st.writeSettings({ LRA_SEARCH_FALLBACK: true }, ctx);
    assert.equal(readFileSync(ctx.path, 'utf8'), 'LRA_SEARCH=brave\n');
    assert.throws(() => st.writeSettings({ LRA_SEARCH: 'google' }, ctx), /"searxng", "brave" or "ddg"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
