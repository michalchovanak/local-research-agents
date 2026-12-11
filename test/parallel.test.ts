// Concurrency: LRA_PARALLEL, the ordered pool, and the real provider driven through the server with a fake LLM whose
// answers arrive in adversarial orders. Nothing here touches the network or a real model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LENS_IDS } from '../src/engine/lenses.ts';
import { DEFAULT_PARALLEL, mapPool, parallelism } from '../src/engine/parallel.ts';
import { setToolOverrides } from '../src/engine/tools.ts';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-parallel-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_MODEL = 'fake-model';
process.env.LRA_EXTRA_SOURCES = 'none';
process.env.LRA_PAGES_PER_QUESTION = '3';
process.env.LRA_QUERIES_PER_QUESTION = '1';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- the setting and the pool ----------

test('LRA_PARALLEL: default 2, clamped to 1..4, garbage falls back', () => {
  assert.equal(DEFAULT_PARALLEL, 2);
  assert.equal(parallelism({}), 2);
  assert.equal(parallelism({ LRA_PARALLEL: '' }), 2);
  assert.equal(parallelism({ LRA_PARALLEL: '1' }), 1);
  assert.equal(parallelism({ LRA_PARALLEL: '3' }), 3);
  assert.equal(parallelism({ LRA_PARALLEL: '99' }), 4);
  assert.equal(parallelism({ LRA_PARALLEL: '0' }), 1);
  assert.equal(parallelism({ LRA_PARALLEL: '-5' }), 1);
  assert.equal(parallelism({ LRA_PARALLEL: 'many' }), 2);
});

test('mapPool: results in input order whatever finishes first; never more than `limit` in flight', async () => {
  const delays = [40, 5, 30, 1, 20, 10];
  let now = 0;
  let peak = 0;
  const finished: number[] = [];
  const out = await mapPool(delays, 3, async (d, i) => {
    peak = Math.max(peak, ++now);
    await sleep(d);
    now--;
    finished.push(i);
    return `r${i}`;
  });
  assert.deepEqual(out, ['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  assert.notDeepEqual(finished, [0, 1, 2, 3, 4, 5], 'completion order really was different');
  assert.equal(peak, 3);
});

test('mapPool: limit 1 is a plain sequential loop', async () => {
  const log: string[] = [];
  await mapPool([3, 1, 2], 1, async (d, i) => {
    log.push(`start${i}`);
    await sleep(d);
    log.push(`end${i}`);
  });
  assert.deepEqual(log, ['start0', 'end0', 'start1', 'end1', 'start2', 'end2']);
});

test('mapPool: the first error is thrown after the running lanes settled; nothing new starts; onError runs once', async () => {
  const started: number[] = [];
  const ended: number[] = [];
  let hooks = 0;
  await assert.rejects(
    mapPool(
      [0, 1, 2, 3, 4],
      2,
      async (i) => {
        started.push(i);
        if (i === 0) {
          await sleep(5);
          throw new Error('first');
        }
        await sleep(40);
        ended.push(i);
        if (i === 1) throw new Error('second');
      },
      () => hooks++,
    ),
    /first/,
  );
  assert.deepEqual(started, [0, 1], 'no item was started after the failure');
  assert.deepEqual(ended, [1], 'the other lane was awaited, not left running');
  assert.equal(hooks, 1);
});

// ---------- the engine with a fake LLM ----------

interface Hold {
  /** ms to wait before answering; 'hold' never answers; 'fail' answers HTTP 500 */
  (system: string, user: string): number | 'hold' | 'fail';
}
let delayOf: Hold = () => 0;
let inflight = 0;
let maxInflight = 0;
let aborted = 0;
let requestsAfter: number[] = [];
let totalRequests = 0;
let fetched: string[] = [];
let searched: string[] = [];

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const json = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return json({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: { content: string | null }[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    totalRequests++;
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    let closed = false;
    res.on('close', () => {
      inflight--;
      if (!res.writableEnded) {
        closed = true;
        aborted++;
      }
    });
    const d = delayOf(system, user);
    if (d === 'hold') return; // the client has to give up
    if (d === 'fail') {
      for (let i = 0; i < 100 && inflight < 2; i++) await sleep(5); // let the other lane's request arrive first
      res.writeHead(500);
      return void res.end('boom');
    }
    if (d > 0) await sleep(d);
    if (closed) return;
    const reply = (content: string) => json({ choices: [{ message: { role: 'assistant', content } }] });
    const lens = LENS_IDS.find((l) => user.includes(`[${l}]`)) ?? '';
    if (system.includes('Role: editor. Split')) return reply(JSON.stringify(LENS_IDS.map((l) => ({ lens: l, question: `Question about ${l}?` }))));
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      const host = new URL(url).hostname;
      return reply(
        JSON.stringify({
          relevant: true,
          title: `${host} report: ${host.length * 11} percent of studios`,
          summary: 'The page states that 40 percent of studios use language models and names the survey, the publisher and the year of the survey in detail.',
          lens: lens || 'research',
          leads: [{ name: 'Jane Doe', why: 'author' }],
        }),
      );
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) return reply(JSON.stringify({ queries: [`${lens} alpha`] }));
      if (user.includes('Candidate pages:')) return reply(JSON.stringify({ pick: [1, 2, 3] }));
      return reply('Found things.');
    }
    if (system.includes('Role: skeptic')) return reply('[]');
    if (system.includes('Role: editor. Outline')) {
      const byLens = new Map<string, string[]>();
      for (const m of user.matchAll(/^- (n\d{3}) \[(\w+);/gm)) byLens.set(m[2], [...(byLens.get(m[2]) ?? []), m[1]]);
      return reply(JSON.stringify({ title: 'T', sections: LENS_IDS.filter((l) => byLens.has(l)).map((l) => ({ heading: `H-${l}`, noteIds: byLens.get(l) })) }));
    }
    if (system.includes('Role: editor. Section')) return reply(`Claim [${/^\[(n\d{3})\]/m.exec(user)?.[1] ?? 'n001'}] is stated.`);
    if (system.includes('Role: editor. Recommendation')) return reply('1. Do it [n001].');
    if (system.includes('Role: judge')) return reply('{"score": 3, "missing": []}');
    if (system.includes('Role: reader')) return reply('{"terms": [], "unclear": []}');
    reply('?');
  });
});

let base = '';
let server: http.Server;
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  const { startServer } = await import('../src/server.ts');
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  setToolOverrides();
  server.closeAllConnections();
  server.close();
  fake.closeAllConnections();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Ev { seq: number; type: string; agent?: string; data: Record<string, any> }

function install(): void {
  fetched = [];
  searched = [];
  inflight = maxInflight = aborted = totalRequests = 0;
  requestsAfter = [];
  setToolOverrides({
    webSearch: async (query) => {
      searched.push(query);
      const lens = /^(\w+) alpha$/.exec(query)?.[1];
      if (!lens) return [];
      // every lens finds its own pages and ONE page that every question finds (the two scouts race for it)
      return [`https://shared.example/page`, ...Array.from({ length: 4 }, (_, i) => `https://${lens}-${i + 1}.example/p`)].map((url, i) => ({ title: `Result ${i + 1}`, url, snippet: 'snippet' }));
    },
    fetchPage: async (url) => {
      fetched.push(url);
      await sleep(url.includes('shared') ? 15 : 3);
      return { url, title: 'T', text: 'Some page text. '.repeat(40) };
    },
  });
}

async function start(parallel: string, o: { leads?: string } = {}): Promise<string> {
  process.env.LRA_PARALLEL = parallel;
  process.env.LRA_LEAD_FOLLOWUPS = o.leads ?? '0';
  const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'How do studios use AI?', maxRounds: 1 }) })).json();
  return created.id as string;
}
async function finished(id: string, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const run = await (await fetch(`${base}/api/runs/${id}`)).json();
    if (run.status === 'finished') return run;
    await sleep(15);
  }
  throw new Error('run did not finish in time');
}
async function full(parallel: string, o: { leads?: string } = {}) {
  install();
  const id = await start(parallel, o);
  const run = await finished(id);
  const events = (await (await fetch(`${base}/api/runs/${id}/events`)).json()) as Ev[];
  const notes = (await (await fetch(`${base}/api/runs/${id}/notes`)).json()) as { noteId: string; url: string }[];
  const report = await (await fetch(`${base}/api/runs/${id}/report`)).text();
  const cache = JSON.parse(readFileSync(join(dir, id, 'sections.json'), 'utf8')) as { sections: Record<string, unknown> };
  const lines = readFileSync(join(dir, id, 'events.jsonl'), 'utf8').split('\n').filter(Boolean);
  return { id, run, events, notes, report, cache, lines };
}
const headings = (report: string) => [...report.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
const body = (report: string) => headings(report).slice(1, headings(report).indexOf('What we could not find out'));
// scout A gets practice, technology, economics; scout B gets research, forecast, risks
const isScoutA = (user: string) => ['practice', 'technology', 'economics'].some((l) => user.includes(`[${l}]`));

test('two lanes: ids unique and gap-free, log append-ordered, shared page fetched once, report order fixed whichever scout is slower', async () => {
  const outs = [];
  for (const slowA of [true, false]) {
    // the slow scout's calls take 25 ms, the other's 2 ms; sections finish in reverse order of the outline
    delayOf = (system, user) => {
      if (system.includes('Role: editor. Section')) return 40 - 8 * (LENS_IDS.findIndex((l) => user.includes(`H-${l}`)) % 5);
      if (!system.includes('Role: scout') && !system.includes('Role: page reader')) return 1;
      return isScoutA(user) === slowA ? 25 : 2;
    };
    const o = await full('2');
    outs.push(o);
    assert.equal(o.run.reason, 'max_rounds');
    // note ids
    const ids = o.notes.map((n) => n.noteId);
    assert.equal(new Set(ids).size, ids.length, 'unique');
    assert.deepEqual(ids, ids.map((_, i) => 'n' + String(i + 1).padStart(3, '0')), 'no gaps');
    assert.equal(o.notes.filter((n) => n.url.includes('shared.example')).length, 1, 'a page both scouts want is saved once');
    assert.equal(fetched.filter((u) => u.includes('shared.example')).length, 1, 'and fetched once');
    assert.equal(new Set(fetched).size, fetched.length, 'no url fetched twice');
    // event log: complete, ordered, every line whole
    assert.deepEqual(o.events.map((e) => e.seq), o.events.map((_, i) => i + 1));
    assert.equal(o.lines.length, o.events.length);
    for (const l of o.lines) JSON.parse(l);
    // the lanes really interleaved, and note.saved events carry ids that match the notes
    const idx = (a: string) => o.events.map((e, i) => (e.agent === a && e.type === 'tool.called' && e.data.tool === 'fetch_page' ? i : -1)).filter((i) => i >= 0);
    assert.ok(Math.min(...idx('scout-b')) < Math.max(...idx('scout-a')), 'scout-b started before scout-a was done');
    assert.deepEqual(o.events.filter((e) => e.type === 'note.saved').map((e) => e.data.noteId).sort(), ids);
    assert.ok(maxInflight >= 2 && maxInflight <= 2, `peak ${maxInflight} concurrent requests`);
    // the section cache has every written section
    const written = o.events.filter((e) => e.type === 'report.section' && e.agent === 'editor' && e.data.noteIds.length && e.data.heading !== 'Recommendation');
    assert.equal(Object.keys(o.cache.sections).length, written.length);
  }
  assert.deepEqual(headings(outs[0].report), headings(outs[1].report), 'the report order does not depend on who finished first');
  assert.equal(headings(outs[0].report)[0], 'Recommendation');
  assert.ok(headings(outs[0].report).includes('What we could not find out'));
  assert.deepEqual(body(outs[0].report), LENS_IDS.map((l) => `H-${l}`).filter((h) => headings(outs[0].report).includes(h)), 'outline order');
  // whoever reaches the shared page first keeps it, the other scout reads its next candidate instead: 3 pages per question either way
  for (const o of outs) assert.equal(o.notes.length, 18);
});

test('lead follow-ups: a lead both scouts know is searched once', async () => {
  delayOf = (system, user) => (system.includes('Role: scout') || system.includes('Role: page reader') ? (isScoutA(user) ? 4 : 4) : 0);
  const o = await full('2', { leads: '2' });
  assert.equal(searched.filter((q) => q.startsWith('Jane Doe')).length, 1);
  assert.deepEqual(o.notes.map((n) => n.noteId), o.notes.map((_, i) => 'n' + String(i + 1).padStart(3, '0')));
});

test('LRA_PARALLEL=1: one request at a time, scout-a finishes its pages before scout-b starts', async () => {
  delayOf = () => 3;
  const o = await full('1');
  assert.equal(o.run.reason, 'max_rounds');
  assert.equal(maxInflight, 1);
  const fetchIdx = (a: string) => o.events.map((e, i) => (e.agent === a && e.type === 'tool.called' && e.data.tool === 'fetch_page' ? i : -1)).filter((i) => i >= 0);
  assert.ok(Math.max(...fetchIdx('scout-a')) < Math.min(...fetchIdx('scout-b')));
  assert.deepEqual(body(o.report), LENS_IDS.map((l) => `H-${l}`).filter((h) => headings(o.report).includes(h)));
});

test('stop: both lanes have a request in flight, the stop cancels them at once', async () => {
  install();
  delayOf = (system) => (system.includes('Role: scout') ? 'hold' : 0);
  const id = await start('2');
  const t0 = Date.now();
  while (inflight < 2 && Date.now() - t0 < 5000) await sleep(10);
  assert.equal(inflight, 2, 'one request per scout is in flight');
  await fetch(`${base}/api/runs/${id}/stop`, { method: 'POST' });
  const run = await finished(id, 3000);
  assert.equal(run.reason, 'stopped');
  assert.ok(Date.now() - t0 < 3000);
  await sleep(50);
  assert.equal(aborted, 2, 'both held requests were cancelled');
  assert.equal(inflight, 0);
});

test('the time limit cancels requests in flight too', async () => {
  install();
  delayOf = (system) => (system.includes('Role: scout') ? 'hold' : 0);
  process.env.LRA_PARALLEL = '2';
  const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'How do studios use AI?', maxRounds: 1, maxMinutes: 0.02 }) })).json();
  const run = await finished(created.id, 5000);
  assert.equal(run.reason, 'max_time');
  await sleep(50);
  assert.equal(inflight, 0);
});

test('an error in one lane cancels the other and ends the run with that error', async () => {
  install();
  // scout A (practice question) gets an HTTP 500; scout B (research question) would wait forever
  delayOf = (system, user) => {
    if (!system.includes('Role: scout')) return 0;
    return isScoutA(user) ? 'fail' : 'hold';
  };
  const id = await start('2');
  const t0 = Date.now();
  const run = await finished(id, 4000);
  assert.equal(run.reason, 'error');
  const events = (await (await fetch(`${base}/api/runs/${id}/events`)).json()) as Ev[];
  assert.match(String(events.at(-1)!.data.message), /HTTP 500/, 'the first error is the one reported');
  assert.ok(Date.now() - t0 < 4000);
  await sleep(50);
  assert.equal(inflight, 0, 'the held request of the other lane was aborted, not orphaned');
  assert.ok(aborted >= 1);
  const before = totalRequests;
  await sleep(150);
  assert.equal(totalRequests, before, 'nothing new was started after the run ended');
});
