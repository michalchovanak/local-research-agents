// Engine-guaranteed notes: every fetched page gets a save decision (a dedicated LLM call), the engine writes the
// note with the engine-supplied URL, there is no per-round note cap, and every page without a note says why.
// Uses a fake OpenAI-compatible server and fake network tools; no model, no internet.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-notes-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_PARALLEL = '1'; // this test reads notes by id (n001, n002), which is only fixed when the scouts run one after the other
process.env.WOA_LMS_BIN = '/nonexistent/lms';
process.env.WOA_MODEL = 'fake-model';
process.env.WOA_EXTRA_SOURCES = 'none';
process.env.WOA_PAGES_PER_QUESTION = '8'; // more pages per question than the old cap of 6 notes per scout and round

interface Msg { role: string; content: string | null }
const pageReads: string[] = [];
let scoutStarts = 0;
const fetched: string[] = [];

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return send({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: Msg[]; tools?: unknown[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    const reply = (content: string | null, tool_calls?: unknown[]) => send({ choices: [{ message: { role: 'assistant', content, tool_calls } }] });
    const call = (id: string, name: string, args: unknown) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    if (system.includes('Role: editor. Split')) return reply('["Q one","Q two","Q three"]');
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      pageReads.push(url);
      const q = /\/\/h\d-q(\d+)\./.exec(url)?.[1] ?? '0';
      const p = /\/(good\d)/.exec(url)?.[1] ?? '';
      if (p) {
        const quote = p === 'good2' ? 'This sentence never appears on the page at all.' : 'Some page text. Some  page\ntext.'; // good2: made up; the others differ from the page only in whitespace
        return reply(JSON.stringify({ relevant: true, title: `Facts from ${p} of question ${q}: price ${p.length * 3 + Number(q)} EUR`, quote, summary: 'Product X costs 5 EUR per month and supports end-to-end encryption since 2021. The vendor publishes an audit from 2023 and says "all notes are encrypted on the device". Pricing for teams is not stated on the page.' }));
      }
      if (url.includes('/badjson')) return reply('I could not decide, sorry.');
      return reply('{"relevant": false, "title": "", "summary": "cookie wall, no article text"}');
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) {
        const n = ++scoutStarts;
        return reply(JSON.stringify({ queries: [`question ${n}`] }));
      }
      if (user.includes('Candidate pages:')) {
        const count = [...user.matchAll(/^\d+\. /gm)].length;
        return reply(JSON.stringify({ pick: Array.from({ length: count }, (_, i) => i + 1) }));
      }
      return reply('Found pricing and encryption facts; team pricing is not known.');
    }
    if (system.includes('Role: skeptic')) {
      const ids = [...user.matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]);
      return reply(JSON.stringify(ids.map((id) => ({ id, onTopic: true, duplicateOf: null, hasCheckableClaim: true, reason: 'concrete' }))));
    }
    if (system.includes('Role: editor. Outline')) return reply('{"title": "T", "sections": [{"heading": "Findings", "noteIds": ["n001", "n002", "n999"]}]}');
    if (system.includes('Role: editor. Section')) return reply('Use X [n001, n002].');
    if (system.includes('Role: editor. Recommendation')) return reply('1. Use X first [n001, n002].');
    if (system.includes('Role: judge')) return reply('{"score": 9, "missing": []}');
    reply('?');
  });
});

let base = '';
let server: http.Server;
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.WOA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  const tools = await import('../src/engine/tools.ts');
  tools.setToolOverrides({
    fetchPage: async (url) => {
      fetched.push(url);
      return { url, title: 'T', text: url.includes('/empty') ? 'ok' : 'Some page text. '.repeat(40) };
    },
    webSearch: async (query) => {
      const n = /question (\d+)/.exec(query)?.[1];
      if (!n) return [];
      // per question: 4 good pages, a junk page (irrelevant), an empty one, one the reader cannot answer for
      return ['good1', 'good2', 'junk', 'empty', 'badjson', 'good3', 'good4'].map((p, i) => ({ title: `r ${p}`, url: `https://h${i + 1}-q${n}.example/${p}`, snippet: 's' }));
    },
  });
  const { startServer } = await import('../src/server.ts');
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

test('fetched pages become notes, there is no per-round cap, and every page without a note says why', async () => {
  const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'Which apps encrypt notes?', maxRounds: 1 }) })).json();
  let run = created;
  for (let i = 0; i < 400 && run.status !== 'finished'; i++) {
    await new Promise((r) => setTimeout(r, 25));
    run = await (await fetch(`${base}/api/runs/${created.id}`)).json();
  }
  assert.equal(run.status, 'finished');
  const events = await (await fetch(`${base}/api/runs/${created.id}/events`)).json() as { type: string; agent?: string; data: Record<string, any> }[];

  // 6 questions, 3 per scout; each question: the pick takes all 7 candidates (8 allowed), 4 of them are good pages
  for (const agent of ['scout-a', 'scout-b']) {
    const mine = events.filter((e) => e.agent === agent);
    assert.equal(mine.filter((e) => e.type === 'tool.called' && e.data.tool === 'fetch_page').length, 21, agent);
    const saved = mine.filter((e) => e.type === 'note.saved');
    assert.equal(saved.length, 12, `${agent}: 12 notes, twice the old cap of 6 per round`);
    // quote check: the made-up quote of good2 is dropped and flagged, every other note is verified
    assert.equal(saved.filter((e) => e.data.quoteVerified === false).length, 3);
    assert.equal(mine.filter((e) => e.type === 'tool.called' && e.data.tool === 'save_note').length, 12); // engine-written notes use the same events as save_note
    assert.ok(saved.every((e) => /^https:\/\//.test(e.data.url)));
    assert.ok(mine.some((e) => e.type === 'agent.moved' && e.data.to === 'drawer'));
    // every page without a note has a visible reason: 3 questions x (junk, empty, badjson)
    const reasons = mine.filter((e) => e.type === 'tool.result' && e.data.tool === 'save_note' && e.data.ok === false).map((e) => String(e.data.summary));
    assert.equal(reasons.length, 9, JSON.stringify(reasons));
    assert.equal(reasons.filter((r) => /^no note: page has nothing on the question \(cookie wall, no article text\)/.test(r)).length, 3);
    assert.equal(reasons.filter((r) => /^no note: page has almost no readable text/.test(r)).length, 3);
    assert.equal(reasons.filter((r) => /^no note: reader returned invalid JSON/.test(r)).length, 3);
  }
  // the empty page (2 chars) never reached the model; junk and badjson did
  assert.ok(!pageReads.some((u) => u.includes('/empty')));
  assert.ok(pageReads.some((u) => u.includes('/junk')));
  // the invalid reply was asked for twice (one corrective retry) before the reason was given
  assert.equal(pageReads.filter((u) => u.includes('/badjson')).length, 6 * 2);

  const notes = await (await fetch(`${base}/api/runs/${created.id}/notes`)).json();
  assert.equal(notes.length, 24);
  const first = await (await fetch(`${base}/api/runs/${created.id}/notes/n001`)).json();
  assert.match(first.url, /^https:\/\/h1-q1\.example\/good1$/); // URL supplied by the engine
  assert.match(first.body, /5 EUR/);
  assert.equal(first.quoteVerified, true);
  assert.equal(first.quote, 'Some page text. Some page text.'); // stored on one line
  const second = await (await fetch(`${base}/api/runs/${created.id}/notes/n002`)).json();
  assert.equal(second.quoteVerified, false);
  assert.ok(!('quote' in second), 'a quote that is not on the page is dropped');
  assert.equal(fetched.length, 42);
  assert.ok(run.reason === 'max_rounds');
  const verdict = events.find((e) => e.type === 'judge.verdict')!;
  assert.equal(verdict.data.done, false);
});
