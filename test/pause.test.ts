// Pause and resume: the checkpoint in the run folder, a pause at each stage, resume in the same run, what a restart
// does with a run that was working, stopping a paused run, and the HTTP routes.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-pause-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG', 'LRA_MOCK_ASK']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

const { startRun, resumeRun } = await import('../src/engine/run.ts');
const store = await import('../src/engine/store.ts');
const { createServer } = await import('../src/server.ts');
import type { WoaEvent } from '../src/engine/types.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const events = (id: string): WoaEvent[] => store.readEvents(id);
async function until(what: string, fn: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await sleep(5);
  }
  throw new Error('timed out waiting for ' + what);
}
const statusOf = (id: string) => store.getRun(id)?.status;
const types = (id: string) => events(id).map((e) => e.type);
const count = (id: string, type: string, pred: (e: WoaEvent) => boolean = () => true) => events(id).filter((e) => e.type === type && pred(e)).length;

beforeEach(async () => {
  const h = store.activeRun();
  if (h) { h.requestStop(); await until('the previous run to end', () => !store.activeRun()); }
});

/** Starts a mock run and asks it to pause as soon as `when` is true of its events. */
async function pausedAt(when: (id: string) => boolean, o: { maxRounds?: number } = {}): Promise<string> {
  const h = startRun({ task: 'Pause me', maxRounds: o.maxRounds ?? 2, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  const id = h.run.id;
  const off = store.subscribe(id, () => { if (!h.pauseRequested && when(id)) h.requestPause(); });
  await until('the pause', () => statusOf(id) === 'paused');
  off();
  return id;
}

test('a pause during the research: the run stops at a checkpoint, keeps its notes, and is not the active run', async () => {
  const id = await pausedAt((x) => count(x, 'note.saved') >= 2);
  const run = store.getRun(id)!;
  assert.equal(run.status, 'paused');
  assert.equal(run.pauseReason, 'user');
  assert.equal(run.reason, null);
  assert.ok(run.pausedAt && typeof run.elapsedMs === 'number');
  assert.equal(store.activeRun(), null);
  assert.equal(types(id).at(-1), 'run.paused');
  assert.ok(!types(id).includes('run.finished'));
  const st = store.readRunState(id)!;
  assert.equal(st.stage, 'scout');
  assert.equal(st.n, 1);
  assert.ok(st.questions.length >= 4, 'the questions of the round are in the checkpoint');
  assert.ok(store.listNotes(id).length >= 2);
});

test('resume: the same run goes on from the stage it was in and finishes; nothing is planned or announced twice', async () => {
  const id = await pausedAt((x) => count(x, 'note.saved') >= 2);
  const notesBefore = store.listNotes(id).length;
  const seqBefore = events(id).at(-1)!.seq;
  const h = resumeRun(id);
  assert.ok(h);
  assert.equal(h.run.id, id);
  assert.equal(resumeRun(id), null, 'a run that is working cannot be resumed again');
  await until('the end of the run', () => statusOf(id) === 'finished');
  const ev = events(id);
  assert.deepEqual(ev.map((e) => e.seq), ev.map((_, i) => i + 1), 'one unbroken event log');
  assert.equal(ev[seqBefore].type, 'run.resumed');
  assert.deepEqual(ev[seqBefore].data, { round: 1, stage: 'scout' });
  assert.equal(count(id, 'run.started'), 1);
  assert.equal(count(id, 'round.started', (e) => e.data.round === 1), 1, 'round 1 was not planned again');
  assert.equal(count(id, 'round.started', (e) => e.data.round === 2), 1);
  assert.ok(store.listNotes(id).length > notesBefore);
  assert.equal(new Set(store.listNotes(id).map((n) => n.noteId)).size, store.listNotes(id).length, 'note ids go on, none is reused');
  assert.equal(count(id, 'judge.verdict'), 2);
  assert.ok(store.readReport(id).includes('## Recommendation'));
  assert.equal(store.readRunState(id), null, 'a finished run has no checkpoint left');
  assert.equal(store.getRun(id)!.pauseReason, undefined);
});

test('a scout that had told the team before the pause does not research again', async () => {
  const id = await pausedAt((x) => events(x).some((e) => e.type === 'agent.said' && e.agent === 'scout-a' && /I saved/.test(String(e.data.text))));
  const st = store.readRunState(id)!;
  if (st.stage !== 'scout' || st.summaries['scout-a'] === undefined) return; // the other scout was faster: nothing to check here
  const searchesA = count(id, 'tool.called', (e) => e.agent === 'scout-a' && e.data.tool === 'web_search');
  resumeRun(id);
  await until('the end of round 1', () => count(id, 'judge.verdict') >= 1 || statusOf(id) === 'finished');
  const r1End = events(id).find((e) => e.type === 'judge.verdict')!.seq;
  const after = events(id).filter((e) => e.seq <= r1End && e.type === 'tool.called' && e.agent === 'scout-a' && e.data.tool === 'web_search').length;
  assert.equal(after, searchesA, 'scout A made no further search in round 1');
  store.getHandle(id)?.requestStop();
  await until('the stop', () => statusOf(id) === 'finished');
});

test('a pause while the report is written resumes at the writing, with the notes and verdicts it has', async () => {
  const id = await pausedAt((x) => count(x, 'report.section') >= 1);
  const st = store.readRunState(id)!;
  assert.equal(st.stage, 'write');
  const reviewed = count(id, 'note.reviewed');
  assert.ok(reviewed > 0);
  resumeRun(id);
  await until('the first verdict', () => count(id, 'judge.verdict') >= 1);
  const first = events(id).find((e) => e.type === 'judge.verdict')!.seq;
  assert.equal(events(id).filter((e) => e.seq <= first && e.type === 'note.reviewed').length, reviewed, 'the notes were not reviewed a second time');
  assert.equal(events(id).filter((e) => e.seq <= first && e.type === 'tool.called' && e.data.tool === 'web_search' && e.seq > events(id).find((x) => x.type === 'run.resumed')!.seq).length, 0, 'and nothing was searched again');
  store.getHandle(id)?.requestStop();
  await until('the stop', () => statusOf(id) === 'finished');
});

test('a pause between rounds goes on with the next round', async () => {
  const id = await pausedAt((x) => count(x, 'judge.verdict') >= 1, { maxRounds: 3 });
  const st = store.readRunState(id)!;
  assert.deepEqual([st.n, st.stage], [2, 'plan']);
  assert.ok(st.missing.length > 0, 'the judge\'s list is carried over');
  resumeRun(id);
  await until('round 2', () => count(id, 'round.started', (e) => e.data.round === 2) === 1);
  assert.equal(count(id, 'round.started', (e) => e.data.round === 1), 1);
  store.getHandle(id)?.requestStop();
  await until('the stop', () => statusOf(id) === 'finished');
});

test('the time limit counts the time worked, not the pause', async () => {
  const id = await pausedAt((x) => count(x, 'note.saved') >= 1);
  const worked = store.getRun(id)!.elapsedMs!;
  await sleep(120);
  const h = resumeRun(id)!;
  const sinceStart = Date.now() - h.startMs;
  assert.ok(sinceStart < worked + 100, `the clock went on from ${worked} ms, not from the pause (${sinceStart})`);
  h.requestStop();
  await until('the stop', () => statusOf(id) === 'finished');
});

test('a run that was working when the server stopped: paused with its checkpoint, finished with an error without one', async () => {
  const id = await pausedAt((x) => count(x, 'note.saved') >= 2);
  // make it look as it does after a crash: still "running" on disk, no live handle
  const file = join(store.runPath(id), 'run.json');
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...raw, status: 'running', pausedAt: null, pauseReason: null }));
  const bare = startRun({ task: 'no checkpoint', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  await until('the end', () => statusOf(bare.run.id) === 'finished');
  const bareFile = join(store.runPath(bare.run.id), 'run.json');
  writeFileSync(bareFile, JSON.stringify({ ...JSON.parse(readFileSync(bareFile, 'utf8')), status: 'running', reason: null, finishedAt: null }));
  assert.equal(store.recoverRuns(), 2);
  const run = store.getRun(id)!;
  assert.deepEqual([run.status, run.pauseReason], ['paused', 'interrupted']);
  assert.match(String(events(id).at(-1)!.data.message), /closed or restarted/);
  const lost = store.getRun(bare.run.id)!;
  assert.deepEqual([lost.status, lost.reason], ['finished', 'error']);
  // and the interrupted one resumes like any other paused run
  resumeRun(id);
  await until('the end of the run', () => statusOf(id) === 'finished');
  assert.equal(store.getRun(id)!.reason, 'max_rounds');
});

test('HTTP: pause, resume, a second run while one is paused, and stopping a paused run', async () => {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, json: (await r.json()) as Record<string, any> };
  };
  process.env.LRA_MOCK_SPEED = '0.03'; // slow enough for a request to arrive while the run works
  try {
    const a = await call('/api/runs', 'POST', { task: 'first', mock: true, maxRounds: 2, intakeWaitSec: 0 });
    const id = a.json.id as string;
    assert.equal((await call(`/api/runs/${id}/resume`, 'POST')).status, 409, 'not paused yet');
    await until('some work', () => count(id, 'tool.called') >= 2);
    const p = await call(`/api/runs/${id}/pause`, 'POST');
    assert.deepEqual([p.status, p.json.pausing], [202, true]);
    await until('the pause', () => statusOf(id) === 'paused');
    assert.equal((await call(`/api/runs/${id}/pause`, 'POST')).status, 409);
    assert.equal((await call(`/api/runs/${id}`)).json.status, 'paused');
    // a paused run is not in the way of another one, and cannot be resumed while that one works
    const b = await call('/api/runs', 'POST', { task: 'second', mock: true, maxRounds: 1, intakeWaitSec: 0 });
    assert.equal(b.status, 201);
    assert.equal((await call(`/api/runs/${id}/resume`, 'POST')).status, 409);
    await call(`/api/runs/${b.json.id}/stop`, 'POST');
    await until('the second run to stop', () => statusOf(b.json.id) === 'finished');
    const r = await call(`/api/runs/${id}/resume`, 'POST');
    assert.deepEqual([r.status, r.json.status, r.json.id], [200, 'running', id]);
    await until('work after the resume', () => types(id).includes('run.resumed'));
    await call(`/api/runs/${id}/pause`, 'POST');
    await until('the second pause', () => statusOf(id) === 'paused');
    // stopping a paused run ends it with what it has
    const s = await call(`/api/runs/${id}/stop`, 'POST');
    assert.deepEqual([s.json.status, s.json.reason], ['finished', 'stopped']);
    assert.equal(existsSync(join(store.runPath(id), 'state.json')), false);
    assert.equal((await call(`/api/runs/${id}/resume`, 'POST')).status, 409);
    // a paused run can be deleted
    const c = await call('/api/runs', 'POST', { task: 'third', mock: true, maxRounds: 1, intakeWaitSec: 0 });
    await until('some work', () => count(c.json.id, 'tool.called') >= 1);
    await call(`/api/runs/${c.json.id}/pause`, 'POST');
    await until('the pause', () => statusOf(c.json.id) === 'paused');
    assert.equal((await call(`/api/runs/${c.json.id}`, 'DELETE')).status, 200);
  } finally {
    process.env.LRA_MOCK_SPEED = '0';
    srv.closeAllConnections();
    srv.close();
  }
});
