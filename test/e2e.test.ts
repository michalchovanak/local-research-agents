import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '0.01';
process.env.WOA_LLM_URL = 'http://127.0.0.1:1/v1'; // nothing listens here
process.env.WOA_LMS_BIN = '/nonexistent/lms';
delete process.env.WOA_MODEL;

const { startServer } = await import('../src/server.ts');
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
  return { status: r.status, type: r.headers.get('content-type') ?? '', text, json: () => JSON.parse(text) };
};
const post = (path: string, body?: unknown) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

async function waitFinished(id: string, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const run = (await api('/api/runs/' + id)).json();
    if (run.status === 'finished') return run;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('run did not finish in time');
}

test('config, validation and errors', async () => {
  const c = (await api('/api/config')).json();
  assert.equal(c.llmReachable, false);
  assert.equal(c.search, 'ddg');
  assert.ok('llmUrl' in c && 'model' in c && 'mockForced' in c);
  assert.equal((await post('/api/runs', { task: '   ' })).status, 400);
  assert.equal((await post('/api/runs', {})).status, 400);
  assert.equal((await api('/api/runs/20250101-000000-abcd')).status, 404);
  assert.equal((await api('/api/runs/..%2F..%2Fetc')).status, 404);
  assert.equal((await api('/api/nope')).status, 404);
});

test('static files: index served, no path traversal', async () => {
  const r = await api('/');
  assert.equal(r.status, 200);
  const raw = (path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: (server.address() as { port: number }).port, path }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      }).on('error', reject);
    });
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json', '/%2e%2e%2f%2e%2e%2fetc/passwd', '/a%00b']) {
    const x = await raw(p);
    assert.ok(x.status === 404 || x.status === 400, `${p} -> ${x.status}`);
    assert.ok(!x.body.includes('"name": "local-research-agents"'), p);
  }
});

test('full mock run: events, SSE, notes, report, 409, stop', async () => {
  const created = await post('/api/runs', { task: 'Why is the sky blue?', mock: true });
  assert.equal(created.status, 201);
  const run0 = created.json();
  assert.equal(run0.status, 'running');
  assert.equal(run0.maxRounds, 6);
  assert.equal(run0.maxMinutes, 480);
  assert.equal(run0.mock, true);

  // second POST while active
  const dup = await post('/api/runs', { task: 'another', mock: true });
  assert.equal(dup.status, 409);
  assert.ok(typeof dup.json().error === 'string');

  // SSE: read until run.finished
  const ac = new AbortController();
  const sse = await fetch(`${base}/api/runs/${run0.id}/stream`, { signal: ac.signal });
  assert.equal(sse.status, 200);
  assert.match(sse.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = sse.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const streamed: { seq: number; type: string }[] = [];
  const ids: number[] = [];
  outer: while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const msg = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const idLine = /^id: (\d+)$/m.exec(msg);
      const dataLine = /^data: (.*)$/m.exec(msg);
      if (!dataLine) continue;
      const ev = JSON.parse(dataLine[1]);
      streamed.push(ev);
      ids.push(Number(idLine?.[1]));
      if (ev.type === 'run.finished') break outer;
    }
  }
  ac.abort();

  const run = await waitFinished(run0.id);
  assert.equal(run.reason, 'done');
  assert.equal(run.round, 3);
  assert.ok(run.lastScore >= 8);
  assert.ok(run.finishedAt);

  const events = (await api(`/api/runs/${run.id}/events`)).json();
  assert.equal(events.length, run.eventCount);
  events.forEach((e: { seq: number; runId: string }, i: number) => {
    assert.equal(e.seq, i + 1, 'seq must be gapless from 1');
    assert.equal(e.runId, run.id);
  });
  assert.deepEqual(streamed.map((e) => e.seq), events.map((e: { seq: number }) => e.seq));
  assert.deepEqual(ids, streamed.map((e) => e.seq));

  const types = new Set(events.map((e: { type: string }) => e.type));
  for (const t of ['run.started', 'round.started', 'agent.moved', 'agent.status', 'agent.said', 'tool.called', 'tool.result', 'note.saved', 'note.reviewed', 'report.updated', 'report.section', 'report.reviewed', 'judge.verdict', 'run.finished']) {
    assert.ok(types.has(t), `missing event type ${t}`);
  }
  assert.equal(events[0].type, 'run.started');
  assert.equal(events[0].data.agents.length, 6);
  assert.equal(events[0].data.agents[4].id, 'reader');
  assert.equal(events.at(-1).type, 'run.finished');
  assert.equal(events.at(-1).data.reason, 'done');
  const verdicts = new Set(events.filter((e: { type: string }) => e.type === 'note.reviewed').map((e: { data: { verdict: string } }) => e.data.verdict));
  assert.deepEqual([...verdicts].sort(), ['keep', 'reject', 'weak']);
  const judged = events.filter((e: { type: string }) => e.type === 'judge.verdict');
  assert.deepEqual(judged.map((e: { data: { done: boolean } }) => e.data.done), [false, false, true]);
  for (const e of events) {
    if (e.type === 'agent.status') assert.ok(e.data.text.length <= 80);
    if (['agent.moved', 'agent.status', 'agent.said', 'tool.called', 'tool.result', 'note.saved', 'note.reviewed', 'report.updated', 'judge.verdict'].includes(e.type)) assert.ok(e.agent, e.type);
  }

  // lens fields (additive): round.started lenses parallel to questions, note.saved lens/sourceType/published, verdict lensesCovered
  for (const e of events.filter((x: { type: string }) => x.type === 'round.started')) {
    assert.equal(e.data.lenses.length, e.data.questions.length);
    assert.ok(e.data.questions.length >= 1 && e.data.questions.length <= 8);
  }
  assert.equal(new Set(events.find((x: { type: string }) => x.type === 'round.started').data.lenses).size, 6);
  for (const e of events.filter((x: { type: string }) => x.type === 'note.saved')) {
    assert.ok(typeof e.data.lens === 'string' && e.data.lens.length > 0);
    assert.ok(['primary', 'publication', 'aggregator', 'other'].includes(e.data.sourceType));
    assert.ok(e.data.published === null || typeof e.data.published === 'string');
  }
  for (const e of judged) assert.ok(Array.isArray(e.data.lensesCovered));

  // since=
  const tail = (await api(`/api/runs/${run.id}/events?since=${events.length - 2}`)).json();
  assert.deepEqual(tail.map((e: { seq: number }) => e.seq), [events.length - 1, events.length]);

  // notes + report
  const notes = (await api(`/api/runs/${run.id}/notes`)).json();
  assert.ok(notes.length >= 12);
  assert.ok(!('body' in notes[0]));
  assert.equal(notes[0].noteId, 'n001');
  assert.ok(notes.every((n: { verdict: string | null }) => n.verdict !== null));
  const note = (await api(`/api/runs/${run.id}/notes/n001`)).json();
  assert.equal(note.noteId, 'n001');
  assert.ok(note.body.length > 0);
  assert.equal((await api(`/api/runs/${run.id}/notes/n999`)).status, 404);
  const rep = await api(`/api/runs/${run.id}/report`);
  assert.match(rep.type, /text\/markdown/);
  assert.match(rep.text, /\[n\d{3}\]/);
  assert.match(rep.text, /^## Terms explained$/m);
  assert.equal(rep.text.match(/## Terms explained/g)?.length, 1);
  assert.match(rep.text, /Explanations are the model's own and are not sourced\./);
  assert.match(rep.text, /\*\*Drawer\*\* — /);
  assert.ok(rep.text.trimEnd().split('\n').pop()!.startsWith('**'), 'the glossary is the last section');

  // the reader (Nora) is visible and every round has report.reviewed with terms
  const reviewed = events.filter((e: { type: string }) => e.type === 'report.reviewed');
  assert.equal(reviewed.length, 3);
  for (const e of reviewed) {
    assert.equal(e.agent, 'reader');
    assert.ok(e.data.terms.length >= 1 && Array.isArray(e.data.unclear) && typeof e.data.round === 'number');
  }
  assert.ok(events.some((e: { agent?: string; type: string }) => e.agent === 'reader' && e.type === 'agent.status'));
  assert.ok(events.some((e: { agent?: string; type: string; data: { to?: string } }) => e.agent === 'reader' && e.type === 'agent.moved' && e.data.to === 'desk:editor'));
  // sections: each round has a Recommendation and the "could not find out" section; rounds 2+ reuse unchanged sections without an LLM call
  // (the moderator's rewrites of a section carry `moderator: true` and come after the Recommendation; the original sequence is checked without them)
  const sections = events.filter((e: { type: string; data: { moderator?: boolean } }) => e.type === 'report.section' && !e.data.moderator);
  for (const r of [1, 2, 3]) {
    const mine = sections.filter((e: { data: { round: number } }) => e.data.round === r);
    assert.ok(mine.some((e: { data: { heading: string } }) => e.data.heading === 'Recommendation'));
    assert.equal(mine.at(-2).data.heading, 'What we could not find out');
    assert.ok(mine.length >= 7 && mine.length <= 9);
  }
  assert.ok(sections.filter((e: { data: { round: number } }) => e.data.round === 1).every((e: { data: { cached: boolean } }) => e.data.cached === false));
  assert.ok(sections.some((e: { data: { round: number; cached: boolean } }) => e.data.round >= 2 && e.data.cached === true), 'a section was reused from the cache');
  assert.ok(events.filter((e: { type: string }) => e.type === 'note.saved').every((e: { data: { quoteVerified: unknown } }) => e.data.quoteVerified === true));
  assert.match(rep.text, /^## Recommendation$/m);
  assert.ok(rep.text.indexOf('## Recommendation') < rep.text.indexOf('## What leaders are doing'));
  assert.ok(existsSync(join(dir, run.id, 'sections.json')));
  // the mock scouts follow the harvest shape: three searches, the pick said aloud, the fetch, and a visible "no note" reason
  assert.ok(events.some((e: { type: string; agent?: string; data: { text?: string } }) => e.type === 'agent.said' && e.agent === 'scout-a' && /^Reading \d of \d+ candidates/.test(String(e.data.text))));
  assert.ok(events.some((e: { type: string; data: { tool?: string; ok?: boolean; summary?: string } }) => e.type === 'tool.result' && e.data.tool === 'save_note' && e.data.ok === false && /^no note: /.test(String(e.data.summary))));
  assert.ok(events.some((e: { type: string; agent?: string; data: { to?: string } }) => e.type === 'agent.moved' && e.agent === 'scout-b' && e.data.to === 'internet'));
  // the lead follow-up of the mock scouts adds a fourth note per scout and round
  assert.ok(notes.some((n: { title: string }) => /follow-up/.test(n.title)));
  // the judge only accepted from round 2 on, with at least 10 kept notes; vendorClaim is a boolean on note.saved
  assert.ok(notes.filter((n: { verdict: string }) => n.verdict === 'keep').length >= 10);
  assert.ok(events.filter((e: { type: string }) => e.type === 'note.saved').every((e: { data: { vendorClaim: unknown } }) => typeof e.data.vendorClaim === 'boolean'));
  assert.ok(notes.some((n: { vendorClaim?: boolean }) => n.vendorClaim === true));

  // listing, newest first
  const list = (await api('/api/runs')).json();
  assert.equal(list[0].id, run.id);

  // stop on a second run
  const second = (await post('/api/runs', { task: 'Second run to stop', mock: true })).json();
  const stopped = await post(`/api/runs/${second.id}/stop`);
  assert.equal(stopped.status, 200);
  const fin = await waitFinished(second.id);
  assert.equal(fin.reason, 'stopped');
  const ev2 = (await api(`/api/runs/${second.id}/events`)).json();
  assert.equal(ev2.at(-1).type, 'run.finished');
  ev2.forEach((e: { seq: number }, i: number) => assert.equal(e.seq, i + 1));

  // a third run is accepted again, maxRounds limit gives max_rounds
  const third = (await post('/api/runs', { task: 'Limited', mock: true, maxRounds: 2 })).json();
  assert.equal(third.maxRounds, 2);
  assert.equal((await waitFinished(third.id)).reason, 'max_rounds');
});

test('real run without a model is refused; with WOA_MODEL but an unreachable LLM it fails cleanly', async () => {
  const refused = await post('/api/runs', { task: 'needs a model' });
  assert.equal(refused.status, 409);
  assert.equal(refused.json().error, 'no model loaded');
  process.env.WOA_MODEL = 'some-model';
  try {
    const r = (await post('/api/runs', { task: 'needs a model' })).json();
    const fin = await waitFinished(r.id);
    assert.equal(fin.reason, 'error');
    const ev = (await api(`/api/runs/${r.id}/events`)).json();
    assert.equal(ev[0].type, 'run.started');
    assert.equal(ev.at(-1).type, 'run.finished');
    assert.match(ev.at(-1).data.message, /unreachable/i);
  } finally {
    delete process.env.WOA_MODEL;
  }
});
