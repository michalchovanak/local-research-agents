// End-to-end steering behaviour with a fake OpenAI-compatible server and fake network tools:
// lens coverage, note metadata, generic/duplicate titles, later-round questions, breadth cap, date in prompts.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LENSES, LENS_IDS } from '../src/engine/lenses.ts';
import { todayInfo } from '../src/engine/roles.ts';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-steer-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_FIRST_LOOK = '0'; // these tests count searches and model calls of the rounds themselves; test/firstlook.test.ts covers the first look
process.env.LRA_PARALLEL = '1'; // these tests script one scout after the other; test/parallel.test.ts covers the concurrent lanes
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_MODEL = 'fake-model';
process.env.LRA_EXTRA_SOURCES = 'none'; // the extra sources are tested in harvest.test.ts

interface Msg { role: string; content: string | null }
interface Script {
  mode: 'special' | 'plain';
  plan: unknown;
  next: unknown;
  /** how many of the section's note ids the section writer cites (default: all) */
  cite?: number;
  /** replies for the editor's outline, section and recommendation calls (defaults: one "Findings" section with every note) */
  outline?: unknown;
  section?: (ids: string[]) => string;
  /** page reader: leads are named "Jane Doe <question number>" so that every scout has leads to follow */
  followUp?: boolean;
  judge: (round: number) => unknown;
  /** lens the page reader gives a note (default: the lens of the question the page was found for) */
  lensFor?: (q: number, i: number, questionLens: string) => string;
  /** search results (pages) per question in 'plain' mode (default 4); the scout reads all of them */
  pages?: number;
  /** pages per question as a function of the question number (overrides `pages`) */
  pagesFor?: (q: number) => number;
  /** only the first N rounds find anything (later searches return nothing); default: all */
  searchRounds?: number;
  /** raw replies of the reader and of the editor's revision pass (default: unusable) */
  reader?: string;
  revised?: string;
  /** the skeptic rejects every note of this lens */
  rejectLens?: string;
}
let script: Script;
let requests: { system: string; msgs: Msg[] }[] = [];
let questionNo = 0;
let roundNo = 0;
let pageCounter = 0;
let judgeCalls = 0;
let followStarts = 0;

/** distinct titles (so that no two notes are "nearly identical") that name a source and a claim */
const ORGS = ['Acme', 'Initech', 'Globex', 'Hooli', 'Umbrella', 'Stark', 'Wayne', 'Wonka', 'Cyberdyne', 'Soylent', 'Tyrell', 'Vandelay', 'Piper', 'Gringotts', 'Oscorp', 'Aperture', 'Massive', 'Dunder', 'Prestige', 'Nakatomi', 'Sterling', 'Monarch', 'Pawnee', 'Bluth'];
const KINDS = ['pricing page', 'case study', 'survey', 'quarterly report', 'release notes', 'audit', 'analyst forecast', 'interview', 'whitepaper', 'lawsuit summary'];
const title = (n: number, k: number) => `${ORGS[(n * 4 + k) % ORGS.length]}${n} ${KINDS[(n + k * 3) % KINDS.length]}: ${n * 7 + k} percent change in ${['margin', 'hours', 'cost', 'churn'][k % 4]} found`;
const SUMMARY = 'The page states a concrete price of 12 EUR per seat and reports that studios saved 18 minutes per brief in a trial. It names the vendor, the version and the date of the release. It does not state next year pricing and says "all figures are measured".';

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const send = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return send({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: Msg[]; tools?: unknown[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    requests.push({ system, msgs: j.messages });
    const reply = (content: string | null, tool_calls?: unknown[]) => send({ choices: [{ message: { role: 'assistant', content, tool_calls } }] });
    const call = (id: string, name: string, args: unknown) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
    if (system.includes('Role: editor. Split')) {
      roundNo = 1;
      return reply(JSON.stringify(script.plan));
    }
    if (system.includes('Role: editor. Next round')) {
      roundNo++;
      return reply(JSON.stringify(script.next));
    }
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      const host = /https:\/\/([^/]+)\//.exec(url)?.[1] ?? '';
      const qlens = /Question this page was found for: \[(\w+)\]/.exec(user)?.[1] ?? 'practice';
      const q = Number(/^[ps]?(\d+)-/.exec(host)?.[1] ?? /^lead(\d+)\./.exec(host)?.[1] ?? 1);
      const retry = j.messages.some((m) => m.role === 'user' && /^Problem:/.test(String(m.content)));
      const note = (o: Record<string, unknown>) => reply(JSON.stringify({ relevant: true, summary: SUMMARY, ...o }));
      if (script.mode === 'plain') {
        const i = Number(/-(\d+)\./.exec(host)?.[1] ?? 0);
        return note({ title: title(q, i), lens: script.lensFor ? script.lensFor(q, i, qlens) : qlens, sourceType: 'publication', published: '2026-02' });
      }
      if (url.endsWith('/lead')) return note({ title: `Essay by Jane Doe on ${title(q, 2)}`, lens: 'economics', sourceType: 'primary', published: '2026-04', leads: [{ name: 'Second Hop', why: 'must not be followed' }] });
      if (url.endsWith('/a')) return note({ title: title(q, 0), lens: 'practice', sourceType: 'primary', published: '2026-03-14', leads: [{ name: script.followUp ? `Jane Doe ${q}` : 'Jane Doe', why: 'wrote the essay' }] });
      if (url.endsWith('/b')) return note({ title: retry ? title(q, 1) : 'AI Tool Pricing and Features', lens: 'economics', sourceType: 'aggregator', published: null });
      if (url.endsWith('/c')) return note({ title: title(q, 0), lens: 'practice', sourceType: 'publication', published: '2026-01' }); // same title as /a
      if (url.endsWith('/d')) return note({ title: title(q, 3), lens: 'bogus', sourceType: 'weird', published: 'last week' });
      return reply('{"relevant": false, "title": "", "summary": ""}');
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) {
        const n = ++questionNo;
        return reply(JSON.stringify({ queries: [`Q${n} alpha 2024`, `Q${n} beta 2026`, `Q${n} gamma`] }));
      }
      if (user.includes('Candidate pages:')) {
        const count = [...user.matchAll(/^\d+\. /gm)].length;
        return reply(JSON.stringify({ pick: Array.from({ length: count }, (_, i) => i + 1) }));
      }
      return reply('Found prices and case studies; next year pricing is not known.');
    }
    if (system.includes('Role: skeptic')) {
      const ids = [...user.matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]);
      const bad = new Set<string>();
      if (script.rejectLens) {
        const runs = (await (await fetch(`${base}/api/runs`)).json()) as { id: string }[];
        const ns = (await (await fetch(`${base}/api/runs/${runs[0].id}/notes`)).json()) as { noteId: string; lens: string }[];
        for (const n of ns) if (n.lens === script.rejectLens) bad.add(n.noteId);
      }
      return reply(JSON.stringify(ids.map((id) => ({ id, onTopic: !bad.has(id), duplicateOf: null, hasCheckableClaim: true, reason: 'concrete' }))));
    }
    if (system.includes('Role: editor. Outline')) {
      const ids = [...user.matchAll(/^- (n\d{3}) \[/gm)].map((m) => m[1]);
      return reply(JSON.stringify(script.outline ?? { title: 'Test report', sections: [{ heading: 'Findings', noteIds: ids }, { heading: 'What we could not find out', noteIds: [] }] }));
    }
    if (system.includes('Role: editor. Section')) {
      const ids = [...user.matchAll(/^\[(n\d{3})\]/gm)].map((m) => m[1]);
      return reply(script.section ? script.section(ids) : `Claims supported by the notes: ${ids.slice(0, script.cite ?? ids.length).map((i) => `[${i}]`).join(' ')}.`);
    }
    if (system.includes('Role: editor. Recommendation')) return reply(`1. Start with the plain option first [${/\[(n\d{3})\]/.exec(user)?.[1]}].`);
    if (system.includes('Role: plain-language reader')) return reply(script.reader ?? '?');
    if (system.includes('Role: editor revising section')) return reply(script.revised ?? '?');
    if (system.includes('Role: judge')) return reply(JSON.stringify(script.judge(++judgeCalls)));
    reply('?');
  });
});

let base = '';
let server: http.Server;
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  const tools = await import('../src/engine/tools.ts');
  tools.setToolOverrides({
    fetchPage: async (url) => ({ url, title: 'T', text: 'Some page text. '.repeat(40), ...(url.endsWith('/b') ? { dateHint: '2026-05-02' } : {}) }),
    webSearch: async (query) => {
      const lead = /^Jane Doe (\d+)/.exec(query);
      if (lead) return [{ title: 'Jane Doe essay', url: `https://lead${lead[1]}.example/lead`, snippet: 's' }];
      const m = /^Q(\d+) (\w+)/.exec(query);
      if (!m || m[2] !== 'alpha' || (script.searchRounds && roundNo > script.searchRounds)) return [];
      const n = Number(m[1]);
      if (script.mode === 'special') return ['a', 'b', 'c', 'd'].map((p) => ({ title: `Result ${p}`, url: `https://s${n}-${p}.example/${p}`, snippet: 's' }));
      const count = script.pagesFor ? script.pagesFor(n) : script.pages ?? 4;
      return Array.from({ length: count }, (_, i) => ({ title: `Result ${i}`, url: `https://p${n}-${i}.example/page`, snippet: 's' }));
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

interface Ev { type: string; agent?: string; data: Record<string, any> }
async function runIt(task: string, maxRounds: number, s: Script) {
  script = s;
  requests = [];
  questionNo = 0;
  roundNo = 0;
  pageCounter = 0;
  judgeCalls = 0;
  followStarts = 0;
  const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task, maxRounds }) })).json();
  let run = created;
  for (let i = 0; i < 600 && run.status !== 'finished'; i++) {
    await new Promise((r) => setTimeout(r, 25));
    run = await (await fetch(`${base}/api/runs/${created.id}`)).json();
  }
  assert.equal(run.status, 'finished');
  const events = (await (await fetch(`${base}/api/runs/${created.id}/events`)).json()) as Ev[];
  const notes = (await (await fetch(`${base}/api/runs/${created.id}/notes`)).json()) as { noteId: string; title: string; url: string; by: string; lens: string; sourceType: string; published: string | null; verdict: string }[];
  const report = await (await fetch(`${base}/api/runs/${created.id}/report`)).text();
  return { run, events, notes, id: created.id as string, report, requests };
}

const planned = [
  { lens: 'practice', question: 'Which named agencies publish case studies of AI in client work?' },
  { lens: 'practice', question: 'What do named practitioners say in talks or interviews?' },
  { lens: 'research', question: 'Which surveys with numbers exist?' },
  { lens: 'technology', question: 'Which tools were released this year?' },
  { lens: 'forecast', question: 'What do named analysts predict for the next three years?' },
  { lens: 'nonsense', question: 'An untagged-in-effect question' },
];
const futureYear = new Date().getFullYear() + 1;

test('round 1: lens coverage enforced, notes carry lens/sourceType/published, scouts get mixed lenses, titles fixed, dates in prompts', async () => {
  const { events, notes, id } = await runIt('How are small studios using AI?', 2, {
    mode: 'special',
    plan: planned,
    next: [
      { lens: 'economics', question: `What will be the confirmed pricing for these AI tools in ${futureYear}?` }, // unanswerable
      { lens: 'practice', question: 'Which named agencies publish AI case studies in 2026?' },
    ],
    cite: 2,
    searchRounds: 1,
    judge: (round) => (round === 1 ? { score: 9, missing: [`What will be the confirmed pricing for these AI tools in ${futureYear}?`, 'Which named agencies publish AI case studies?'] } : { score: 5, missing: [] }),
  });

  // -- round 1 questions: parallel lenses, every lens present, 6-8 questions, gap filled with a template
  const rounds = events.filter((e) => e.type === 'round.started');
  const r1 = rounds[0].data;
  assert.equal(r1.questions.length, r1.lenses.length);
  assert.ok(r1.questions.length >= 6 && r1.questions.length <= 8);
  for (const l of LENS_IDS) assert.ok(r1.lenses.includes(l), `lens ${l} present`);
  const riskIdx = r1.lenses.indexOf('risks');
  assert.ok(r1.questions[riskIdx].startsWith(LENSES.find((l) => l.id === 'risks')!.template.split('{topic}')[0]), 'risks filled from the template');
  assert.equal(r1.questions[r1.lenses.indexOf('economics')], 'An untagged-in-effect question', 'an invalid lens is replaced by an uncovered one');
  assert.ok(r1.questions.includes('Which named agencies publish case studies of AI in client work?'), 'editor questions are kept');

  // -- scouts: each got a mix (the alternating split of the lens-ordered list)
  const assigned: Record<string, string[]> = { 'scout-a': [], 'scout-b': [] };
  r1.lenses.forEach((l: string, i: number) => assigned[i % 2 === 0 ? 'scout-a' : 'scout-b'].push(l));
  for (const a of Object.keys(assigned)) assert.ok(new Set(assigned[a]).size >= 3, `${a} has a mix`);

  // -- notes: metadata, titles. 7 questions (the 6 planned ones; the untagged one becomes economics and the engine adds a risks question) x pages a, b (title redone), d; the duplicate-title page /c is skipped every time
  assert.equal(notes.filter((n) => /^https:\/\/s[1-7]-/.test(n.url)).length, 21, 'a, b (redone) and d for each of the 7 questions of round 1');
  assert.ok(!notes.some((n) => n.url.endsWith('/c')));
  assert.ok(!notes.some((n) => /^AI Tool Pricing and Features$/.test(n.title)), 'generic title was redone');
  const qlens = (url: string) => { // lens of the question a note's page was found for (question numbers follow the scouts' order: scout-a 1-4, scout-b 5-7)
    const k = Number(/\/\/s(\d+)-/.exec(url)![1]);
    return r1.lenses[k <= 4 ? (k - 1) * 2 : (k - 5) * 2 + 1] as string;
  };
  const a1 = notes.find((n) => n.url === 'https://s1-a.example/a')!;
  assert.equal(a1.by, 'scout-a');
  assert.equal(a1.lens, 'practice');
  assert.equal(a1.sourceType, 'primary');
  assert.equal(a1.published, '2026-03-14');
  const b1 = notes.find((n) => n.url === 'https://s1-b.example/b')!;
  assert.equal(b1.sourceType, 'aggregator');
  assert.equal(b1.published, '2026-05-02', 'falls back to the date hint from the page metadata');
  const d1 = notes.find((n) => n.url === 'https://s1-d.example/d')!;
  assert.equal(d1.sourceType, 'other'); // "weird" is not a source type
  assert.equal(d1.published, null); // "last week" is not a date
  assert.equal(d1.lens, qlens(d1.url), 'an invalid lens from the reader falls back to the lens of the question');
  // the reader chooses the lens that fits the note, not the question's: the economics page was found for a question of another lens
  const econ = notes.filter((n) => n.lens === 'economics' && /\/b$/.test(n.url));
  assert.equal(econ.length, 7);
  assert.ok(econ.some((n) => qlens(n.url) !== 'economics'));
  const saved = events.filter((e) => e.type === 'note.saved');
  assert.ok(saved.every((e) => 'lens' in e.data && 'sourceType' in e.data && 'published' in e.data));
  assert.deepEqual(saved.map((e) => e.data.lens), notes.map((n) => n.lens));
  const header = readFileSync(join(dir, id, 'drawer', 'n001.md'), 'utf8');
  assert.match(header, /^- lens: practice$/m);
  assert.match(header, /^- sourceType: primary$/m);
  assert.match(header, /^- published: 2026-03-14$/m);

  // -- the generic title triggered exactly one redo per scout
  const redo = requests.filter((r) => r.system.includes('Role: page reader') && r.msgs.some((m) => /^Problem:/.test(String(m.content))));
  const problems = redo.map((r) => String(r.msgs.at(-1)!.content));
  assert.equal(problems.filter((p) => /generic topic label/.test(p)).length, 7);
  assert.equal(problems.filter((p) => /nearly identical to the title of/.test(p)).length, 7); // the /c pages: redone once, then skipped
  // the duplicate title is shown in the feed as a visible "no note" reason
  assert.equal(events.filter((e) => e.type === 'tool.result' && /^no note: it repeats an existing note/.test(e.data.summary)).length, 7);

  // -- stale years: the 2024 search was refused once, the 2026 search ran
  const searches = events.filter((e) => e.type === 'tool.called' && e.data.tool === 'web_search').map((e) => e.data.summary);
  assert.ok(searches.length >= 2 && searches.every((q: string) => !q.includes('2024')) && searches.some((q: string) => q.includes('2026')));

  // -- every prompt carries today's date; the scout is told to search the current and the previous year
  const t = todayInfo();
  assert.ok(requests.length > 10);
  for (const r of requests) {
    assert.ok(r.system.includes(`Today's date is ${t.iso}; the current year is ${t.year}.`), r.system.slice(0, 80));
  }
  const scoutReq = requests.find((r) => r.system.includes('Role: scout'))!;
  assert.ok(scoutReq.system.includes(`${t.year - 1} and ${t.year}`));
  // the page reader got the metadata date hint
  assert.ok(requests.some((r) => r.system.includes('Role: page reader') && String(r.msgs[1].content).includes('Date hint from the page metadata: 2026-05-02')));
  // the skeptic saw source type and date
  const sk = requests.find((r) => r.system.includes('Role: skeptic'))!;
  assert.match(String(sk.msgs[1].content), /source type: primary \| published: 2026-03-14/);

  // -- judge: breadth cap (cites 2 notes, so fewer than 4 lenses) lowers the 9 to 7 and adds answerable questions
  const [v1, v2] = events.filter((e) => e.type === 'judge.verdict');
  assert.equal(v1.data.score, 7);
  assert.equal(v1.data.done, false);
  assert.ok(Array.isArray(v1.data.lensesCovered) && v1.data.lensesCovered.length < 4);
  assert.ok(v1.data.missing.some((m: string) => /distinct notes|Topic:/.test(m)));
  assert.ok(v2.data.lensesCovered !== undefined);

  // -- round 2: written by the editor from missing + coverage + leads
  const r2 = rounds[1].data;
  assert.equal(r2.questions.length, r2.lenses.length);
  assert.ok(!r2.questions.some((q: string) => /confirmed pricing/.test(q)), 'unanswerable judge item dropped');
  assert.ok(r2.questions.includes('Which named agencies publish AI case studies in 2026?'));
  const kept: Record<string, number> = Object.fromEntries(LENS_IDS.map((l) => [l, 0]));
  for (const n of notes) if ((n.verdict === 'keep' || n.verdict === 'weak') && n.by) kept[n.lens]++; // coverage counts usable notes
  const needy = LENS_IDS.filter((l) => kept[l] < 2);
  assert.ok(needy.length >= 4, `most lenses are thin after round 1 (${JSON.stringify(kept)})`);
  for (const l of needy) assert.ok(r2.lenses.includes(l), `under-covered lens ${l} has a question in round 2`);
  const nextReq = requests.find((r) => r.system.includes('Role: editor. Next round'))!;
  const nextUser = String(nextReq.msgs[1].content);
  assert.match(nextUser, /needs more/); // coverage table
  assert.match(nextUser, /Jane Doe \(wrote the essay\)/); // leads
  assert.match(nextUser, /confirmed pricing/); // the judge's list reached the editor
  const scoutR2 = requests.filter((r) => r.system.includes('Role: scout') && String(r.msgs[1].content).includes('web search queries')).at(-1)!;
  assert.match(String(scoutR2.msgs[1].content), /Jane Doe/); // leads are handed to the scouts too
});

test('judge breadth cap: a report that uses fewer than 4 lenses cannot score 8, even with 4+ citations', async () => {
  const { events } = await runIt('Narrow report task', 1, {
    mode: 'plain',
    plan: planned,
    next: [],
    cite: 4,
    pages: 1,
    judge: () => ({ score: 9, missing: [] }),
    lensFor: () => 'practice', // the reader files every note under one lens
  });
  const v = events.find((e) => e.type === 'judge.verdict')!;
  assert.deepEqual(v.data.lensesCovered, ['practice']);
  assert.equal(v.data.score, 7);
  assert.equal(v.data.done, false);
  for (const l of LENS_IDS.filter((x) => x !== 'practice')) {
    const prefix = LENSES.find((d) => d.id === l)!.template.split('{topic}')[0];
    assert.ok(v.data.missing.some((m: string) => m.startsWith(prefix)), `missing item for ${l}`);
  }
});

test('acceptance gate: a 9/10 with only 8 kept notes is capped at 7 and never ends the run', async () => {
  const { events, run } = await runIt('Broad report task', 3, {
    mode: 'plain',
    plan: planned,
    next: [],
    cite: 8,
    pagesFor: (q) => (q <= 1 ? 2 : 1), // 2 + 6 x 1 = 8 notes in round 1 (7 questions)
    searchRounds: 1,
    judge: () => ({ score: 9, missing: [] }),
  });
  const vs = events.filter((e) => e.type === 'judge.verdict');
  assert.equal(vs.length, 3);
  for (const v of vs) {
    assert.equal(v.data.score, 7);
    assert.equal(v.data.done, false);
    assert.ok(v.data.missing.some((m: string) => /Only 8 usable notes \(keep or weak\); need 10/.test(m)), JSON.stringify(v.data.missing));
  }
  assert.ok(vs[0].data.missing.some((m: string) => /Round 1/.test(m)));
  assert.equal(run.reason, 'max_rounds');
});

test('acceptance gate: round 1 is never final; round 2 with 10 usable notes in 6 lenses is accepted', async () => {
  const { events, run } = await runIt('Broad report task', 3, {
    mode: 'plain',
    plan: planned,
    next: [],
    pages: 2, // 12 notes in round 1, two per lens (each question's notes carry its lens)
    searchRounds: 1,
    judge: () => ({ score: 9, missing: [] }),
  });
  const vs = events.filter((e) => e.type === 'judge.verdict');
  assert.equal(vs.length, 2);
  assert.equal(vs[0].data.score, 7);
  assert.equal(vs[0].data.done, false);
  assert.ok(vs[0].data.missing.some((m: string) => /Round 1/.test(m)));
  assert.equal(vs[1].data.score, 9);
  assert.equal(vs[1].data.done, true);
  assert.equal(run.reason, 'done');
  assert.equal(run.round, 2);
});

test('acceptance gate: a lens without a kept note blocks acceptance and gets a differently phrased question next round', async () => {
  // the skeptic rejects every forecast note, so forecast has no kept note in any round
  const { events, run, requests: reqs } = await runIt('Broad report task', 3, {
    mode: 'plain',
    plan: planned,
    next: [],
    pages: 2,
    searchRounds: 1,
    judge: () => ({ score: 9, missing: [] }),
    rejectLens: 'forecast',
  });
  const vs = events.filter((e) => e.type === 'judge.verdict');
  assert.ok(vs.every((v) => v.data.done === false && v.data.score === 7), JSON.stringify(vs.map((v) => v.data)));
  assert.ok(vs[1].data.missing.includes('Lens not covered: forecast'), JSON.stringify(vs[1].data.missing));
  assert.equal(run.reason, 'max_rounds');
  const rounds = events.filter((e) => e.type === 'round.started');
  const ask = (r: { data: Record<string, any> }) => r.data.questions[r.data.lenses.indexOf('forecast')];
  assert.ok(ask(rounds[1]), 'forecast gets a question in round 2');
  assert.notEqual(ask(rounds[1]), ask(rounds[0]));
  assert.notEqual(ask(rounds[2]), ask(rounds[1]));
  // the editor was shown the earlier question and told to try another angle
  const nextUser = String(reqs.find((r) => r.system.includes('Role: editor. Next round'))!.msgs[1].content);
  assert.match(nextUser, /no kept note at all/);
  assert.match(nextUser, /earlier question: /);
});

test('reader: terms and unclear passages are reported, only the section with an unclear passage is revised, the engine appends the glossary last', async () => {
  const reader = JSON.stringify({
    terms: [
      { term: 'Zeta tool', explanation: 'A made-up tool used in the test.' },
      { term: 'alpha', explanation: 'First thing.' },
      { term: 'Alpha', explanation: 'duplicate' },
      { term: 'Beta', explanation: 'Second thing [n001].' },
    ],
    unclear: ['"Beta claims are plainly stated"', 'a passage that is nowhere in the report'],
  });
  const outline = { title: 'Reader report', sections: [{ heading: 'First part', noteIds: ['n001', 'n002'] }, { heading: 'Second part', noteIds: ['n003', 'n004'] }, { heading: 'What we could not find out', noteIds: [] }] };
  const section = (ids: string[]) => (ids[0] === 'n001' ? `Alpha claims are stated [n001] [n002].` : `Beta claims are plainly stated [n003] [n004].`);
  const revised = 'Beta claims are now simple to read [n003] [n004].\n\n## Terms explained\n\n**stale** — model-written copy that must be dropped\n';
  const { events, report, requests: reqs } = await runIt('Reader task', 1, {
    mode: 'plain', plan: planned, next: [], pages: 1, outline, section, judge: () => ({ score: 5, missing: [] }),
    reader, revised,
  });
  const rv = events.find((e) => e.type === 'report.reviewed')!;
  assert.equal(rv.agent, 'reader');
  assert.equal(rv.data.round, 1);
  assert.deepEqual(rv.data.terms.map((t: { term: string }) => t.term), ['alpha', 'Beta', 'Zeta tool']);
  assert.equal(rv.data.unclear.length, 2);
  const order = events.filter((e) => ['report.updated', 'report.reviewed', 'judge.verdict'].includes(e.type)).map((e) => e.type);
  assert.deepEqual(order, ['report.updated', 'report.reviewed', 'report.updated', 'judge.verdict']);
  assert.ok(events.some((e) => e.agent === 'reader' && e.type === 'agent.moved' && e.data.to === 'desk:editor'));
  // exactly one section was revised, the one that contains the quoted passage; the other keeps its text
  assert.equal(reqs.filter((r) => r.system.includes('Role: editor revising section')).length, 1);
  assert.match(report, /Alpha claims are stated \[n001\] \[n002\]\./);
  assert.match(report, /Beta claims are now simple to read/);
  assert.ok(!/plainly stated/.test(report));
  assert.equal(report.match(/## Terms explained/g)?.length, 1);
  assert.ok(!/stale/.test(report), 'the model-written glossary copy was dropped');
  const tail = report.slice(report.indexOf('## Terms explained'));
  assert.match(tail, /Explanations are the model's own and are not sourced\./);
  assert.ok(tail.indexOf('**alpha**') < tail.indexOf('**Beta**') && tail.indexOf('**Beta**') < tail.indexOf('**Zeta tool**'));
  assert.match(tail, /\*\*Beta\*\* — Second thing\.$/m, 'citations are stripped from glossary lines');
  assert.match(report, /^## Recommendation$/m);
  // the section events: one per section, in order, Recommendation included
  const secs = events.filter((e) => e.type === 'report.section');
  assert.deepEqual(secs.map((e) => e.data.heading), ['First part', 'Second part', 'What we could not find out', 'Recommendation']);
  assert.ok(secs.every((e) => e.agent === 'editor' && e.data.round === 1 && e.data.cached === false && Array.isArray(e.data.noteIds)));
});

test('reader failure: bad JSON is logged, no report.reviewed, the judge gets the unrevised report and the run does not fail', async () => {
  const { events, run, report } = await runIt('Reader fails', 1, {
    mode: 'plain', plan: planned, next: [], pages: 1, judge: () => ({ score: 5, missing: [] }),
    reader: 'this is not json at all',
  });
  assert.ok(!events.some((e) => e.type === 'report.reviewed'));
  assert.ok(events.some((e) => e.agent === 'reader' && e.type === 'agent.said' && /could not review/i.test(e.data.text)));
  assert.ok(events.some((e) => e.type === 'judge.verdict'));
  assert.equal(run.reason, 'max_rounds');
  assert.ok(!/Terms explained/.test(report));
  assert.equal(events.filter((e) => e.type === 'report.updated').length, 1);
});

test('lead follow-up: two leads per scout, each 1 search + up to 2 pages, only one hop, the note keeps the lens of the note that produced the lead', async () => {
  const { events, notes } = await runIt('Follow the leads', 1, {
    mode: 'special', plan: planned, next: [], followUp: true, judge: () => ({ score: 5, missing: [] }),
  });
  // leads are named "Jane Doe <question>": scout-a owns questions 1-4 and follows leads 1 and 2, scout-b owns 5-7 and follows 5 and 6
  for (const [agent, ns] of [['scout-a', [1, 2]], ['scout-b', [5, 6]]] as const) {
    const mine = events.filter((e) => e.agent === agent && e.type === 'tool.called');
    const searches = mine.filter((e) => e.data.tool === 'web_search' && /^Jane Doe \d/.test(e.data.summary));
    assert.deepEqual(searches.map((e) => e.data.summary.slice(0, 10)), ns.map((n) => `Jane Doe ${n}`), `${agent}: LEAD_FOLLOWUPS = 2 searches, its own leads first`);
    assert.equal(mine.filter((e) => e.data.tool === 'fetch_page' && /lead\d\.example/.test(e.data.summary)).length, 2, `${agent}: one page per lead search (the search returned one)`);
    assert.ok(!mine.some((e) => /Second Hop/.test(e.data.summary)), 'one hop: the lead found on a follow-up page is never searched');
    const said = events.filter((e) => e.agent === agent && e.type === 'agent.said').map((e) => e.data.text).join('\n');
    assert.match(said, new RegExp(`Lead "Jane Doe ${ns[0]}": saved n\\d+`));
  }
  const leadNotes = notes.filter((n) => /\/lead$/.test(n.url));
  assert.equal(leadNotes.length, 4);
  // the page reader said "economics"; the lens of the note that held the lead ("practice") wins
  assert.deepEqual(leadNotes.map((n) => n.lens), ['practice', 'practice', 'practice', 'practice']);
});
