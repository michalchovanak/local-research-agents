// Your own documents as a source: reading the folder, passages, the search, and a run that cites a document.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-docs-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

// a folder of documents, a file outside it, and a stand-in for pdftotext so the test needs no PDF tool
const folder = join(dir, 'my docs');
mkdirSync(join(folder, 'sub'), { recursive: true });
mkdirSync(join(folder, '.hidden'));
writeFileSync(join(folder, 'pricing.md'), '# Vendor pricing 2026\n\nThe Atlas backup plan costs 14 EUR per seat and month. The contract runs for 24 months.\n\nSupport answers within four hours on working days.');
writeFileSync(join(folder, 'sub', 'meeting.txt'), 'Meeting of 3 March. We decided that the backup must restore a laptop within one working day. Budget ceiling: 4000 EUR a year for the whole office.');
writeFileSync(join(folder, 'page.html'), '<html><head><title>Restore test</title><script>var x = 1;</script></head><body><p>The restore test of the Borealis tool took 52 minutes for 80 GB.</p></body></html>');
writeFileSync(join(folder, 'scan.pdf'), '%PDF-1.4 fake');
writeFileSync(join(folder, 'photo.png'), 'not a document');
writeFileSync(join(folder, '.hidden', 'secret.md'), 'A hidden note that must not be read by anybody at all, ever.');
writeFileSync(join(dir, 'outside.md'), 'A file outside the folder with enough text to count as a document here.');
symlinkSync(join(dir, 'outside.md'), join(folder, 'link.md'));
const fakePdf = join(dir, 'pdftotext');
writeFileSync(fakePdf, '#!/bin/sh\necho "Text layer of the scanned offer: the Cirrus plan includes 500 GB of storage per seat."\n');
chmodSync(fakePdf, 0o755);
process.env.LRA_PDFTOTEXT = fakePdf;

const docs = await import('../src/engine/docs.ts');
const { appendSources } = await import('../src/engine/report.ts');
const { startRun } = await import('../src/engine/run.ts');
const store = await import('../src/engine/store.ts');
const { createServer } = await import('../src/server.ts');
import type { Note } from '../src/engine/types.ts';

test('the folder: supported files are read, hidden files, other types and links out of the folder are not', async () => {
  const set = await docs.loadDocs(folder);
  assert.deepEqual([...new Set(set.passages.map((p) => p.rel))].sort(), ['page.html', 'pricing.md', 'scan.pdf', join('sub', 'meeting.txt')]);
  assert.equal(set.files, 4);
  assert.deepEqual(set.skipped, [{ rel: 'link.md', why: 'a link to a place outside the folder' }]);
  const byRel = Object.fromEntries(set.passages.map((p) => [p.rel, p]));
  assert.equal(byRel['pricing.md'].title, 'Vendor pricing 2026');
  assert.equal(byRel['page.html'].title, 'Restore test');
  assert.ok(!byRel['page.html'].text.includes('var x'), 'scripts are not text');
  assert.match(byRel['scan.pdf'].text, /Cirrus plan/);
  assert.equal(byRel['pricing.md'].url, 'doc://local/pricing.md#part-1');
  assert.equal(byRel[join('sub', 'meeting.txt')].url, 'doc://local/sub/meeting.txt#part-1');
  assert.equal(docs.docLabel('doc://local/sub/my%20file.pdf#part-3'), 'sub/my file.pdf, part 3');
  assert.equal(docs.docLabel('https://example.org/'), '');
  assert.equal(docs.isDocUrl('doc://local/a.md#part-1'), true);
});

test('the folder must be a real folder with a full path, and not the whole home folder', () => {
  assert.throws(() => docs.checkDocsDir('relative/path'), /full path/);
  assert.throws(() => docs.checkDocsDir(join(dir, 'nope')), /does not exist/);
  assert.throws(() => docs.checkDocsDir(join(folder, 'pricing.md')), /does not exist|cannot be read/);
  assert.throws(() => docs.checkDocsDir('/'), /whole home folder/);
  assert.throws(() => docs.checkDocsDir(42), /path of a folder/);
  assert.ok(docs.checkDocsDir(folder).endsWith('my docs'));
});

test('passages: long text is cut at paragraph ends, one endless paragraph at sentence ends', () => {
  const paras = Array.from({ length: 30 }, (_, i) => `Paragraph ${i}. ` + 'word '.repeat(80)).join('\n\n');
  const parts = docs.passagesOf(paras, 2000);
  assert.ok(parts.length > 5);
  assert.ok(parts.every((p) => p.length <= 2000 && p.startsWith('Paragraph')));
  const long = docs.passagesOf('One sentence here. '.repeat(400), 1000);
  assert.ok(long.length >= 7 && long.every((p) => p.length <= 1000 && p.endsWith('.')));
  assert.deepEqual(docs.passagesOf('  \n\n '), []);
});

test('the search: the passage that shares the question\'s words wins; a question about something else finds nothing', async () => {
  const set = await docs.loadDocs(folder);
  const hit = docs.searchDocs(set, ['What does the Atlas backup plan cost per seat?']);
  assert.equal(hit[0].rel, 'pricing.md');
  assert.equal(docs.searchDocs(set, ['How long did the Borealis restore test take?'])[0].rel, 'page.html');
  assert.deepEqual(docs.searchDocs(set, ['quantum chromodynamics lattice simulations']), []);
  assert.deepEqual(docs.searchDocs(set, ['Atlas backup plan cost'], 3, new Set([hit[0].url])).map((p) => p.rel).includes('pricing.md'), false, 'a passage that was read is not offered again');
  assert.deepEqual(docs.searchDocs(set, ['the of and']), []);
  // a small folder is read whole: what does not match is offered after what does, each passage once
  const none = docs.pickDocs(set, ['quantum chromodynamics lattice simulations'], 2);
  assert.equal(none.length, Math.min(2, set.passages.length));
  const first = docs.pickDocs(set, ['What does the Atlas backup plan cost per seat?'], 1);
  assert.equal(first[0].rel, 'pricing.md', 'a match comes first');
  assert.deepEqual(docs.pickDocs(set, ['x y'], 9, new Set(set.passages.map((p) => p.url))), []);
});

test('the Sources list names the document, not a doc:// address', () => {
  const n: Note = { noteId: 'n001', title: 'Vendor pricing: Atlas costs 14 EUR', url: 'doc://local/pricing.md#part-1', by: 'scout-a', round: 1, lens: 'economics', sourceType: 'primary', published: null, verdict: 'keep', reason: null, body: 'b' };
  const out = appendSources('# T\n\n## A\n\nAtlas costs 14 EUR [n001].\n', [n]);
  assert.match(out, /- \[n001\] Vendor pricing: Atlas costs 14 EUR — your document, undated — pricing\.md, part 1$/m);
  assert.ok(!out.includes('doc://'));
});

async function finished(id: string): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (store.getRun(id)?.status === 'finished') return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the run did not finish');
}

test('a run pointed at the folder: the editor says what it read, the scouts save notes from it, the report cites them', async () => {
  const h = startRun({ task: 'Which backup plan fits our office: Atlas, Borealis or Cirrus?', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0, docsDir: folder });
  await finished(h.run.id);
  const ev = store.readEvents(h.run.id);
  assert.equal(ev.find((e) => e.type === 'run.started')!.data.docsDir, folder);
  assert.ok(ev.some((e) => e.type === 'agent.said' && /I read 4 of your documents/.test(String(e.data.text))));
  const own = store.listNotes(h.run.id).filter((n) => docs.isDocUrl(n.url));
  assert.equal(own.length, 2, 'one passage per scout');
  assert.equal(new Set(own.map((n) => n.url)).size, 2, 'and not the same passage twice');
  assert.ok(own.every((n) => n.quote && n.quoteVerified !== false));
  const report = store.readReport(h.run.id);
  assert.match(report, /— your document, undated — /);
  assert.ok(!report.includes('doc://local'));
  assert.equal(store.getRun(h.run.id)!.docsDir, folder);
});

test('a folder that is gone when the run starts does not fail the run', async () => {
  const gone = join(dir, 'gone');
  mkdirSync(gone);
  const real = docs.checkDocsDir(gone);
  rmSync(gone, { recursive: true });
  const h = startRun({ task: 'x', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0, docsDir: real });
  await finished(h.run.id);
  assert.ok(store.readEvents(h.run.id).some((e) => e.type === 'agent.said' && /could not read your documents/.test(String(e.data.text))));
  assert.notEqual(store.getRun(h.run.id)!.reason, 'error');
});

test('HTTP: docsDir is validated, and refused from another site', async () => {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const post = async (body: unknown, headers: Record<string, string> = {}) => {
    const r = await fetch(base + '/api/runs', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  try {
    const bad = await post({ task: 'x', mock: true, docsDir: 'not/absolute' });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error, /full path/);
    assert.equal((await post({ task: 'x', mock: true, docsDir: join(dir, 'nope') })).status, 400);
    assert.equal((await post({ task: 'x', mock: true, docsDir: folder }, { origin: 'https://evil.example' })).status, 403);
    const ok = await post({ task: 'x', mock: true, maxRounds: 1, intakeWaitSec: 0, docsDir: folder });
    assert.equal(ok.status, 201);
    assert.ok(String(ok.json.docsDir).endsWith('my docs'));
    await finished(ok.json.id);
  } finally {
    srv.closeAllConnections();
    srv.close();
  }
});
