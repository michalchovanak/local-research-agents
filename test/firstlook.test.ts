// The first look (the task searched as written, before the plan), the lookup kind, and the rules for queries.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-firstlook-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG', 'LRA_FIRST_LOOK']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

const fl = await import('../src/engine/firstlook.ts');
const { queryPrompt } = await import('../src/engine/harvest.ts');
const { editorPlanSystem, judgeSystem } = await import('../src/engine/roles.ts');
const { applyAcceptanceGate, LENSES } = await import('../src/engine/lenses.ts');
const { startRun } = await import('../src/engine/run.ts');
const { readReport, readEvents } = await import('../src/engine/store.ts');

test('the task goes to the search engine as it was written', () => {
  assert.equal(fl.literalQuery('Kto je Jana Nováková?'), 'Kto je Jana Nováková');
  assert.equal(fl.subjectOf('Kto je Jana Nováková?'), 'Jana Nováková');
  assert.equal(fl.subjectOf('Who is Ada Lovelace'), 'Ada Lovelace');
  assert.equal(fl.subjectOf('What is the Model Context Protocol?'), 'Model Context Protocol');
  assert.equal(fl.subjectOf('Which backup service should our office choose?'), null);
  assert.deepEqual(fl.firstLookQueries('Kto je Jana Nováková?'), ['Jana Nováková', 'Kto je Jana Nováková']);
  assert.deepEqual(fl.firstLookQueries('Which backup service should our office choose?'), ['Which backup service should our office choose']);
  const long = 'How do companies make a brand AI-ready in 2026? ' + 'Cover the product side and the technical side in detail. '.repeat(8);
  assert.deepEqual(fl.firstLookQueries(long), ['How do companies make a brand AI-ready in 2026'], 'a long task: its first sentence');
  assert.deepEqual(fl.firstLookQueries('x '.repeat(200)), [], 'nothing short enough to search');
  assert.equal(fl.firstLookEnabled({ LRA_FIRST_LOOK: '0' }), false);
  assert.equal(fl.firstLookEnabled({}), true);
});

test('the first look reaches the planner as a block, also when it found nothing', () => {
  const look = fl.mergeFirstLook(['Jana Nováková'], [[
    { title: 'Jana Nováková, designer', url: 'https://studio.example/team', snippet: 'Works at Studio Example in Žilina.' },
    { title: 'Jana Nováková, designer', url: 'https://studio.example/team/', snippet: 'the same page' },
    { title: 'Jana Nováková - coach', url: 'https://club.example/coach', snippet: '' },
  ]]);
  assert.equal(look.results.length, 2, 'one entry per page');
  const block = fl.firstLookBlock(look);
  assert.match(block, /plain web search was run for "Jana Nováková"/);
  assert.match(block, /Jana Nováková, designer \(studio\.example\)/);
  assert.match(block, /Plan from what they show, not from memory/);
  assert.match(fl.firstLookBlock({ queries: ['Jana Nováková'], results: [] }), /returned NOTHING/);
  assert.equal(fl.firstLookBlock(null), '');
  assert.match(fl.firstLookSummary(look), /I searched "Jana Nováková" before planning/);
});

test('the kind of task: a long task is research whatever the editor says', () => {
  assert.equal(fl.settleKind('lookup', 'Who is Ada Lovelace?'), 'lookup');
  assert.equal(fl.settleKind('research', 'Who is Ada Lovelace?'), 'research');
  assert.equal(fl.settleKind(undefined, 'Who is Ada Lovelace?'), 'research');
  assert.equal(fl.settleKind('lookup', 'x'.repeat(301)), 'research');
  assert.match(editorPlanSystem(), /"lookup": the task asks who or what ONE named/);
  assert.match(editorPlanSystem(), /Never write a question about how one researches such subjects/);
  assert.doesNotMatch(judgeSystem(new Date(), false, { lookup: true }), /Also score breadth/);
  assert.match(judgeSystem(), /Also score breadth/);
});

test('queries: plain first, one quoted phrase, no operators, and no decoration for a lookup', () => {
  assert.equal(fl.tidyQuery('"Jana Nováková" "Studio Example" site:linkedin.com -jobs'), '"Jana Nováková" Studio Example');
  assert.equal(fl.dropYearsNotInTask('Jana Nováková rozhovor 2025', 'Kto je Jana Nováková?'), 'Jana Nováková rozhovor');
  assert.equal(fl.dropYearsNotInTask('budget 2026 plan', 'What changed in the 2026 budget?'), 'budget 2026 plan');
  assert.deepEqual(fl.shapeQueries(['Jana Nováková', '"Jana Nováková" 2025', 'jana nováková'], { task: 'Kto je Jana Nováková?', kind: 'lookup', max: 3 }), ['Jana Nováková', '"Jana Nováková"']);
  assert.deepEqual(fl.shapeQueries(['release notes 2026'], { task: 'x', kind: 'research', max: 3 }), ['release notes 2026'], 'research keeps a year the model chose');
  const q = { text: 'Who is Jana Nováková?', lens: 'practice' };
  const lookup = queryPrompt({ task: 'Kto je Jana Nováková?', question: q, n: 3, kind: 'lookup', requester: 'What the requester told us: [c001] works at Studio Example\n\n' });
  assert.match(lookup, /Query 1 is the PLAIN one/);
  assert.match(lookup, /name plus ONE detail/);
  assert.match(lookup, /identifies the SUBJECT of the task/);
  assert.doesNotMatch(lookup, /Angle guidance/);
  const research = queryPrompt({ task: 'Compare tools', question: q, n: 3 });
  assert.match(research, /Query 1 is the PLAIN one/);
  assert.match(research, /Angle guidance for the "practice" lens/);
  assert.doesNotMatch(LENSES[0].queryAngle, /Prefer queries that contain/);
});

test('a search that found nothing is asked again in simpler words', () => {
  const task = 'Kto je Jana Nováková?';
  assert.deepEqual(fl.relaxQuery('"Jana Nováková" rozhovor interview 2025', task), ['Jana Nováková rozhovor interview', 'Jana Nováková']);
  assert.deepEqual(fl.relaxQuery('"Jana Nováková" Studio Example register', task, ['Žilina, works at Studio Example']), ['Jana Nováková Studio Example register', 'Jana Nováková Studio Example', 'Jana Nováková']);
  assert.deepEqual(fl.relaxQuery('Jana Nováková', task), [], 'nothing simpler than the subject itself');
});

test('the acceptance gate: a lookup needs neither a second round nor six lenses', () => {
  const note = { noteId: 'n001', verdict: 'keep', lens: 'practice' } as never;
  const base = { score: 9, missing: [], round: 1, notes: [note], report: 'She is a designer [n001].', lensesCovered: ['practice'] };
  assert.equal(applyAcceptanceGate({ ...base, lookup: true }).done, true);
  assert.equal(applyAcceptanceGate(base).done, false, 'research still needs breadth');
  assert.equal(applyAcceptanceGate({ ...base, report: 'She is a designer.', lookup: true }).done, false, 'a note exists but the report cites none');
});

test('a mock run of "Who is ...": first look before the questions, a short plan, no extra sources, and a report', async () => {
  const h = startRun({ task: 'Who is Jana Example?', maxRounds: 2, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  for (let i = 0; i < 600 && !readEvents(h.run.id).some((e) => e.type === 'run.finished'); i++) await new Promise((r) => setTimeout(r, 20));
  const ev = readEvents(h.run.id);
  const said = ev.filter((e) => e.type === 'agent.said').map((e) => String(e.data.text));
  const look = said.findIndex((t) => t.startsWith('First look: I searched "Jana Example"'));
  assert.ok(look >= 0, 'the feed says what the first look found');
  assert.ok(said.some((t) => t.startsWith('This is a lookup of one subject')));
  const started = ev.find((e) => e.type === 'round.started');
  assert.equal(started?.data.questions.length, 2, 'two questions about the subject, not one per lens');
  assert.ok(ev.findIndex((e) => e.type === 'agent.said' && String(e.data.text).startsWith('First look')) < ev.indexOf(started!), 'before the plan');
  assert.equal(h.run.kind, 'lookup');
  assert.ok((readReport(h.run.id) ?? '').length > 100);
});
