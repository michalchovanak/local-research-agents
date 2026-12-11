// Routes for the reader's own highlights and notes: GET/PUT /api/runs/:id/annotations, the two Markdown downloads,
// the files on disk, the library count, and that deleting a run deletes them with it. Temp runs dir, no model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-annot-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_LLM_URL = 'http://127.0.0.1:1/v1';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
delete process.env.LRA_MODEL;

const { startServer } = await import('../src/server.ts');
const { createRun, writeReport } = await import('../src/engine/store.ts');
const { makeAnchor } = await import('../web/annot.js');
const { parseReport } = await import('../web/annot-md.js');

const REPORT = '# Local agents\n\nAgents help **small studios** read a lot of sources [n001].\n\n## Costs\n\n- Hardware pays back in seven months.\n- Hosted models cost per use.\n\n## Sources\n\n- [n001] A source https://example.com\n';
let server: http.Server;
let base = '';
let id = '';
let finished = '';

before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const h = createRun({ task: 'How do small studios use agents?', maxRounds: 2, maxMinutes: 10, mock: true, model: 'mock' });
  writeReport(h, REPORT);
  h.finish('done');
  finished = h.run.id;
  const h2 = createRun({ task: 'A run that is still going', maxRounds: 2, maxMinutes: 10, mock: true, model: 'mock' });
  writeReport(h2, REPORT);
  id = h2.run.id; // stays "running": annotations are allowed there too
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, headers: r.headers, text, json: () => JSON.parse(text) };
};
const put = (path: string, body: unknown, headers: Record<string, string> = {}) => api(path, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const anchorFor = (quote: string) => {
  const p = parseReport(REPORT);
  const i = p.model.text.indexOf(quote);
  assert.ok(i >= 0, quote);
  return makeAnchor(p.model, i, i + quote.length);
};
const ann = (idv: string, quote: string, note = '', colour = 'yellow') => ({ id: idv, kind: 'highlight', colour, note, anchor: anchorFor(quote) });

test('GET on a run without notes: an empty document', async () => {
  const r = await api(`/api/runs/${finished}/annotations`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json(), { version: 1, rev: 0, updatedAt: null, reportNote: '', annotations: [], damaged: false });
  assert.equal(existsSync(join(dir, finished, 'annotations.json')), false, 'reading writes nothing');
});

test('PUT: round trip, files on disk, rev, server times', async () => {
  const body = { rev: 0, reportNote: 'Good overview, check costs.', annotations: [ann('hl000001', 'small studios', 'who exactly?', 'green'), ann('hl000002', 'Hardware pays back in seven months', '')] };
  const r = await put(`/api/runs/${finished}/annotations`, body);
  assert.equal(r.status, 200, r.text);
  const saved = r.json();
  assert.equal(saved.rev, 1);
  assert.equal(saved.annotations.length, 2);
  assert.match(saved.annotations[0].createdAt, /^\d{4}-\d{2}-\d{2}T/);
  const again = (await api(`/api/runs/${finished}/annotations`)).json();
  assert.deepEqual(again, saved);
  const file = JSON.parse(readFileSync(join(dir, finished, 'annotations.json'), 'utf8'));
  assert.equal(file.version, 1);
  assert.equal(file.annotations[0].colour, 'green');
  assert.equal(file.reportNote, 'Good overview, check costs.');
  const md = readFileSync(join(dir, finished, 'notes.md'), 'utf8');
  assert.match(md, /^# My notes: Local agents/);
  assert.match(md, /> small studios\n\nwho exactly\?/);
  assert.match(md, /Good overview, check costs\./);
  assert.deepEqual(readdirSync(join(dir, finished)).filter((f) => f.endsWith('.tmp')), [], 'no temp file is left behind');
  // an unchanged save is not a new revision
  const same = (await put(`/api/runs/${finished}/annotations`, { rev: 1, reportNote: saved.reportNote, annotations: saved.annotations })).json();
  assert.equal(same.rev, 1);
  // the library count
  const list = (await api('/api/runs')).json();
  assert.equal(list.find((r: { id: string }) => r.id === finished).annotationCount, 3);
  assert.equal(list.find((r: { id: string }) => r.id === id).annotationCount, 0);
  assert.equal((await api(`/api/runs/${finished}`)).json().annotationCount, 3);
});

test('PUT: a stale rev is refused with the current document (two tabs)', async () => {
  const r = await put(`/api/runs/${finished}/annotations`, { rev: 0, reportNote: 'x', annotations: [] });
  assert.equal(r.status, 409);
  assert.equal(r.json().current.rev, 1);
  assert.equal((await api(`/api/runs/${finished}/annotations`)).json().annotations.length, 2, 'nothing was overwritten');
});

test('PUT: bad bodies are refused with a reason and change nothing', async () => {
  const p = `/api/runs/${finished}/annotations`;
  const before = readFileSync(join(dir, finished, 'annotations.json'), 'utf8');
  const cases: Array<[unknown, RegExp]> = [
    ['not json', /JSON object/],
    ['[]', /JSON object/],
    [{ annotations: 'x' }, /array/],
    [{ annotations: [ann('hl000009', 'small studios', 'x'.repeat(5001))] }, /note must be at most 5000/],
    [{ annotations: [{ ...ann('hl000009', 'small studios'), colour: 'red' }] }, /colour/],
    [{ annotations: [{ ...ann('../x', 'small studios') }] }, /id must be/],
    [{ annotations: [{ ...ann('hl000009', 'small studios'), anchor: { quote: 'x'.repeat(2001), heading: '', occurrence: 0 } }] }, /quote must be at most 2000/],
    [{ annotations: Array.from({ length: 501 }, (_, i) => ann('id' + String(i).padStart(6, '0'), 'small studios')) }, /at most 500/],
  ];
  for (const [body, re] of cases) {
    const r = await put(p, body as never);
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
    assert.match(r.json().error, re);
  }
  assert.equal(readFileSync(join(dir, finished, 'annotations.json'), 'utf8'), before);
});

test('PUT: cross-origin and wrong methods are refused; bad run ids are not found', async () => {
  const p = `/api/runs/${finished}/annotations`;
  const cur = (await api(p)).json();
  const body = { rev: cur.rev, reportNote: cur.reportNote, annotations: cur.annotations };
  assert.equal((await put(p, { annotations: [] }, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await put(p, { annotations: [] }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await api(p)).json().annotations.length, 2, 'a refused write changed nothing');
  assert.equal((await put(p, body, { origin: base })).status, 200);
  assert.equal((await api(p, { method: 'POST', body: '{}' })).status, 405);
  assert.equal((await api(p, { method: 'DELETE' })).status, 405);
  for (const bad of ['..', '%2e%2e', '20261210-100000-zzzz', 'x', '20261210-100000-abcd']) {
    assert.equal((await api(`/api/runs/${bad}/annotations`)).status, 404, bad);
    assert.equal((await put(`/api/runs/${bad}/annotations`, body)).status, 404, bad);
    assert.equal((await api(`/api/runs/${bad}/my-notes.md`)).status, 404, bad);
  }
});

test('a run that is still active takes notes too', async () => {
  const r = await put(`/api/runs/${id}/annotations`, { rev: 0, annotations: [ann('hl000003', 'Hosted models cost per use', 'compare')] });
  assert.equal(r.status, 200, r.text);
  assert.equal(existsSync(join(dir, id, 'notes.md')), true);
});

test('downloads: my notes and the report with my notes', async () => {
  const doc = (await api(`/api/runs/${finished}/annotations`)).json();
  const sec = { id: 'sec00001', kind: 'section', colour: 'yellow', note: 'costs need numbers', anchor: { heading: 'Costs', occurrence: 0 } };
  const r0 = await put(`/api/runs/${finished}/annotations`, { rev: doc.rev, reportNote: doc.reportNote, annotations: [...doc.annotations, sec] });
  assert.equal(r0.status, 200, r0.text);

  const n = await api(`/api/runs/${finished}/my-notes.md?download=1`);
  assert.equal(n.status, 200);
  assert.match(n.headers.get('content-type') || '', /text\/markdown/);
  assert.match(n.headers.get('content-disposition') || '', /attachment; filename="local-agents-my-notes\.md"/);
  assert.match(n.text, /## Costs\n\n\*\*Note on this section:\*\* costs need numbers/);
  assert.equal(n.text, readFileSync(join(dir, finished, 'notes.md'), 'utf8'), 'the download is the file on disk');

  const w = await api(`/api/runs/${finished}/report-with-notes.md?download=1`);
  assert.equal(w.status, 200);
  assert.match(w.headers.get('content-disposition') || '', /local-agents-with-notes\.md/);
  assert.match(w.text, /^<!-- My highlights are marked ==like this==/);
  assert.ok(w.text.includes('Agents help **==small studios==** read') || w.text.includes('Agents help ==**small studios**== read'), w.text);
  assert.ok(w.text.includes('> Note: who exactly?'));
  assert.ok(w.text.includes('## Costs\n\n> Note: costs need numbers'));
  assert.ok(w.text.includes('- ==Hardware pays back in seven months==.'));
  assert.ok(w.text.includes('## Sources\n\n- [n001] A source https://example.com'));
  assert.equal((await api(`/api/runs/${finished}/my-notes.md`, { method: 'POST' })).status, 405);
});

test('when the report changes, notes that lose their text are listed as not found, never dropped', async () => {
  writeFileSync(join(dir, finished, 'report.md'), REPORT.replace('small studios', 'tiny shops'));
  const n = (await api(`/api/runs/${finished}/my-notes.md`)).text;
  assert.match(n, /## Not found in this version of the report\n[\s\S]*> small studios[\s\S]*who exactly\?/);
  const w = (await api(`/api/runs/${finished}/report-with-notes.md`)).text;
  assert.match(w, /## My notes that could not be placed[\s\S]*> small studios[\s\S]*> Note: who exactly\?/);
  const kept = (await api(`/api/runs/${finished}/annotations`)).json();
  assert.equal(kept.annotations.length, 3, 'the file still holds every annotation');
  writeFileSync(join(dir, finished, 'report.md'), REPORT);
});

test('a damaged annotations.json is kept aside, not silently lost', async () => {
  writeFileSync(join(dir, id, 'annotations.json'), '{ not json');
  const g = (await api(`/api/runs/${id}/annotations`)).json();
  assert.equal(g.damaged, true);
  assert.equal(g.annotations.length, 0);
  const r = await put(`/api/runs/${id}/annotations`, { annotations: [ann('hl000004', 'small studios')] });
  assert.equal(r.status, 200);
  assert.equal(readFileSync(join(dir, id, 'annotations.damaged.json'), 'utf8'), '{ not json');
  assert.equal(JSON.parse(readFileSync(join(dir, id, 'annotations.json'), 'utf8')).annotations.length, 1);
});

test('deleting a run deletes its notes with it', async () => {
  assert.equal(existsSync(join(dir, finished, 'annotations.json')), true);
  const r = await api(`/api/runs/${finished}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.equal(existsSync(join(dir, finished)), false);
  assert.equal((await api(`/api/runs/${finished}/annotations`)).status, 404);
});
