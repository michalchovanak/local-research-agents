import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities, extractTitle, fetchPage, htmlToText, isPrivateAddress, parseDdgHtml } from '../src/engine/tools.ts';
import { extractJson, extractJsonAll } from '../src/engine/json.ts';
import { parseNote, serializeNote } from '../src/engine/store.ts';

test('isPrivateAddress: table', () => {
  const blocked = [
    '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.255',
    '192.0.0.1', '198.18.0.1', '224.0.0.1', '240.0.0.1', '255.255.255.255',
    '::', '::1', '[::1]', 'fe80::1', 'fe80::1%en0', 'febf::1', 'fc00::1', 'fd12:3456:789a::1',
    'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.1.2.3', '::ffff:c0a8:0101',
    '64:ff9b::7f00:1', '64:ff9b::192.168.0.1', '2002:7f00:0001::1', '2001:db8::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2',
    '::127.0.0.1', '0:0:0:0:0:0:0:1',
    // not an IP literal: fail closed
    'localhost', '', '127.1', '0x7f.0.0.1', '999.1.1.1', 'example.com',
  ];
  const allowed = [
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.1',
    '192.169.0.1', '198.20.0.1', '223.255.255.255', '169.253.1.1',
    '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '::ffff:8.8.8.8', '64:ff9b::808:808', '2002:0808:0808::1',
  ];
  for (const a of blocked) assert.equal(isPrivateAddress(a), true, `should block ${a}`);
  for (const a of allowed) assert.equal(isPrivateAddress(a), false, `should allow ${a}`);
});

test('fetchPage refuses unsafe targets', async () => {
  const bad = ['file:///etc/passwd', 'ftp://example.com/', 'http://127.0.0.1:1/', 'http://[::1]/', 'http://169.254.169.254/latest/', 'http://localhost/', 'http://user:pw@example.com/', 'not a url'];
  for (const u of bad) await assert.rejects(() => fetchPage(u), undefined, u);
});

test('htmlToText', () => {
  const html = `<!doctype html><html><head><title>T &amp; Co</title><style>p{color:red}</style></head><body>
    <script>alert("x")</script><!-- hidden -->
    <h1>Hello   world</h1><p>First&nbsp;para &lt;b&gt; &#169; &#x41;</p><ul><li>one</li><li>two</li></ul>
    <p>line<br>break</p><noscript>no js</noscript></body></html>`;
  const t = htmlToText(html);
  assert.ok(t.includes('Hello world'));
  assert.ok(t.includes('First para <b> © A'));
  assert.ok(t.includes('- one\n- two'));
  assert.ok(t.includes('line\nbreak'));
  for (const bad of ['alert', 'hidden', 'color:red', 'no js', '<h1>', 'T & Co']) assert.ok(!t.includes(bad), bad);
  assert.equal(extractTitle(html), 'T & Co');
  assert.equal(decodeEntities('&unknown; &#0; &amp;amp;'), '&unknown;  &amp;');
});

test('parseDdgHtml', () => {
  const html = `<div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa%3Fx%3D1&amp;rut=abc">Example <b>A</b></a>
  <a class="result__snippet" href="x">Snippet &amp; text</a></div>
  <a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a>`;
  const r = parseDdgHtml(html);
  assert.deepEqual(r, [{ title: 'Example A', url: 'https://example.org/a?x=1', snippet: 'Snippet & text' }]);
});

test('extractJson is tolerant', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! Here you go: [ "x", "y" ] hope it helps'), ['x', 'y']);
  assert.deepEqual(extractJson('{"s":"brace } in string","n":{"m":[1]}} trailing'), { s: 'brace } in string', n: { m: [1] } });
  assert.deepEqual(extractJson('{broken {"ok":true}'), { ok: true });
  assert.equal(extractJson('no json here'), undefined);
  assert.equal(extractJsonAll('{"a":1} and [2]').length, 2);
});

test('note serialisation round-trips', () => {
  const n = { noteId: 'n003', title: 'A title', url: 'https://x.test/', by: 'scout-a', round: 2, lens: 'risks', sourceType: 'publication' as const, published: '2026-03', verdict: 'weak' as const, reason: 'thin', body: 'Body line 1\n\n- not: a header' };
  assert.deepEqual(parseNote(serializeNote(n)), n);
  const bare = { ...n, verdict: null, reason: null };
  assert.deepEqual(parseNote(serializeNote(bare)), bare);
  const old = { ...bare, lens: null, sourceType: null, published: null };
  assert.deepEqual(parseNote(serializeNote(old)), old); // notes without the new fields still round-trip
  assert.deepEqual(parseNote('# T\n- id: n001\n- url: u\n- by: scout-a\n- round: 1\n\nbody').lens, null); // files written before lenses
});

test('htmlToText and extractTitle stay fast on a page made of unclosed tags', () => {
  const t0 = Date.now();
  for (const page of ['<svg>'.repeat(200_000), 'x<'.repeat(500_000), '<title>'.repeat(100_000)]) { htmlToText(page); extractTitle(page); }
  assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  assert.equal(htmlToText('<p>a <b>b</b></p><script>x</script><style>never closed'), 'a b');
});

test('npm run searxng: the settings file, the address and the docker arguments', async () => {
  const sx = await import('../scripts/searxng.ts');
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const y = sx.settingsYaml('abc123');
  assert.match(y, /^use_default_settings: true$/m);
  assert.match(y, /secret_key: "abc123"/);
  assert.match(y, /limiter: false/);
  assert.match(y, /formats:\n {4}- html\n {4}- json/); // the app reads JSON
  const dir = mkdtempSync(join(tmpdir(), 'woa-test-sx-'));
  assert.equal(sx.ensureSettings(join(dir, 'searxng')), true);
  const first = readFileSync(join(dir, 'searxng', 'settings.yml'), 'utf8');
  assert.match(first, /secret_key: "[0-9a-f]{64}"/);
  writeFileSync(join(dir, 'searxng', 'settings.yml'), 'mine\n');
  assert.equal(sx.ensureSettings(join(dir, 'searxng')), false); // never overwritten
  assert.equal(readFileSync(join(dir, 'searxng', 'settings.yml'), 'utf8'), 'mine\n');
  rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(sx.publishTarget('http://127.0.0.1:8899'), { host: '127.0.0.1', port: 8899 });
  assert.deepEqual(sx.publishTarget('http://localhost:8898/'), { host: '127.0.0.1', port: 8898 });
  for (const bad of ['http://0.0.0.0:8899', 'http://192.168.1.5:8899', 'https://127.0.0.1:8899', 'nope']) assert.equal(sx.publishTarget(bad), null, bad);
  // published on this computer only, never on every interface
  assert.deepEqual(sx.runArgs('woa-searxng', { host: '127.0.0.1', port: 8899 }, '/p/searxng'), ['run', '-d', '--name', 'woa-searxng', '--restart', 'no', '-p', '127.0.0.1:8899:8080', '-v', '/p/searxng:/etc/searxng', 'searxng/searxng:latest']);
});
