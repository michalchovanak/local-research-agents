// The human in the loop: context facts, questions, the intake wait, comments with their effects, the editor's triage, the
// acceptance gate, provenance markers in the report, continuation. Everything runs on the mock provider or a fake LLM;
// nothing sleeps for real (the intake wait uses an injected sleeper).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-human-'));
process.env.WOA_RUNS_DIR = dir;
process.env.WOA_MOCK_SPEED = '0.01';
process.env.WOA_LMS_BIN = '/nonexistent/lms';
process.env.WOA_PARALLEL = '2';
delete process.env.WOA_MODEL;
delete process.env.WOA_MOCK_ASK;
delete process.env.WOA_INTAKE_WAIT;
delete process.env.WOA_HUMAN_NAME;

const { startServer } = await import('../src/server.ts');
const human = await import('../src/engine/human.ts');
const flow = await import('../src/engine/humanflow.ts');
const store = await import('../src/engine/store.ts');
const report = await import('../src/engine/report.ts');
const verdict = await import('../src/engine/verdict.ts');
const { createLlmProvider } = await import('../src/engine/agents.ts');
const { createMockProvider } = await import('../src/engine/mock.ts');
const { queryPrompt } = await import('../src/engine/harvest.ts');
const { recompose } = await import('../scripts/recompose.ts');
import type { Ctx, Provider } from '../src/engine/types.ts';

let server: http.Server;
let base = '';
before(async () => {
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  flow.setIntakeSleeper();
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Ev { seq: number; type: string; agent?: string; data: Record<string, any> }
const api = async (path: string, init?: RequestInit) => {
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, text, json: () => JSON.parse(text) };
};
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) =>
  api(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | false | undefined> | T | null | false | undefined, ms = 30000): Promise<T> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(10);
  }
  throw new Error('timed out');
}
const getRun = async (id: string) => (await api('/api/runs/' + id)).json();
const finished = (id: string) => until(async () => ((r) => (r.status === 'finished' ? r : null))(await getRun(id)));
const eventsOf = async (id: string): Promise<Ev[]> => (await api(`/api/runs/${id}/events`)).json();
/** a sleeper that never wakes by itself (only an answer, "continue", a stop or an abort ends the wait) */
const neverSleeper = (_ms: number, signal: AbortSignal) => new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));

// ---------- pure pieces ----------

test('context becomes facts, one per line or sentence, without rewriting; fact text never looks like a citation', () => {
  assert.deepEqual(human.splitContext('Budget: 100 EUR per month.\n- We sell in Germany. We are 3 people\n\n  '), ['Budget: 100 EUR per month.', 'We sell in Germany.', 'We are 3 people']);
  assert.deepEqual(human.splitContext('Same.\nsame.'), ['Same.']);
  assert.equal(human.splitContext(Array.from({ length: 40 }, (_, i) => `Fact number ${i}.`).join('\n')).length, 20);
  assert.ok(!/\[n001\]/.test(human.cleanFactText('as [n001] and [c002] say')));
  assert.equal(human.humanName({}), 'You');
  assert.equal(human.humanName({ WOA_HUMAN_NAME: ' Sam ' }), 'Sam');
  assert.equal(human.intakeWaitDefault('standard', {}), 120);
  assert.equal(human.intakeWaitDefault('quick', {}), 120);
  assert.equal(human.intakeWaitDefault('overnight', {}), 0);
  assert.equal(human.intakeWaitDefault('overnight', { WOA_INTAKE_WAIT: '30' }), 30);
  assert.equal(human.intakeWaitDefault(null, { WOA_INTAKE_WAIT: '9999' }), 600);
});

test('an answer becomes a faithful fact without the LLM', () => {
  assert.equal(human.answerFactText('What is your monthly budget?', 'Up to 100 EUR per month'), 'Budget: up to 100 EUR per month (answer to: What is your monthly budget?)');
  assert.equal(human.answerFactText('Do you need invoices in PDF?', 'yes.'), 'Yes (answer to: Do you need invoices in PDF?)');
});

test('validateAsked: caps, duplicates, answered topics, assumption required', () => {
  const st = new human.HumanState();
  const raw = (q: string, extra: object = {}) => ({ question: q, why: 'Because it matters.', assumption: 'We assume X.', ...extra });
  // only questions with an assumption; options at most 4 short strings
  const one = human.validateAsked([raw('What is your monthly budget?', { options: ['a', 'b', 'c', 'd', 'e'] }), { question: 'No assumption here at all?', why: 'x' }], st, 'Best tools');
  assert.equal(one.length, 1);
  assert.equal(one[0].options.length, 4);
  // never more than 3 open
  const many = human.validateAsked([raw('Question alpha about colours?'), raw('Question beta about shapes?'), raw('Question gamma about sizes?'), raw('Question delta about names?')], st, 'T');
  assert.equal(many.length, 3);
  // no repeat of what was asked, answered or skipped (also when reworded)
  const ask = (id: string, q: string) => st.apply({ type: 'human.asked', agent: 'editor', data: { id, by: 'editor', round: 1, question: q, why: 'w', assumption: 'a', options: [] } });
  ask('q001', 'What is your monthly budget?');
  ask('q002', 'Which region do you sell in?');
  st.apply({ type: 'human.answered', data: { questionId: 'q001', answer: '100 EUR' } });
  st.apply({ type: 'human.skipped', data: { questionId: 'q002' } });
  assert.equal(human.validateAsked([raw('What is your monthly budget for tools?'), raw('In which region do you sell?')], st, 'T').length, 0, 'repeats are dropped');
  // answered by the facts (budget fact exists now) or by the task
  assert.equal(human.validateAsked([raw('How much can you spend per month?')], st, 'T').length, 0);
  assert.equal(human.validateAsked([raw('How many people are on your team?')], new human.HumanState(), 'Tools for a team of 5 people').length, 0, 'the task already says it');
  // 6 per run
  const s6 = new human.HumanState();
  for (let i = 1; i <= 6; i++) {
    s6.apply({ type: 'human.asked', data: { id: `q00${i}`, by: 'editor', round: 1, question: `Unique question number ${i} about topic${i}?`, why: 'w', assumption: 'a', options: [] } });
    s6.apply({ type: 'human.skipped', data: { questionId: `q00${i}` } });
  }
  assert.equal(human.validateAsked([raw('A seventh brand new question about something else?')], s6, 'T').length, 0);
});

test('the human state is the replay of the log', () => {
  const st = new human.HumanState();
  const evs = [
    { type: 'human.context', data: { facts: [{ id: 'c001', text: 'Budget: 50 EUR' }] } },
    { type: 'human.asked', data: { id: 'q001', by: 'editor', round: 1, question: 'How many people use it?', why: 'w', assumption: 'a', options: ['1'] } },
    { type: 'human.waiting', data: { until: '2030-01-01T00:00:00.000Z', reason: 'intake' } },
    { type: 'human.answered', data: { questionId: 'q001', answer: '3 people' } },
    { type: 'human.resumed', data: { reason: 'answered' } },
    { type: 'human.commented', data: { id: 'h001', target: { type: 'run' }, tag: 'disagree', text: 'x', round: 1 } },
    { type: 'human.resolved', data: { inputId: 'h001', action: 'noted', by: 'editor', reply: 'ok', effects: {} } },
  ];
  const a = HumanStateOf(evs);
  assert.deepEqual(a.facts.map((f) => f.id), ['c001', 'c002']);
  assert.equal(a.facts[1].origin, 'answer');
  assert.equal(a.questions[0].status, 'answered');
  assert.equal(a.waiting, null);
  assert.equal(a.inputs[0].status, 'resolved');
  assert.deepEqual(HumanStateOf(evs.slice(0, 3)).waiting, { until: '2030-01-01T00:00:00.000Z', reason: 'intake' });
  function HumanStateOf(e: typeof evs) {
    return human.HumanState.fromEvents(e);
  }
});

test('body validation of POST /human', () => {
  const p = human.parseHumanBody;
  assert.equal(typeof p(null), 'string');
  assert.equal(typeof p({ kind: 'nope' }), 'string');
  assert.equal(typeof p({ kind: 'answer', questionId: 'q001' }), 'string');
  assert.equal(typeof p({ kind: 'answer', questionId: 'x', answer: 'a' }), 'string');
  assert.deepEqual(p({ kind: 'continue' }), { kind: 'continue' });
  assert.equal(typeof p({ kind: 'comment', target: { type: 'run' } }), 'string', 'tag or text needed');
  assert.equal(typeof p({ kind: 'comment', target: { type: 'note', id: 'n12' }, text: 'x' }), 'string');
  assert.equal(typeof p({ kind: 'comment', target: { type: 'run' }, tag: 'weak-source' }), 'string', 'weak-source needs a note');
  assert.equal(typeof p({ kind: 'comment', target: { type: 'run' }, tag: 'bogus', text: 'x' }), 'string');
  assert.equal(typeof p({ kind: 'comment', target: { type: 'run' }, text: 'x'.repeat(1001) }), 'string');
  assert.deepEqual(p({ kind: 'comment', target: { type: 'section', heading: ' What  it costs ' }, text: ' hi  there ' }), { kind: 'comment', target: { type: 'section', heading: 'What it costs' }, tag: null, text: 'hi there' });
});

// ---------- the passes keep [c001] markers; a fact is not a web source ----------

test('markers [c001]: kept by the passes, unknown ones removed, listed under "From you", not as a source', () => {
  const t = 'Given your budget of 100 EUR per month, pick the small plan [c001]. Prices start at 12 EUR [n001] [c001] .';
  assert.equal(report.fixCitationSpacing(t), 'Given your budget of 100 EUR per month, pick the small plan [c001]. Prices start at 12 EUR [n001] [c001].');
  assert.equal(report.normalizeCitations('x [c001, c002] and [n001, n002]'), 'x [c001] [c002] and [n001] [n002]');
  assert.equal(report.sanitizeCitations('A [c001] B [c009] C [n001] D [n099]', new Set(['c001', 'n001'])), 'A [c001] B C [n001] D');
  const stripped = report.stripNotFoundSentences('We start small [c001]. The sources do not state the price [n001].');
  assert.equal(stripped, 'We start small [c001].');
  assert.equal(report.numbersToDigits('Given your budget [c001], it takes three weeks [n001].'), 'Given your budget [c001], it takes 3 weeks [n001].');
  assert.equal(report.polishText('Given your budget [c001]. According to the unclassified source, it is cheap [n001].', { stripNotFound: true }), 'Given your budget [c001]. It is cheap [n001].');
  const note = { noteId: 'n001', title: 'Pricing page', url: 'https://acme.example/pricing', by: 'scout-a', round: 1, lens: 'economics', sourceType: 'primary', published: '2026-03', verdict: 'keep', reason: null, body: 'b' } as import('../src/engine/types.ts').Note;
  const facts = [{ id: 'c001', text: 'Budget: 100 EUR per month', origin: 'context' as const, round: 0 }, { id: 'c002', text: 'Unused', origin: 'context' as const, round: 0 }];
  const body = '# T\n\n## Recommendation\n\n1. Go small [n001] [c001].\n';
  const a = report.appendSources(body, [note], { facts, assumptions: [{ question: 'Which region?', assumption: 'We assume the EU.' }] });
  assert.match(a, /## Sources\n\n- \[n001\] Pricing page — acme\.example, 2026-03 — https:\/\/acme\.example\/pricing\n/);
  assert.match(a, /### From you\n\n- \[c001\] Budget: 100 EUR per month\n/);
  assert.ok(!a.includes('Unused'), 'only the facts the report uses are listed');
  assert.match(a, /### Assumptions\n\n- We assume the EU\. \(asked: Which region\?; not answered\)\n/);
  assert.ok(!/- \[c001\].*https?:/.test(a), 'a fact has no url');
  // idempotent: a second append replaces the first (sub-lists belong to Sources)
  assert.equal(report.appendSources(a, [note], { facts, assumptions: [{ question: 'Which region?', assumption: 'We assume the EU.' }] }), a);
  // the glossary stays last, the sources part before it
  const g = report.appendGlossary(a, [{ term: 'Plan', explanation: 'A tier.' }]);
  assert.ok(g.indexOf('### Assumptions') < g.indexOf('## Terms explained'));
  // a report without any human data is untouched
  assert.equal(report.appendSources(body, [note]), report.appendSources(body, [note], { facts: [], assumptions: [] }));
});

test('a flagged note is at most weak; a rejected note stays rejected', () => {
  const n = { noteId: 'n001', title: 't', url: 'u', by: 'a', round: 1, lens: 'risks', sourceType: 'primary', published: '2026-01', quoteVerified: true, verdict: null, reason: null, body: 'b', flagged: true } as import('../src/engine/types.ts').Note;
  const ok = { onTopic: true, duplicateOf: null, hasCheckableClaim: true, reason: 'fine' };
  const d = verdict.deriveVerdict(n, ok);
  assert.equal(d.verdict, 'weak');
  assert.ok(d.weakReasons.includes('flagged by the requester'));
  assert.equal(verdict.deriveVerdict(n, { ...ok, onTopic: false }).verdict, 'reject');
  assert.equal(verdict.deriveVerdict({ ...n, flagged: false }, ok).verdict, 'keep');
});

// ---------- prompts carry the facts (fake LLM) ----------

test('facts, assumptions and instructions reach the prompts; without them the prompts are unchanged', async () => {
  const seen: { system: string; user: string }[] = [];
  const fake = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => {
      const j = JSON.parse(b) as { messages: { content: string }[] };
      seen.push({ system: j.messages[0].content, user: j.messages[1].content });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '[]' } }] }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const prevUrl = process.env.WOA_LLM_URL;
  process.env.WOA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  try {
    const mkCtx = (withFacts: boolean): Ctx =>
      ({
        task: 'Best e-commerce tools',
        round: 1,
        checkpoint() {},
        status() {},
        usage() {},
        notes: () => [],
        human: () => ({
          facts: withFacts ? [{ id: 'c001', text: 'Budget: 100 EUR per month', origin: 'context', round: 0 }] : [],
          assumptions: withFacts ? [{ question: 'Which region?', assumption: 'We assume the EU.' }] : [],
          instructionsFor: (h: string) => (withFacts && h === 'Recommendation' ? ['Keep it to three steps'] : []),
        }),
      }) as unknown as Ctx;
    const p = createLlmProvider('fake');
    const note = { noteId: 'n001', title: 'T', url: 'https://x.example', by: 'a', round: 1, lens: 'economics', sourceType: 'primary', published: null, verdict: 'keep', reason: null, body: 'Body', pinned: true } as import('../src/engine/types.ts').Note;
    const calls = async (c: Ctx) => {
      seen.length = 0;
      await p.plan(c);
      await p.next(c, { missing: [], coverage: {}, previous: [] });
      await p.outline(c, [note], { missing: [], uncovered: [] });
      await p.section(c, { heading: 'What it costs and returns', notes: [note] });
      await p.recommend(c, [{ heading: 'A', text: 'x [n001]' }], [note]);
      await p.judge(c, 'Report [n001]', []);
      await p.askHuman(c, { phase: 'intake', room: 2, asked: [] });
      return [...seen];
    };
    const withF = await calls(mkCtx(true));
    assert.equal(withF.length >= 7, true);
    for (const s of withF) {
      assert.match(s.user, /What the requester told us about their situation/, s.system.slice(0, 80));
      assert.match(s.user, /\[c001\] Budget: 100 EUR per month/);
      assert.match(s.user, /Working assumptions/);
      assert.match(s.user, /We assume the EU\./);
    }
    const section = withF.find((s) => /Role: editor\. Section/.test(s.system))!;
    assert.match(section.system, /Given your budget/, 'the writer is told how to write what rests on a fact');
    assert.match(section.system, /never invent facts about the requester/i);
    assert.match(section.user, /the requester marked this note important/);
    const rec = withF.find((s) => /Role: editor\. Recommendation/.test(s.system))!;
    assert.match(rec.user, /Instructions from the requester for this section[\s\S]*Keep it to three steps/);
    assert.match(withF.find((s) => /Role: judge\. Score/.test(s.system))!.system, /tailored to it/);
    // the same calls without facts: no requester wording anywhere
    const without = await calls(mkCtx(false));
    for (const s of without.filter((x) => !/Questions for the requester/.test(x.system))) assert.ok(!/requester/i.test(s.user.replace(/important to the requester|the requester marked this note important/g, '')), 'no requester block without facts: ' + s.system.slice(60, 120) + ' // ' + s.user.slice(0, 400));
    assert.ok(!/Given your budget/.test(without.find((s) => /Role: editor\. Section/.test(s.system))!.system));
    // the scouts' query prompt and the page reader
    const q = queryPrompt({ task: 'T', question: { text: 'Q?', lens: 'economics' }, n: 3, requester: 'What the requester told us about their situation (...):\n[c001] Budget\n\n' });
    assert.match(q, /\[c001\] Budget/);
    assert.ok(!/requester/.test(queryPrompt({ task: 'T', question: { text: 'Q?', lens: 'economics' }, n: 3 })));
  } finally {
    if (prevUrl === undefined) delete process.env.WOA_LLM_URL;
    else process.env.WOA_LLM_URL = prevUrl;
    fake.closeAllConnections();
    fake.close();
  }
});

// ---------- a run with no human activity ----------

test('regression: without context and questions there are no human.* events; with context only human.context', async () => {
  const a = (await post('/api/runs', { task: 'Why is the sky blue?', mock: true })).json();
  await finished(a.id);
  const ea = await eventsOf(a.id);
  assert.deepEqual(ea.filter((e) => e.type.startsWith('human.')), []);
  assert.deepEqual(ea[0].data.human, { id: 'human', name: 'You' });
  assert.equal(ea[0].data.agents.length, 6, 'the human is not in the agents list');
  assert.equal((await getRun(a.id)).waiting, null);
  const ra = await getRun(a.id);
  assert.deepEqual([ra.context, ra.facts, ra.questions, ra.inputs], [null, [], [], []]);
  assert.ok(!/## Sources[\s\S]*### (From you|Assumptions)/.test((await api(`/api/runs/${a.id}/report`)).text));

  const b = (await post('/api/runs', { task: 'Why is the sky blue?', mock: true, context: 'Budget: 100 EUR per month.\nWe are a team of 3 people.' })).json();
  assert.equal(b.context, 'Budget: 100 EUR per month.\nWe are a team of 3 people.');
  await finished(b.id);
  const eb = await eventsOf(b.id);
  const hb = eb.filter((e) => e.type.startsWith('human.'));
  assert.deepEqual(hb.map((e) => e.type), ['human.context']);
  assert.deepEqual(hb[0].data.facts, [{ id: 'c001', text: 'Budget: 100 EUR per month.' }, { id: 'c002', text: 'We are a team of 3 people.' }]);
  assert.equal(eb[1].type, 'human.context', 'right after run.started');
  const rb = await getRun(b.id);
  assert.deepEqual(rb.facts.map((f: { id: string; origin: string }) => [f.id, f.origin]), [['c001', 'context'], ['c002', 'context']]);
  const rep = (await api(`/api/runs/${b.id}/report`)).text;
  assert.match(rep, /Given what you told us, keep the first step small \[c001\] \[c002\]\./, 'the mock recommendation rests on the facts');
  assert.match(rep, /### From you\n\n- \[c001\] Budget: 100 EUR per month\.\n- \[c002\] We are a team of 3 people\./);
  // recompose passes the facts too
  const rc = await recompose(b.id, { mock: true });
  const text = readFileSync(rc.file, 'utf8');
  assert.match(text, /\[c001\] \[c002\]/);
  assert.match(text, /### From you/);
});

test('POST /api/runs validates context and intakeWaitSec', async () => {
  assert.equal((await post('/api/runs', { task: 't', mock: true, context: 5 })).status, 400);
  assert.equal((await post('/api/runs', { task: 't', mock: true, context: 'x'.repeat(2001) })).status, 400);
  assert.equal((await post('/api/runs', { task: 't', mock: true, intakeWaitSec: -1 })).status, 400);
  assert.equal((await post('/api/runs', { task: 't', mock: true, intakeWaitSec: 601 })).status, 400);
  assert.equal((await post('/api/runs', { task: 't', mock: true, intakeWaitSec: 'soon' })).status, 400);
  const r = (await post('/api/runs', { task: 't', mock: true, intakeWaitSec: 0, maxRounds: 1, context: 'x'.repeat(2000) })).json();
  assert.equal(r.intakeWaitSec, 0);
  await finished(r.id);
  const d = (await post('/api/runs', { task: 't', mock: true, depth: 'overnight', maxRounds: 1 })).json();
  assert.equal(d.intakeWaitSec, 0, 'overnight does not wait by default');
  await finished(d.id);
  const q = (await post('/api/runs', { task: 't', mock: true, depth: 'quick' })).json();
  assert.equal(q.intakeWaitSec, 120);
  await post(`/api/runs/${q.id}/stop`);
  await finished(q.id);
});

// ---------- questions and the intake wait ----------

test('intake: questions are asked, the run waits, an answer and a skip end the wait; answer becomes a fact, skip an assumption', async () => {
  process.env.WOA_MOCK_ASK = '1';
  flow.setIntakeSleeper(neverSleeper);
  try {
    const r = (await post('/api/runs', { task: 'Best e-commerce tools for a small shop', mock: true, intakeWaitSec: 300 })).json();
    const w = await until(async () => ((x) => (x.waiting ? x : null))(await getRun(r.id)));
    assert.equal(w.waiting.reason, 'intake');
    assert.ok(Date.parse(w.waiting.until) > Date.now());
    assert.deepEqual(w.questions.map((q: { id: string; status: string }) => [q.id, q.status]), [['q001', 'open'], ['q002', 'open']]);
    assert.equal(w.questions[0].by, 'editor');
    assert.ok(w.questions[0].why && w.questions[0].assumption && Array.isArray(w.questions[0].options));
    assert.equal(w.round, 0, 'planning has not started');
    // validation
    assert.equal((await post(`/api/runs/${r.id}/human`, { kind: 'answer', questionId: 'q009', answer: 'x' })).status, 404);
    assert.equal((await post(`/api/runs/${r.id}/human`, { kind: 'answer', questionId: 'q001', answer: '' })).status, 400);
    assert.equal((await post(`/api/runs/${r.id}/human`, { kind: 'comment', target: { type: 'note', id: 'n001' }, text: 'x' })).status, 404, 'no such note yet');
    // answer one, skip the other
    const ans = await post(`/api/runs/${r.id}/human`, { kind: 'answer', questionId: 'q001', answer: 'Up to 100 EUR per month' });
    assert.equal(ans.status, 201);
    assert.equal(ans.json().type, 'human.answered');
    assert.equal((await post(`/api/runs/${r.id}/human`, { kind: 'answer', questionId: 'q001', answer: 'again' })).status, 409);
    const sk = await post(`/api/runs/${r.id}/human`, { kind: 'skip', questionId: 'q002' });
    assert.equal(sk.json().type, 'human.skipped');
    await finished(r.id);
    const evs = await eventsOf(r.id);
    const types = evs.map((e) => e.type);
    const iWait = types.indexOf('human.waiting');
    const iRes = types.indexOf('human.resumed');
    assert.ok(iWait > 0 && iRes > iWait && iRes < types.indexOf('round.started'), 'the wait is before the first plan');
    assert.equal(evs[iRes].data.reason, 'answered');
    assert.equal(evs[iWait].data.reason, 'intake');
    const fin = await getRun(r.id);
    assert.equal(fin.waiting, null);
    const fact = fin.facts.find((f: { origin: string }) => f.origin === 'answer');
    assert.equal(fact.text, 'Budget: up to 100 EUR per month (answer to: What is your monthly budget for these tools?)');
    assert.equal(fact.ref, 'q001');
    assert.equal(fin.questions[0].answer, 'Up to 100 EUR per month');
    assert.equal(fin.questions[1].status, 'skipped');
    // later questions: the judge after round 1's verdict, the editor at round 2; none repeats
    assert.ok(fin.questions.length >= 3 && fin.questions.length <= 6);
    assert.equal(new Set(fin.questions.map((q: { question: string }) => q.question)).size, fin.questions.length);
    assert.ok(fin.questions.some((q: { by: string }) => q.by === 'judge'));
    assert.ok(fin.questions.filter((q: { status: string }) => q.status === 'open').length <= 3);
    // the report rests on the answer and names the assumptions it relied on
    const rep = (await api(`/api/runs/${r.id}/report`)).text;
    assert.match(rep, new RegExp(`\\[${fact.id}\\]`));
    assert.match(rep, new RegExp(`### From you\\n\\n- \\[${fact.id}\\] Budget: up to 100 EUR`));
    assert.match(rep, /### Assumptions\n\n- We assume a team of up to 5 people\. \(asked: How many people will use them\?; not answered\)/);
    assert.match(rep, /Assuming a team of up to 5 people/, 'the recommendation treats an unanswered question as an assumption');
    assert.match(rep, /We worked with these assumptions because you have not answered/, 'and so does "What we could not find out"');
    // a finished run takes no answers
    assert.equal((await post(`/api/runs/${r.id}/human`, { kind: 'skip', questionId: fin.questions.find((q: { status: string }) => q.status === 'open')?.id ?? 'q001' })).status, 409);
  } finally {
    flow.setIntakeSleeper();
    delete process.env.WOA_MOCK_ASK;
  }
});

test('intake wait: "continue" ends it; a timeout ends it; zero seconds never waits; nothing is asked when the context answers it', async () => {
  process.env.WOA_MOCK_ASK = '1';
  try {
    flow.setIntakeSleeper(neverSleeper);
    const a = (await post('/api/runs', { task: 'Tools', mock: true, intakeWaitSec: 300, maxRounds: 1 })).json();
    await until(async () => (await getRun(a.id)).waiting);
    assert.equal((await post(`/api/runs/${a.id}/human`, { kind: 'continue' })).status, 200);
    await finished(a.id);
    assert.equal((await eventsOf(a.id)).find((e) => e.type === 'human.resumed')!.data.reason, 'skipped');
    assert.deepEqual((await getRun(a.id)).questions.slice(0, 2).map((q: { status: string }) => q.status), ['open', 'open'], 'unanswered questions stay open');

    flow.setIntakeSleeper(() => Promise.resolve()); // the clock runs out at once
    const b = (await post('/api/runs', { task: 'Tools', mock: true, intakeWaitSec: 300, maxRounds: 1 })).json();
    await finished(b.id);
    assert.equal((await eventsOf(b.id)).find((e) => e.type === 'human.resumed')!.data.reason, 'timeout');

    flow.setIntakeSleeper(neverSleeper);
    const c = (await post('/api/runs', { task: 'Tools', mock: true, intakeWaitSec: 0, maxRounds: 1 })).json();
    await finished(c.id);
    const ec = await eventsOf(c.id);
    assert.ok(ec.some((e) => e.type === 'human.asked'), 'it still asks, the answer may come later');
    assert.ok(!ec.some((e) => e.type === 'human.waiting' || e.type === 'human.resumed'));

    const d = (await post('/api/runs', { task: 'Tools for a team of 5 people', mock: true, intakeWaitSec: 300, maxRounds: 1, context: 'Budget: 80 EUR per month.' })).json();
    await finished(d.id);
    const ed = await eventsOf(d.id);
    assert.ok(!ed.some((e) => e.type === 'human.waiting'), 'no wait when nothing is asked');
    assert.ok(!ed.filter((e) => e.type === 'human.asked').some((e) => /budget|how many people/i.test(e.data.question)), 'task and context already answer budget and team size');
  } finally {
    flow.setIntakeSleeper();
    delete process.env.WOA_MOCK_ASK;
  }
});

test('stopping the run ends the intake wait', async () => {
  process.env.WOA_MOCK_ASK = '1';
  flow.setIntakeSleeper(neverSleeper);
  try {
    const a = (await post('/api/runs', { task: 'Tools', mock: true, intakeWaitSec: 300 })).json();
    await until(async () => (await getRun(a.id)).waiting);
    await post(`/api/runs/${a.id}/stop`);
    assert.equal((await finished(a.id)).reason, 'stopped');
  } finally {
    flow.setIntakeSleeper();
    delete process.env.WOA_MOCK_ASK;
  }
});

// ---------- comments: immediate effects, API rules ----------

test('comment tags have immediate effects; same-origin and validation; comments on a finished run stay queued', async () => {
  const r = (await post('/api/runs', { task: 'Tag test', mock: true, maxRounds: 2 })).json();
  await finished(r.id);
  const notes = (await api(`/api/runs/${r.id}/notes`)).json() as { noteId: string; verdict: string; weakReasons?: string[]; pinned?: boolean }[];
  const keep = notes.find((n) => n.verdict === 'keep')!;
  const rejected = notes.find((n) => n.verdict === 'reject')!;
  const keep2 = notes.filter((n) => n.verdict === 'keep')[1];
  assert.ok(keep && rejected && keep2);
  const h = `/api/runs/${r.id}/human`;
  // same-origin / method / json
  assert.equal((await post(h, { kind: 'comment', target: { type: 'run' }, text: 'x' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post(h, { kind: 'comment', target: { type: 'run' }, text: 'x' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await api(h)).status, 405);
  assert.equal((await post(h, { kind: 'comment', target: { type: 'run' }, text: 'x' }, { origin: base })).status, 201);
  assert.equal((await api(h, { method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await post(h, { kind: 'comment', target: { type: 'note', id: 'n999' }, text: 'x' })).status, 404);
  assert.equal((await post(h, { kind: 'comment', target: { type: 'run' } })).status, 400);
  assert.equal((await post('/api/runs/20250101-000000-abcd/human', { kind: 'continue' })).status, 404);
  assert.equal((await post(h, { kind: 'continue' })).status, 409, 'a finished run takes comments only');
  // weak-source: a kept note becomes weak, with the reason; it is announced as a note.reviewed
  const c1 = await post(h, { kind: 'comment', target: { type: 'note', id: keep.noteId }, tag: 'weak-source' });
  assert.equal(c1.status, 201);
  const ev = c1.json();
  assert.equal(ev.type, 'human.commented');
  assert.equal(ev.data.id, 'h002');
  assert.equal(ev.data.tag, 'weak-source');
  assert.deepEqual(ev.data.target, { type: 'note', id: keep.noteId });
  const after = (await api(`/api/runs/${r.id}/notes/${keep.noteId}`)).json();
  assert.equal(after.verdict, 'weak');
  assert.ok(after.weakReasons.includes('flagged by the requester'));
  const tail = (await eventsOf(r.id)).slice(-2);
  assert.deepEqual([tail[0].type, tail[1].type, tail[1].data.verdict], ['human.commented', 'note.reviewed', 'weak']);
  // a rejected note stays rejected; the flag never raises a verdict
  await post(h, { kind: 'comment', target: { type: 'note', id: rejected.noteId }, tag: 'weak-source' });
  assert.equal((await api(`/api/runs/${r.id}/notes/${rejected.noteId}`)).json().verdict, 'reject');
  // important: pinned, verdict unchanged, also on a rejected note
  await post(h, { kind: 'comment', target: { type: 'note', id: keep2.noteId }, tag: 'important', text: 'This one matters' });
  const pinned = (await api(`/api/runs/${r.id}/notes/${keep2.noteId}`)).json();
  assert.equal(pinned.pinned, true);
  assert.equal(pinned.verdict, 'keep');
  await post(h, { kind: 'comment', target: { type: 'note', id: rejected.noteId }, tag: 'important' });
  const rj = (await api(`/api/runs/${r.id}/notes/${rejected.noteId}`)).json();
  assert.deepEqual([rj.pinned, rj.verdict], [true, 'reject']);
  // run counters stay right after the late review events
  const run = await getRun(r.id);
  assert.equal(run.usableNoteCount, ((await api(`/api/runs/${r.id}/notes`)).json() as { verdict: string }[]).filter((n) => n.verdict !== 'reject').length);
  // queued on the finished run
  assert.equal(run.status, 'finished');
  assert.ok(run.inputs.length >= 5 && run.inputs.every((i: { status: string }) => i.status === 'queued'));
  assert.equal(run.inputs[1].tag, 'weak-source');
  assert.equal(run.eventCount, (await eventsOf(r.id)).length);
  (globalThis as { __tagRun?: string }).__tagRun = r.id;
});

// ---------- triage ----------

test('triage: every action, its effects, one resolution per input; research questions join the next plan', async () => {
  process.env.WOA_MOCK_ASK = '1';
  flow.setIntakeSleeper(neverSleeper);
  try {
    const r = (await post('/api/runs', { task: 'Triage test', mock: true, intakeWaitSec: 300, maxRounds: 1, context: 'Budget: 100 EUR per month.' })).json();
    await until(async () => (await getRun(r.id)).waiting);
    const h = `/api/runs/${r.id}/human`;
    const send = (text: string, tag?: string) => post(h, { kind: 'comment', target: { type: 'run' }, ...(tag ? { tag } : {}), text });
    await send('We are a team of 4 and we sell in Germany');
    await send('Vendor X claims 99 percent uptime', 'disagree');
    await send('What about pricing for annual plans');
    await send('Revise: keep the recommendation to three steps');
    await send('That is an off topic joke');
    await send('Thanks for the update.');
    assert.equal((await getRun(r.id)).inputs.filter((i: { status: string }) => i.status === 'queued').length, 6, 'comments queue while the team waits');
    await post(h, { kind: 'continue' });
    await finished(r.id);
    const evs = await eventsOf(r.id);
    const resolved = evs.filter((e) => e.type === 'human.resolved');
    assert.deepEqual(resolved.map((e) => e.data.inputId), ['h001', 'h002', 'h003', 'h004', 'h005', 'h006'], 'exactly one resolution per input, in order');
    assert.deepEqual(resolved.map((e) => e.data.action), ['context', 'verify', 'question', 'revise', 'declined', 'noted']);
    assert.ok(resolved.every((e) => e.agent === 'editor' && e.data.by === 'editor' && typeof e.data.reply === 'string' && e.data.reply.length > 0));
    // resolved before the first plan (checkpoint: before planning)
    assert.ok(evs.findIndex((e) => e.type === 'human.resolved') < evs.findIndex((e) => e.type === 'round.started'));
    const fin = await getRun(r.id);
    const fact = fin.facts.find((f: { origin: string }) => f.origin === 'comment');
    assert.equal(fact.text, 'We are a team of 4 and we sell in Germany');
    assert.equal(fact.ref, 'h001');
    assert.equal(resolved[0].data.effects.factId, fact.id);
    assert.ok(resolved[1].data.effects.question.startsWith('Is it true that Vendor X claims 99 percent uptime'));
    assert.equal(resolved[3].data.effects.section, 'Recommendation');
    assert.equal(resolved[3].data.effects.instruction, 'Revise: keep the recommendation to three steps');
    assert.deepEqual(resolved[4].data.effects, {});
    assert.ok(fin.inputs.every((i: { status: string; resolution?: { action: string } }) => i.status === 'resolved' && i.resolution));
    // the claim is a research question, never evidence: it is asked in the plan, and no fact or note was made from it
    const round1 = evs.find((e) => e.type === 'round.started')!;
    assert.ok(round1.data.questions.some((q: string) => q.startsWith('Is it true that Vendor X claims')));
    assert.ok(round1.data.questions.includes('What about pricing for annual plans'));
    assert.ok(round1.data.questions.length <= 8);
    assert.ok(!fin.facts.some((f: { text: string }) => /uptime/.test(f.text)));
  } finally {
    flow.setIntakeSleeper();
    delete process.env.WOA_MOCK_ASK;
  }
});

function stubCtx(round = 1): Ctx {
  return { task: 'T', round, checkpoint() {}, move() {}, status() {}, say() {}, usage() {}, sleep: () => Promise.resolve(), notes: () => [] } as unknown as Ctx;
}
function stubProvider(over: Partial<Provider>): Provider {
  return { ...(createMockProvider() as Provider), ...over };
}

test('triage is defensive: malformed output never crashes, every input is resolved, bad effects are replaced', async () => {
  const h = store.createRun({ task: 'T', maxRounds: 2, maxMinutes: 5, mock: true, model: 'mock' });
  const hs = h.human;
  const add = (text: string, tag: string | null = null, target: object = { type: 'run' }) => flow.applyHumanBody(h, { kind: 'comment', target, tag, text } as never, true);
  for (let i = 0; i < 7; i++) add(`comment number ${i}`);
  const garbage = stubProvider({
    async triage() {
      return [
        { inputId: 'h001', action: 'EXPLODE', reply: 'x' }, // unknown action
        { inputId: 'h002', action: 'context', reply: 'ok', fact: '' }, // context with nothing to store -> still has the comment text
        { inputId: 'h003', action: 'declined', reply: '' }, // declined without a reason
        { inputId: 'h004', action: 'verify', reply: 'Will check.', question: 'x' }, // question too short -> engine builds one
        { inputId: 'h009', action: 'noted', reply: 'unknown input' }, // not ours
        { inputId: 'h005', action: 'revise', reply: 'ok', instruction: '', section: 'Nowhere' }, // revise: instruction falls back to the text, section to Recommendation
        { inputId: 'h005', action: 'noted', reply: 'duplicate answer is ignored' },
      ] as never;
    },
  });
  await flow.triageInputs(h, stubCtx(), garbage, { at: 'planning', roundsLeft: 1 });
  assert.equal(hs.queuedInputs().length, 0, 'all seven are resolved');
  const by = (id: string) => hs.input(id)!.resolution!;
  assert.equal(by('h001').action, 'noted');
  assert.equal(by('h001').reply, 'Thanks, I noted this.');
  assert.equal(by('h002').action, 'context');
  assert.equal(by('h002').effects.fact, 'comment number 1');
  assert.equal(by('h003').action, 'noted', 'a decline needs a reason');
  assert.equal(by('h004').action, 'verify');
  assert.match(by('h004').effects.question!, /^Is it true that comment number 3\?/);
  assert.equal(by('h005').effects.section, 'Recommendation');
  assert.equal(by('h005').effects.instruction, 'comment number 4');
  assert.equal(by('h006').action, 'noted');
  assert.equal(by('h007').action, 'noted');
  assert.equal(hs.research.length, 1, 'only the verify action queued research');
  // a provider that throws, or returns nonsense, also resolves everything
  add('after the failure');
  await flow.triageInputs(h, stubCtx(), stubProvider({ triage: async () => { throw new Error('boom'); } }), { at: 'report', roundsLeft: 1 });
  assert.equal(by('h008').action, 'noted');
  add('nonsense');
  await flow.triageInputs(h, stubCtx(), stubProvider({ triage: async () => 'not an array' as never }), { at: 'report', roundsLeft: 1 });
  assert.equal(by('h009').action, 'noted');
  // an abort is not swallowed
  add('abort me');
  const { RunAbort } = await import('../src/engine/abort.ts');
  await assert.rejects(flow.triageInputs(h, stubCtx(), stubProvider({ triage: async () => { throw new RunAbort('stopped', 'x'); } }), { at: 'report', roundsLeft: 1 }), RunAbort);
  // no round left at the last checkpoint: the reply says so
  const h2 = store.createRun({ task: 'T', maxRounds: 1, maxMinutes: 5, mock: true, model: 'mock' });
  flow.applyHumanBody(h2, { kind: 'comment', target: { type: 'run' }, tag: null, text: 'What about pricing for annual plans' }, true);
  await flow.triageInputs(h2, stubCtx(), createMockProvider(), { at: 'verdict', roundsLeft: 0 });
  assert.match(h2.human.input('h001')!.resolution!.reply, /No round is left in this run/);
  // facts are not duplicated
  const h3 = store.createRun({ task: 'T', maxRounds: 1, maxMinutes: 5, mock: true, model: 'mock' });
  for (let i = 0; i < 2; i++) flow.applyHumanBody(h3, { kind: 'comment', target: { type: 'run' }, tag: null, text: 'We use Shopify' }, true);
  await flow.triageInputs(h3, stubCtx(), createMockProvider(), { at: 'planning', roundsLeft: 1 });
  assert.deepEqual(h3.human.facts.map((f) => f.text), ['We use Shopify']);
  assert.equal(h3.human.input('h002')!.resolution!.action, 'noted');
  for (const x of [h, h2, h3]) x.finish('stopped'); // stub runs must not stay active
});

test('questions from the editor: the engine enforces 3 open and 6 per run, and never repeats', async () => {
  const h = store.createRun({ task: 'Best tools', maxRounds: 2, maxMinutes: 5, mock: true, model: 'mock' });
  const mk = (n: number, off = 0): never =>
    Array.from({ length: n }, (_, i) => ({ question: `Unique question ${i + off} about thing${i + off}?`, why: 'w', assumption: 'a' })) as never;
  const p = stubProvider({ askHuman: async () => mk(5) });
  assert.equal((await flow.askHumanQuestions(h, stubCtx(), p, 'intake')).length, 3);
  assert.equal((await flow.askHumanQuestions(h, stubCtx(), p, 'round')).length, 0, 'three are open');
  flow.applyHumanBody(h, { kind: 'skip', questionId: 'q001' }, true);
  flow.applyHumanBody(h, { kind: 'answer', questionId: 'q002', answer: 'fine' }, true);
  flow.applyHumanBody(h, { kind: 'skip', questionId: 'q003' }, true);
  // the same questions again are dropped; new ones are allowed up to 6 in all
  assert.equal((await flow.askHumanQuestions(h, stubCtx(), stubProvider({ askHuman: async () => mk(3) }), 'round')).length, 0);
  assert.equal((await flow.askHumanQuestions(h, stubCtx(), stubProvider({ askHuman: async () => mk(5, 10) }), 'round')).length, 3);
  assert.equal(h.human.questions.length, 6);
  flow.applyHumanBody(h, { kind: 'skip', questionId: 'q004' }, true);
  assert.equal((await flow.askHumanQuestions(h, stubCtx(), stubProvider({ askHuman: async () => mk(5, 20) }), 'verdict')).length, 0, 'six per run');
  // a provider that fails asks nothing
  const h2 = store.createRun({ task: 'T', maxRounds: 2, maxMinutes: 5, mock: true, model: 'mock' });
  assert.deepEqual(await flow.askHumanQuestions(h2, stubCtx(), stubProvider({ askHuman: async () => { throw new Error('x'); } }), 'intake'), []);
  h.finish('stopped');
  h2.finish('stopped');
});

// ---------- the acceptance gate ----------

test('an unresolved request blocks acceptance and triggers another round', async () => {
  const r = (await post('/api/runs', { task: 'Gate test', mock: true })).json();
  let sent = false;
  const unsub = store.subscribe(r.id, (ev) => {
    // while the judge works on round 3 (which the mock would accept) a comment arrives
    if (!sent && ev.type === 'agent.status' && ev.agent === 'judge' && ev.data.text === 'Judging the report' && store.getHandle(r.id)!.run.round === 3) {
      sent = true;
      flow.applyHumanBody(store.getHandle(r.id)!, { kind: 'comment', target: { type: 'run' }, tag: null, text: 'What about pricing for annual plans' }, true);
    }
  });
  try {
    const run = await finished(r.id);
    assert.ok(sent);
    assert.equal(run.reason, 'done');
    assert.equal(run.round, 4, 'the judge accepted round 3, the engine asked for one more');
    const evs = await eventsOf(r.id);
    const verdicts = evs.filter((e) => e.type === 'judge.verdict');
    assert.deepEqual(verdicts.map((e) => e.data.done), [false, false, false, true]);
    assert.ok(verdicts[2].data.score <= 7);
    assert.ok(verdicts[2].data.missing.some((m: string) => /^Requester input:/.test(m)));
    assert.ok(evs.findIndex((e) => e.type === 'human.resolved') < evs.findIndex((e) => e.type === 'judge.verdict' && e.data.round === 3), 'resolved after the verdict work, before the verdict is announced');
    const r4 = evs.filter((e) => e.type === 'round.started')[3];
    assert.ok(r4.data.questions.includes('What about pricing for annual plans'));
    assert.ok(!(await getRun(r.id)).inputs.some((i: { status: string }) => i.status === 'queued'));
  } finally {
    unsub();
  }
  // no round left: the run still finishes, and says so in the reply
  const l = (await post('/api/runs', { task: 'Gate test last round', mock: true, maxRounds: 3 })).json();
  let sent2 = false;
  const unsub2 = store.subscribe(l.id, (ev) => {
    if (!sent2 && ev.type === 'agent.status' && ev.agent === 'judge' && ev.data.text === 'Judging the report' && store.getHandle(l.id)!.run.round === 3) {
      sent2 = true;
      flow.applyHumanBody(store.getHandle(l.id)!, { kind: 'comment', target: { type: 'run' }, tag: null, text: 'What about pricing for annual plans' }, true);
    }
  });
  try {
    const run = await finished(l.id);
    assert.equal(run.reason, 'done');
    assert.equal(run.round, 3);
    const rs = (await eventsOf(l.id)).find((e) => e.type === 'human.resolved')!;
    assert.match(rs.data.reply, /No round is left in this run/);
  } finally {
    unsub2();
  }
});

test('WOA_PARALLEL=2: a comment arriving while the scouts work is logged in order and resolved', async () => {
  assert.equal(process.env.WOA_PARALLEL, '2');
  const r = (await post('/api/runs', { task: 'Lane test', mock: true, maxRounds: 2 })).json();
  let n = 0;
  const unsub = store.subscribe(r.id, (ev) => {
    if (ev.type === 'tool.called' && ev.data.tool === 'fetch_page' && n < 3 && store.getHandle(r.id)) {
      n++;
      flow.applyHumanBody(store.getHandle(r.id)!, { kind: 'comment', target: { type: 'run' }, tag: null, text: `We prefer cheap tools ${n}` }, true);
    }
  });
  try {
    await finished(r.id);
  } finally {
    unsub();
  }
  assert.equal(n, 3);
  const evs = await eventsOf(r.id);
  evs.forEach((e, i) => assert.equal(e.seq, i + 1, 'seq stays gapless'));
  assert.equal(evs[0].data.parallel, 2);
  assert.equal(evs.filter((e) => e.type === 'human.commented').length, 3);
  assert.equal(evs.filter((e) => e.type === 'human.resolved').length, 3);
  const run = await getRun(r.id);
  assert.equal(run.facts.filter((f: { origin: string }) => f.origin === 'comment').length, 3);
  assert.equal(new Set((await api(`/api/runs/${r.id}/notes`)).json().map((x: { noteId: string }) => x.noteId)).size, run.noteCount);
});

// ---------- continuation ----------

test('continue: a new run takes over the drawer, facts, questions and unresolved comments, and starts with triage', async () => {
  const oldId = (globalThis as { __tagRun?: string }).__tagRun!;
  assert.ok(oldId, 'the comment test ran first');
  const old = await getRun(oldId);
  const oldNotes = (await api(`/api/runs/${oldId}/notes`)).json() as { noteId: string; verdict: string; flagged?: boolean; pinned?: boolean }[];
  assert.equal((await post(`/api/runs/${oldId}/continue`, {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/runs/20250101-000000-abcd/continue', {})).status, 404);
  // add one more late comment that needs research
  await post(`/api/runs/${oldId}/human`, { kind: 'comment', target: { type: 'note', id: oldNotes[0].noteId }, tag: 'dig-deeper', text: 'missing pricing details' });
  const created = await post(`/api/runs/${oldId}/continue`, { maxRounds: 3 });
  assert.equal(created.status, 201);
  const c = created.json();
  assert.equal(c.continuedFrom, oldId);
  assert.equal(c.task, old.task);
  assert.equal((await post(`/api/runs/${oldId}/continue`, {})).status, 409, 'a run is active now');
  assert.equal((await post(`/api/runs/${c.id}/continue`, {})).status, 409, 'the new run is not finished');
  const run = await finished(c.id);
  assert.equal(run.reason, 'done');
  const evs = await eventsOf(c.id);
  assert.equal(evs[1].type, 'human.carried');
  assert.equal(evs.filter((e) => e.type === 'human.resolved').length, old.inputs.length + 1, 'every carried comment is resolved by the editor');
  const firstRound = evs.find((e) => e.type === 'round.started')!;
  assert.equal(firstRound.data.round, old.round + 1, 'rounds are numbered on');
  assert.ok(evs.findIndex((e) => e.type === 'human.resolved') < evs.findIndex((e) => e.type === 'round.started'), 'triage comes before planning');
  assert.ok(!evs.some((e) => e.type === 'human.waiting'), 'no intake in a continuation');
  const notes = (await api(`/api/runs/${c.id}/notes`)).json() as typeof oldNotes;
  for (const o of oldNotes) {
    const n = notes.find((x) => x.noteId === o.noteId)!;
    assert.deepEqual([n.verdict, n.flagged, n.pinned], [o.verdict, o.flagged, o.pinned], `${o.noteId} keeps its verdict, flag and pin`);
  }
  assert.ok(notes.length > oldNotes.length);
  assert.equal(new Set(notes.map((n) => n.noteId)).size, notes.length, 'no id is reused');
  const dig = evs.filter((e) => e.type === 'human.resolved').at(-1)!;
  assert.equal(dig.data.action, 'question');
  assert.ok(firstRound.data.questions.includes('missing pricing details'));
  assert.equal(run.inputs.length, old.inputs.length + 1);
  assert.ok(run.inputs.every((i: { status: string }) => i.status === 'resolved'));
});

test('validateAsked: a public fact is never asked at intake, and later it is marked as a lookup that admits the search failed', () => {
  const st = new human.HumanState();
  const price = { question: 'What are the exact monthly subscription costs for Relume and BYQ Supply for a team of 16?', why: '', assumption: 'We assume list prices.' };
  assert.equal(human.looksPublic(price.question), true);
  assert.equal(human.looksPublic('What is your monthly budget for these tools?'), false);
  assert.equal(human.validateAsked([price], st, 'T', 3, 'intake').length, 0, 'not asked before anyone searched');
  const later = human.validateAsked([price, { question: 'Which tools does your team use today?', why: 'Fit.', assumption: 'None.' }], st, 'T', 3, 'round');
  assert.deepEqual(later.map((q) => q.kind), ['lookup', 'you']);
  assert.equal(later[0].why, human.LOOKUP_WHY);
  const told = human.validateAsked([{ kind: 'lookup', question: 'Which vendor leads the segment in Europe?', why: 'We searched for this and could not find it.', assumption: 'Unknown.' }], st, 'T', 3, 'intake');
  assert.equal(told.length, 0, 'the model\'s own label counts too');
});

test('research questions from comments: asked ones are forgotten, unasked ones are carried into a continued run', () => {
  const comment = (id: string, q: string) => [
    { type: 'human.commented', data: { id, target: { type: 'run' }, text: q, round: 1 } },
    { type: 'human.resolved', data: { inputId: id, action: 'question', reply: 'ok', effects: { question: q, lens: 'economics' } } },
  ];
  const old = human.HumanState.fromEvents([
    { type: 'round.started', data: { round: 1, questions: ['planned one'] } },
    ...comment('i001', 'what does it cost?'),
    { type: 'round.started', data: { round: 2, questions: ['planned two', 'what does it cost?'] } }, // asked in round 2
    ...comment('i002', 'you are missing pricing'), // came in the last round: never asked
  ]);
  assert.deepEqual(old.research.map((r) => r.text), ['you are missing pricing']);
  // the continued run restores them from human.carried and asks them in its first round
  const next = human.HumanState.fromEvents([{ type: 'human.carried', data: { from: 'x', facts: [], questions: [], inputs: [], instructions: [], research: old.research } }]);
  assert.deepEqual(next.takeResearch(3), [{ text: 'you are missing pricing', lens: 'economics', inputId: 'i002' }]);
  assert.deepEqual(next.research, []);
  // an old events file without the field still loads
  assert.deepEqual(human.HumanState.fromEvents([{ type: 'human.carried', data: { from: 'x' } }]).research, []);
});

test('a comment that adds a research question does not cut a plan that a deeper focus made longer than 8', () => {
  const plan = ['practice', 'practice', 'research', 'research', 'technology', 'technology', 'forecast', 'economics', 'risks'].map((lens, i) => ({ text: `q${i}`, lens }));
  const out = flow.injectResearch(plan, [{ text: 'mine', lens: 'economics', inputId: 'i001' }]);
  assert.equal(out.length, 10);
  assert.ok(out.some((q) => q.text === 'mine'));
  for (const lens of ['practice', 'research', 'technology']) assert.equal(out.filter((q) => q.lens === lens).length, 2, lens);
  // a plan of 8 or fewer is still held at 8
  assert.equal(flow.injectResearch(plan.slice(0, 8), [{ text: 'mine', lens: 'economics', inputId: 'i001' }]).length, 8);
});

test('a skeptic reply with a stray comma still counts every entry, and a cut-off reply is asked again', async () => {
  const entry = (id: string) => `{"id":"${id}","onTopic":false,"duplicateOf":null,"hasCheckableClaim":true,"reason":"off topic"}`;
  const replies = [
    `[${entry('n001')},${entry('n002')},${entry('n003')},]`, // not valid JSON as a whole
    `[${entry('n001')},${entry('n002')},{"id":"n003","onTo`, // cut off by the token cap
    `[${entry('n003')}]`, // the second try supplies the missing one
  ];
  let asked = 0;
  const fake = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: replies[asked++] ?? '[]' } }] }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const prevUrl = process.env.WOA_LLM_URL;
  process.env.WOA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  try {
    const notes = ['n001', 'n002', 'n003'].map((noteId) => ({ noteId, title: 'T ' + noteId, url: `https://x.example/${noteId}`, by: 'a', round: 1, lens: 'economics', sourceType: 'primary', published: null, verdict: null, reason: null, body: 'B' }));
    const ctx = { task: 't', round: 1, checkpoint() {}, status() {}, usage() {}, notes: () => notes, human: () => ({ facts: [], assumptions: [], instructionsFor: () => [] }) } as unknown as Ctx;
    const p = createLlmProvider('fake');
    const first = await p.review(ctx, notes as never);
    assert.equal(asked, 1, 'every entry was read from the broken array: no second request');
    assert.deepEqual(first.map((r) => [r.noteId, r.onTopic]), [['n001', false], ['n002', false], ['n003', false]]);
    const second = await p.review(ctx, notes as never);
    assert.equal(asked, 3, 'the cut-off reply was followed by one more request');
    assert.deepEqual(second.map((r) => [r.noteId, r.onTopic]), [['n001', false], ['n002', false], ['n003', false]]);
  } finally {
    if (prevUrl === undefined) delete process.env.WOA_LLM_URL; else process.env.WOA_LLM_URL = prevUrl;
    fake.closeAllConnections();
    fake.close();
  }
});
