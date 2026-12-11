// Research focus (lenses to go deeper on / keep brief), gaps the team gives up on, and the team's own pick.
// Pure helpers first, then one run against a fake OpenAI-compatible server with fake network tools (no real model, no real web).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LENS_IDS, activeLenses, applyAcceptanceGate, coverageTable, ensureLensCoverage, finalizeNext, lensGate, parseFocus, shapeByFocus, uncoveredLenses, underCovered,
} from '../src/engine/lenses.ts';
import { GapTracker, giveUpLine, noteAnswers } from '../src/engine/gaps.ts';
import { editorRecommendSystem, focusBlock, gaveUpBlock, judgeSystem, sectionFocusLine } from '../src/engine/roles.ts';
import { notFoundText } from '../src/engine/compose.ts';
import { lensCoverage, lensesAsked } from '../src/eval/metrics.ts';
import type { RunData } from '../src/eval/load.ts';
import type { Note } from '../src/engine/types.ts';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-focus-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_PARALLEL = '1';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_MODEL = 'fake-model';
process.env.LRA_EXTRA_SOURCES = 'none';

const note = (id: string, lens: string | null, verdict: Note['verdict'] = 'keep', title = id, body = ''): Note => ({
  noteId: id, title, url: '', by: 'scout-a', round: 1, lens, sourceType: 'primary', published: null, verdict, reason: null, body,
});

// ---------- the focus object ----------

test('parseFocus: lens id -> more | less; unknown lens or value is an error; empty means none', () => {
  assert.deepEqual(parseFocus(undefined), { ok: true, focus: null });
  assert.deepEqual(parseFocus(null), { ok: true, focus: null });
  assert.deepEqual(parseFocus({}), { ok: true, focus: null });
  assert.deepEqual(parseFocus({ technology: 'more', economics: 'less' }), { ok: true, focus: { technology: 'more', economics: 'less' } });
  for (const bad of [[], 'more', 5, { legal: 'less' }, { economics: 'normal' }, { economics: true }, { economics: 'MORE' }]) assert.equal(parseFocus(bad).ok, false, JSON.stringify(bad));
});

test('shapeByFocus: a "more" lens gets 2 questions about the newest developments, a "less" lens at most 1 first and none later', () => {
  const focus = { technology: 'more', economics: 'less', risks: 'less' } as const;
  const raw = [
    ...LENS_IDS.map((l) => ({ text: `Q ${l}`, lens: l })),
    { text: 'More economics', lens: 'economics' },
    { text: 'More risks', lens: 'risks' },
  ];
  const first = shapeByFocus(ensureLensCoverage(raw, 'Topic', activeLenses(focus)), focus, 'Topic', true);
  assert.equal(first.filter((q) => q.lens === 'technology').length, 2);
  assert.ok(first.filter((q) => q.lens === 'technology').some((q) => /last 12 months/.test(q.text)));
  assert.equal(first.filter((q) => q.lens === 'economics').length, 1);
  assert.equal(first.filter((q) => q.lens === 'risks').length, 1);
  for (const l of ['practice', 'research', 'forecast']) assert.ok(first.some((q) => q.lens === l), l);
  const later = shapeByFocus(first, focus, 'Topic', false);
  assert.equal(later.filter((q) => q.lens === 'economics' || q.lens === 'risks').length, 0);
  assert.equal(later.filter((q) => q.lens === 'technology').length, 2);
  // no focus: untouched
  assert.equal(shapeByFocus(first, null, 'Topic', true), first);
  // never a "less" lens in the required set, so no template question is injected for it
  const none = ensureLensCoverage([{ text: 'A', lens: 'practice' }], 'Topic', activeLenses(focus));
  assert.ok(!none.some((q) => q.lens === 'economics' || q.lens === 'risks'));
});

test('a lens kept brief is never counted as missing: coverage, the uncovered list, finalizeNext, the acceptance gate', () => {
  const focus = { economics: 'less', risks: 'less' } as const;
  const notes: Note[] = [];
  for (const l of ['practice', 'research', 'technology', 'forecast']) for (let i = 0; i < 3; i++) notes.push(note(`n${String(notes.length + 1).padStart(3, '0')}`, l));
  assert.deepEqual(uncoveredLenses(notes), ['economics', 'risks']);
  assert.deepEqual(uncoveredLenses(notes, focus), []);
  const cov = { practice: 3, research: 3, technology: 3, forecast: 3, economics: 0, risks: 0 };
  assert.deepEqual(underCovered(cov, focus), []);
  assert.match(coverageTable(cov, focus), /economics: 0 usable note\(s\)  \(requester wants this brief/);
  assert.ok(!/risks.*needs more/.test(coverageTable(cov, focus)));
  const next = finalizeNext([], { missing: [], coverage: cov, focus }, 'T');
  assert.ok(next.length && next.every((q) => q.lens !== 'economics' && q.lens !== 'risks'));
  // gate: 4 lenses are all that can count, and they are enough
  assert.deepEqual(lensGate(['practice', 'research', 'technology', 'forecast', 'risks'], focus), { have: 4, need: 4 });
  const report = '[n001] [n002] [n003] [n004] [n005]';
  const base = { score: 9, missing: [], round: 2, notes, report, lensesCovered: ['practice', 'research', 'technology', 'forecast'] };
  assert.equal(applyAcceptanceGate({ ...base, focus }).done, true);
  const plain = applyAcceptanceGate(base);
  assert.equal(plain.done, false);
  assert.ok(plain.missing.some((m) => /Lens not covered: economics/.test(m)));
});

test('prompts: the focus is told in plain sentences, the judge may not list gaps in a brief lens, the team picks one option', () => {
  assert.equal(focusBlock(null), '');
  assert.equal(focusBlock({}), '');
  const fb = focusBlock({ technology: 'more', economics: 'less' });
  assert.match(fb, /go deeper on: new tools and technology/);
  assert.match(fb, /at least 2 questions per round/);
  assert.match(fb, /newest developments/);
  assert.match(fb, /kept brief: costs and prices/);
  assert.match(fb, /never ask the requester about them/);
  const js = judgeSystem(new Date(), false, { focus: { economics: 'less' }, gaveUp: true });
  assert.match(js, /Never list a gap in a lens the requester wants kept brief/);
  assert.match(js, /never lower the score for them/);
  assert.ok(!/research focus/.test(judgeSystem(new Date(), false)));
  assert.match(gaveUpBlock(['Vendor prices for X']), /searched for in two rounds without a usable result/);
  assert.equal(gaveUpBlock([]), '');
  assert.match(sectionFocusLine({ technology: 'more' }, ['technology']), /most room/);
  assert.match(sectionFocusLine({ economics: 'less' }, ['economics', 'economics']), /one short paragraph at most/);
  assert.equal(sectionFocusLine({ economics: 'less' }, ['economics', 'practice']), '');
  const rec = editorRecommendSystem();
  assert.match(rec, /AT MOST 4 sentences/);
  assert.match(rec, /step 1 starts by naming the ONE option the team would choose for this requester and why, in one sentence/);
  assert.match(rec, /a cited note describes/);
  assert.match(rec, /Never add a deadline/);
});

// ---------- gaps the team gives up on ----------

test('GapTracker: two rounds without a new kept note give an item up; rewording keeps the count; a matching note resets it', () => {
  const t = new GapTracker();
  const g1 = 'Which published price lists exist for Zorblax licences?';
  assert.deepEqual(t.update([g1, 'Support the report with more independent sources (it cites only 2 distinct notes; at least 4 are needed)']).length, 2);
  assert.deepEqual(t.recordRound([{ title: 'Acme survey', body: 'Studios saved 18 minutes.' }]), []);
  // the judge rephrases: still the same item, strike 1 kept
  const reworded = 'Which published price lists exist for Zorblax licences and vendors?';
  assert.deepEqual(t.update([reworded]), [reworded]);
  assert.deepEqual(t.recordRound([]), [reworded], 'second round without a note: given up');
  assert.deepEqual(t.gaveUp(), [reworded]);
  // the judge asks again in yet another wording: it is dropped from the list
  assert.deepEqual(t.update(['Which price lists exist for Zorblax licences?', 'What about case studies?']), ['What about case studies?']);
  assert.deepEqual(t.filterOpen([g1, 'Other?']), ['Other?']);
  assert.match(giveUpLine([g1]), /not asking for this again.*two rounds|2 rounds/i);

  // a kept note that contains the item's words answers it and resets the count
  const u = new GapTracker();
  const item = 'Which published price lists exist for Zorblax licences?';
  u.update([item]);
  assert.deepEqual(u.recordRound([]), []);
  u.update([item]);
  assert.deepEqual(u.recordRound([{ title: 'Zorblax licences: published price lists', body: 'Zorblax lists its price per licence.' }]), []);
  u.update([item]);
  assert.deepEqual(u.recordRound([]), [], 'back to one strike');
  assert.equal(noteAnswers(item, { title: 'Unrelated', body: 'Nothing about it.' }), false);
  // an item the judge stops asking for is forgotten
  const v = new GapTracker();
  v.update([item]);
  v.recordRound([]);
  v.update([]);
  v.update([item]);
  assert.deepEqual(v.recordRound([]), []);
});

test('notFoundText lists the items the team gave up on', () => {
  const t = notFoundText([], [], [], ['Which price lists exist for Zorblax?']);
  assert.match(t, /searched for these in two rounds and found no usable source/);
  assert.match(t, /- Which price lists exist for Zorblax\?/);
  assert.match(notFoundText([], [], []), /no open gaps/);
});

test('metrics: lens coverage skips the lenses the requester kept brief, and says so', () => {
  const events = [{ seq: 1, ts: '', runId: 'r', type: 'round.started', data: { lenses: ['practice', 'economics', 'technology'] } }];
  const data = { events, run: { focus: { economics: 'less' } } } as unknown as RunData;
  assert.deepEqual(lensesAsked(data), ['practice', 'technology']);
  assert.deepEqual(lensesAsked({ events } as unknown as RunData), ['practice', 'technology', 'economics']);
  assert.deepEqual(lensesAsked({ events: [], run: { focus: { economics: 'less', risks: 'less' } } } as unknown as RunData), ['practice', 'research', 'technology', 'forecast']);
  assert.deepEqual(lensCoverage(['practice'], [], '', { economics: 'less' }).focus, { economics: 'less' });
  assert.equal(lensCoverage(['practice'], [], '').focus, null);
});

// ---------- one run against a fake model ----------

interface Msg { role: string; content: string | null }
let requests: { system: string; user: string }[] = [];
let judgeCalls = 0;
let rounds = 0;
const SUMMARY = 'The page names the vendor and the release date and reports that studios saved 18 minutes per brief in a trial. It does not state any licence conditions.';
const ZORB = 'Which published price lists exist for Zorblax licences?';
const ZORB2 = 'Which published price lists exist for Zorblax licences and vendors?';

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return send({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: Msg[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    requests.push({ system, user });
    const reply = (content: string) => send({ choices: [{ message: { role: 'assistant', content } }] });
    if (system.includes('Role: editor. Split')) {
      rounds = 1;
      return reply(JSON.stringify(LENS_IDS.map((l) => ({ lens: l, question: `Plain question about ${l}` }))));
    }
    if (system.includes('Role: editor. Next round')) {
      rounds++;
      return reply(JSON.stringify([
        { lens: 'economics', question: 'What do vendors charge?' },
        { lens: 'technology', question: 'Which tool launched lately?' },
        { lens: 'practice', question: 'Who does this already?' },
      ]));
    }
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      const n = /r(\d+)-(\d+)/.exec(url);
      return reply(JSON.stringify({ relevant: true, title: `Source ${n?.[1]}-${n?.[2]} ${['Acme', 'Initech', 'Globex', 'Hooli'][Number(n?.[2] ?? 0) % 4]} study: ${Number(n?.[1]) * 11 + Number(n?.[2])} percent change found`, summary: SUMMARY, lens: /Question this page was found for: \[(\w+)\]/.exec(user)?.[1] ?? 'practice', sourceType: 'primary', published: '2026-03' }));
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) return reply(JSON.stringify({ queries: ['alpha one', 'alpha two', 'alpha three'] }));
      if (user.includes('Candidate pages:')) return reply(JSON.stringify({ pick: [1] }));
      return reply('Found a few pages.');
    }
    if (system.includes('Role: skeptic')) {
      const ids = [...user.matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]);
      return reply(JSON.stringify(ids.map((id) => ({ id, onTopic: true, duplicateOf: null, hasCheckableClaim: true, reason: 'concrete' }))));
    }
    if (system.includes('Role: editor. Outline')) {
      const ids = [...user.matchAll(/^- (n\d{3}) \[/gm)].map((m) => m[1]);
      return reply(JSON.stringify({ title: 'Test report', sections: [{ heading: 'Findings', noteIds: ids }, { heading: 'What we could not find out', noteIds: [] }] }));
    }
    if (system.includes('Role: editor. Section')) {
      const ids = [...user.matchAll(/^\[(n\d{3})\]/gm)].map((m) => m[1]);
      return reply(`Claims supported by the notes: ${ids.map((i) => `[${i}]`).join(' ')}.`);
    }
    if (system.includes('Role: editor. Recommendation')) return reply(`1. Choose the plain option first [${/\[(n\d{3})\]/.exec(user)?.[1]}].`);
    if (system.includes('Role: judge. Score')) {
      const k = ++judgeCalls;
      return reply(JSON.stringify({ score: 3, missing: [k % 2 ? ZORB : ZORB2] }));
    }
    reply('?');
  });
});

let base = '';
let server: http.Server;
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  const tools = await import('../src/engine/tools.ts');
  let pages = 0;
  tools.setToolOverrides({
    fetchPage: async (url) => ({ url, title: 'T', text: 'Some page text. '.repeat(40) }),
    webSearch: async (query) => (/^alpha/.test(query) ? [{ title: 'R', url: `https://p${++pages}.example/r${rounds}-${pages}`, snippet: 's' }] : []),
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

const postRun = (body: unknown) => fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify(body) });

test('POST /api/runs validates focus: unknown lens or value is a 400, nothing is started', async () => {
  for (const focus of [{ legal: 'less' }, { economics: 'normal' }, [], 'less']) {
    const r = await postRun({ task: 'T', focus, mock: true });
    assert.equal(r.status, 400, JSON.stringify(focus));
    assert.match(((await r.json()) as { error: string }).error, /focus/);
  }
  const list = (await (await fetch(base + '/api/runs')).json()) as unknown[];
  assert.equal(list.length, 0);
});

test('a mock run with a focus: stored, shown by the API, the plan follows it, the engine never asks for a brief lens later', async () => {
  process.env.LRA_MOCK_SPEED = '0.01';
  const focus = { technology: 'more', economics: 'less', risks: 'less' };
  const created = (await (await postRun({ task: 'Compare local AI tools', mock: true, maxRounds: 2, focus })).json()) as { id: string; focus: unknown };
  assert.deepEqual(created.focus, focus);
  let run = created as Record<string, any>;
  for (let i = 0; i < 800 && run.status !== 'finished'; i++) {
    await new Promise((r) => setTimeout(r, 25));
    run = (await (await fetch(`${base}/api/runs/${created.id}`)).json()) as Record<string, any>;
  }
  assert.equal(run.status, 'finished');
  assert.deepEqual(run.focus, focus, 'GET /api/runs/:id shows the focus');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, created.id, 'run.json'), 'utf8')).focus, focus, 'stored in run.json');
  const events = (await (await fetch(`${base}/api/runs/${created.id}/events`)).json()) as { type: string; data: Record<string, any> }[];
  assert.deepEqual(events.find((e) => e.type === 'run.started')!.data.focus, focus);
  const rs = events.filter((e) => e.type === 'round.started');
  assert.equal(rs.length, 2);
  const count = (r: number, l: string) => rs[r].data.lenses.filter((x: string) => x === l).length;
  assert.ok(count(0, 'technology') >= 2);
  assert.ok(rs[0].data.questions.filter((_: string, i: number) => rs[0].data.lenses[i] === 'technology').some((q: string) => /last 12 months/.test(q)));
  assert.ok(count(0, 'economics') <= 1 && count(0, 'risks') <= 1);
  assert.ok(count(1, 'technology') >= 2);
  assert.equal(count(1, 'economics') + count(1, 'risks'), 0);
  for (const l of ['practice', 'research', 'forecast']) assert.ok(count(0, l) >= 1, l);
  // no focus on a run without one
  const plain = (await (await postRun({ task: 'Plain', mock: true, maxRounds: 1, intakeWaitSec: 0 })).json()) as { id: string; focus?: unknown };
  assert.equal(plain.focus, undefined);
  for (let i = 0; i < 800; i++) {
    const r = (await (await fetch(`${base}/api/runs/${plain.id}`)).json()) as { status: string };
    if (r.status === 'finished') break;
    await new Promise((x) => setTimeout(x, 25));
  }
});

test('a gap searched for in two rounds without a usable note is given up: editor line, not asked a third time, in "could not find out", judge told', async () => {
  requests = [];
  judgeCalls = 0;
  const focus = { economics: 'less' };
  const created = (await (await postRun({ task: 'Which AI tools should a small studio use?', maxRounds: 4, focus })).json()) as { id: string };
  let run: Record<string, any> = created;
  for (let i = 0; i < 1200 && run.status !== 'finished'; i++) {
    await new Promise((r) => setTimeout(r, 25));
    run = (await (await fetch(`${base}/api/runs/${created.id}`)).json()) as Record<string, any>;
  }
  assert.equal(run.status, 'finished');
  const events = (await (await fetch(`${base}/api/runs/${created.id}/events`)).json()) as { type: string; agent?: string; data: Record<string, any> }[];
  assert.equal(events.filter((e) => e.type === 'round.started').length, 4);

  // the editor says why it stops, once, in round 3 (the judge listed the item after round 1; rounds 2 and 3 searched for it)
  const said = events.filter((e) => e.type === 'agent.said' && e.agent === 'editor' && /not asking for this again/.test(String(e.data.text)));
  assert.equal(said.length, 1);
  assert.match(String(said[0].data.text), /Zorblax/);
  assert.match(String(said[0].data.text), /What we could not find out/);
  const roundOf = (seq: number) => events.filter((e) => e.type === 'round.started' && (e as any).seq < seq).length;
  assert.equal(roundOf((said[0] as any).seq), 3);

  // planning prompts: rounds 2 and 3 carried the item to the editor, round 4 did not
  const nexts = requests.filter((r) => r.system.includes('Role: editor. Next round')).map((r) => r.user);
  assert.equal(nexts.length, 3);
  assert.ok(nexts[0].includes('Zorblax') && nexts[1].includes('Zorblax'));
  assert.ok(!nexts[2].includes('Zorblax'), 'not asked a third time');
  // the focus reached the planning prompts in plain sentences; a brief lens is not listed as needing more
  assert.match(nexts[0], /kept brief: costs and prices/);
  assert.match(nexts[0], /economics: \d+ usable note\(s\)  \(requester wants this brief/);

  // "What we could not find out" in the round-3 and round-4 reports
  const report = await (await fetch(`${base}/api/runs/${created.id}/report`)).text();
  assert.match(report, /## What we could not find out[\s\S]*searched for these in two rounds[\s\S]*Zorblax/);

  // the judge of the last round is told, and is told the focus
  const judges = requests.filter((r) => r.system.includes('Role: judge. Score'));
  assert.equal(judges.length, 4);
  assert.ok(!/two rounds/.test(judges[0].user) && !/two rounds/.test(judges[1].user));
  assert.match(judges[2].user, /searched for in two rounds without a usable result[\s\S]*Zorblax/);
  assert.match(judges[3].system, /never lower the score for them/);
  assert.match(judges[0].system, /kept brief/);
  // the later judge lists are filtered: round 4's verdict no longer lists the given-up item
  const verdicts = events.filter((e) => e.type === 'judge.verdict');
  assert.ok(verdicts[1].data.missing.some((m: string) => /Zorblax/.test(m)));
  assert.ok(!verdicts[2].data.missing.some((m: string) => /Zorblax/.test(m)));
  // a lens kept brief is never a gate reason
  assert.ok(!verdicts.some((v) => v.data.missing.some((m: string) => /Lens not covered: economics/.test(m))));
  // after round 1 the economics lens has at most one question; later rounds none
  const rs = events.filter((e) => e.type === 'round.started');
  assert.ok(rs[0].data.lenses.filter((l: string) => l === 'economics').length <= 1);
  for (const r of rs.slice(1)) assert.equal(r.data.lenses.filter((l: string) => l === 'economics').length, 0);
});
