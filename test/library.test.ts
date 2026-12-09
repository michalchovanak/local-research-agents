// Library support: new Run fields, lazy stats for old runs, report download, DELETE, depth presets, mock-run verdicts and Sources.

import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-lib-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '0.01';
process.env.WOA_LLM_URL = 'http://127.0.0.1:1/v1';
process.env.WOA_LMS_BIN = '/nonexistent/lms';
delete process.env.WOA_MODEL;

const { startServer } = await import('../src/server.ts');
const { createRun } = await import('../src/engine/store.ts');
let server: http.Server;
let base = '';

before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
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
const post = (path: string, body?: unknown) => api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

async function waitFinished(id: string, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const run = (await api('/api/runs/' + id)).json();
    if (run.status === 'finished') return run;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('run did not finish in time');
}

let mockId = '';

test('a mock run: derived verdicts with weakReasons, Sources before the glossary, Run library fields', async () => {
  const created = (await post('/api/runs', { task: 'How do small studios use AI?', mock: true })).json();
  assert.equal(created.depth, null);
  assert.equal(created.title, null);
  assert.equal(created.noteCount, 0);
  mockId = created.id;
  const run = await waitFinished(created.id);
  assert.equal(run.reason, 'done');

  const notes = (await api(`/api/runs/${mockId}/notes`)).json();
  const weak = notes.filter((n: { verdict: string }) => n.verdict === 'weak');
  assert.ok(weak.length >= 1);
  for (const n of weak) assert.ok(Array.isArray(n.weakReasons) && n.weakReasons.length > 0, n.noteId);
  for (const n of notes.filter((x: { verdict: string }) => x.verdict !== 'weak')) assert.equal(n.weakReasons, undefined);
  assert.ok(notes.filter((n: { verdict: string }) => n.verdict === 'keep').length >= 10);
  const events = (await api(`/api/runs/${mockId}/events`)).json();
  const reviewed = events.filter((e: { type: string }) => e.type === 'note.reviewed');
  assert.ok(reviewed.every((e: { data: { weakReasons: string[]; verdict: string } }) => Array.isArray(e.data.weakReasons) && (e.data.verdict === 'weak') === (e.data.weakReasons.length > 0)));
  assert.ok(reviewed.some((e: { data: { reason: string } }) => /off topic/.test(e.data.reason)));
  assert.ok(reviewed.some((e: { data: { reason: string } }) => /duplicate of n001/.test(e.data.reason)));

  // Sources: after the sections, before the glossary; lists exactly the cited notes in order of first citation
  const report = (await api(`/api/runs/${mockId}/report`)).text;
  const iSrc = report.indexOf('\n## Sources\n');
  const iGlo = report.indexOf('\n## Terms explained\n');
  assert.ok(iSrc > 0 && iGlo > iSrc);
  const body = report.slice(0, iSrc);
  const order = [...new Set([...body.matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]))];
  const listed = [...report.slice(iSrc, iGlo).matchAll(/^- \[(n\d{3})\] /gm)].map((m) => m[1]);
  assert.deepEqual(listed, order);
  assert.ok(/ — example\.org, \d{4}-\d{2} — https:\/\/example\.org\//.test(report.slice(iSrc, iGlo)));
  assert.match(report.slice(iSrc, iGlo), /\(vendor claim\)|\(aggregator\)/);
  assert.equal((report.match(/## Sources/g) ?? []).length, 1);
  assert.ok(!/\[n\d{3}\]/.test(report.slice(iGlo)));

  // Run fields
  assert.equal(run.title, report.split('\n')[0].replace(/^# /, ''));
  assert.equal(run.noteCount, notes.length);
  assert.equal(run.usableNoteCount, notes.filter((n: { verdict: string }) => n.verdict !== 'reject').length);
  const pages = events.filter((e: { type: string; data: { tool: string; ok: boolean } }) => e.type === 'tool.result' && e.data.tool === 'fetch_page' && e.data.ok).length;
  assert.equal(run.pagesRead, pages);
  assert.ok(run.pagesRead > 0);
  assert.equal(run.reportChars, report.length);
  const list = (await api('/api/runs')).json().find((r: { id: string }) => r.id === mockId);
  for (const k of ['title', 'noteCount', 'usableNoteCount', 'pagesRead', 'reportChars', 'depth']) assert.ok(k in list, k);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, mockId, 'run.json'), 'utf8')).noteCount, notes.length);
});

test('report download header', async () => {
  const plain = await api(`/api/runs/${mockId}/report`);
  assert.equal(plain.headers.get('content-disposition'), null);
  const dl = await api(`/api/runs/${mockId}/report?download=1`);
  assert.equal(dl.text, plain.text);
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment; filename="report-how-do-small-studios-use-ai\.md"$/);
  assert.match(dl.headers.get('content-type') ?? '', /markdown/);
  // no report yet: the file name falls back to the run id
  const h = createRun({ task: 't', maxRounds: 1, maxMinutes: 1, mock: true, model: 'mock' });
  assert.equal((await api(`/api/runs/${h.run.id}/report?download=1`)).headers.get('content-disposition'), `attachment; filename="${h.run.id}.md"`);
  h.finish('stopped');
});

test('old runs get the new fields computed once from the stored files and cached in run.json', async () => {
  const id = '20250102-030405-abcd';
  const d = join(dir, id);
  mkdirSync(join(d, 'drawer'), { recursive: true });
  writeFileSync(join(d, 'run.json'), JSON.stringify({ id, task: 'old task', status: 'finished', reason: 'done', startedAt: '2025-01-02T03:04:05.000Z', finishedAt: '2025-01-02T04:00:00.000Z', maxRounds: 3, maxMinutes: 60, mock: false, model: 'm', round: 3, lastScore: 8, eventCount: 6 }));
  const note = (n: number, verdict: string) => `# Note ${n}\n- id: n00${n}\n- url: https://x.test/${n}\n- by: scout-a\n- round: 1\n- verdict: ${verdict}\n\nBody.\n`;
  writeFileSync(join(d, 'drawer', 'n001.md'), note(1, 'keep'));
  writeFileSync(join(d, 'drawer', 'n002.md'), note(2, 'weak'));
  writeFileSync(join(d, 'drawer', 'n003.md'), note(3, 'reject'));
  const ev = (seq: number, type: string, data: object) => JSON.stringify({ seq, ts: 't', runId: id, type, data });
  writeFileSync(join(d, 'events.jsonl'), [
    ev(1, 'tool.result', { tool: 'fetch_page', ok: true, summary: 'a' }),
    ev(2, 'tool.result', { tool: 'fetch_page', ok: false, summary: 'timeout' }),
    ev(3, 'tool.result', { tool: 'fetch_page', ok: true, summary: 'taking the next candidate instead: x (replacement 1 of 2)' }),
    ev(4, 'tool.result', { tool: 'web_search', ok: true, summary: '5 results' }),
    ev(5, 'tool.result', { tool: 'fetch_page', ok: true, summary: 'b' }),
  ].join('\n') + '\n');
  writeFileSync(join(d, 'report.md'), '# Old report title\n\nText [n001].\n');
  const r = (await api('/api/runs')).json().find((x: { id: string }) => x.id === id);
  assert.equal(r.title, 'Old report title');
  assert.equal(r.noteCount, 3);
  assert.equal(r.usableNoteCount, 2);
  assert.equal(r.pagesRead, 2);
  assert.equal(r.reportChars, '# Old report title\n\nText [n001].\n'.length);
  assert.equal(r.depth, null);
  const stored = JSON.parse(readFileSync(join(d, 'run.json'), 'utf8'));
  assert.equal(stored.pagesRead, 2); // cached
  writeFileSync(join(d, 'report.md'), '# Changed\n'); // a cached run is not recomputed
  assert.equal((await api('/api/runs/' + id)).json().title, 'Old report title');
  // a run without any report has a null title
  const id2 = '20250102-030406-abcd';
  mkdirSync(join(dir, id2, 'drawer'), { recursive: true });
  writeFileSync(join(dir, id2, 'run.json'), JSON.stringify({ ...stored, id: id2 }).replace(/"title":"[^"]*",?/, '').replace(/"noteCount":\d+,?/, ''));
  assert.equal((await api('/api/runs/' + id2)).json().noteCount, 0);
  assert.equal((await api('/api/runs/' + id2)).json().title, null);
});

test('DELETE /api/runs/:id', async () => {
  const del = (path: string, headers: Record<string, string> = {}) => api(path, { method: 'DELETE', headers });
  // active -> 409, nothing removed
  const h = createRun({ task: 'busy', maxRounds: 1, maxMinutes: 1, mock: true, model: 'mock' });
  assert.equal((await del('/api/runs/' + h.run.id)).status, 409);
  assert.ok(existsSync(join(dir, h.run.id)));
  // a foreign origin is refused before anything else
  assert.equal((await del('/api/runs/' + h.run.id, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await del('/api/runs/' + h.run.id, { 'sec-fetch-site': 'cross-site' })).status, 403);
  h.finish('stopped');
  // unknown and malformed ids
  assert.equal((await del('/api/runs/20250101-000000-ffff')).status, 404);
  assert.equal((await del('/api/runs/..%2F..%2Fetc')).status, 400);
  assert.equal((await del('/api/runs/..%2F' + h.run.id)).status, 400);
  assert.ok([400, 404].includes((await del('/api/runs/%2e%2e')).status)); // the URL parser collapses it to /api/
  assert.equal((await del('/api/runs/nope')).status, 400);
  assert.equal((await del('/api/runs/%E0%A4%A')).status, 400);
  assert.ok(existsSync(join(dir, h.run.id)), 'traversal attempts removed nothing');
  // success: the folder is gone, the run is unknown afterwards, a same-origin request is accepted
  const ok = await del('/api/runs/' + h.run.id, { origin: base });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json(), { ok: true, id: h.run.id });
  assert.equal(existsSync(join(dir, h.run.id)), false);
  assert.ok(existsSync(dir), 'the runs directory itself stays');
  assert.equal((await api('/api/runs/' + h.run.id)).status, 404);
  assert.equal((await del('/api/runs/' + h.run.id)).status, 404);
  assert.ok(!(await api('/api/runs')).json().some((r: { id: string }) => r.id === h.run.id));
});

test('depth presets: quick, standard, overnight; explicit values win; invalid is a 400', async () => {
  assert.equal((await post('/api/runs', { task: 'x', mock: true, depth: 'deep' })).status, 400);
  assert.equal((await post('/api/runs', { task: 'x', mock: true, depth: 5 })).status, 400);
  assert.equal((await post('/api/runs', { task: 'x', mock: true, depth: '__proto__' })).status, 400);
  for (const [depth, rounds, minutes, wantRounds] of [['quick', undefined, undefined, 2], ['standard', 1, undefined, 1], ['overnight', 1, 10, 1]] as const) {
    const r = (await post('/api/runs', { task: 'depth test', mock: true, depth, ...(rounds ? { maxRounds: rounds } : {}), ...(minutes ? { maxMinutes: minutes } : {}) })).json();
    const expected = { quick: [2, 45], standard: [4, 150], overnight: [8, 480] }[depth];
    assert.equal(r.depth, depth);
    assert.equal(r.maxRounds, rounds ?? expected[0]);
    assert.equal(r.maxMinutes, minutes ?? expected[1]);
    assert.equal(r.maxRounds, wantRounds);
    await waitFinished(r.id);
  }
  const plain = (await post('/api/runs', { task: 'no depth', mock: true, maxRounds: 1 })).json();
  assert.equal(plain.depth, null);
  assert.equal(plain.maxMinutes, 480);
  await waitFinished(plain.id);
});
