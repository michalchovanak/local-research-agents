import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { initialState, applyEvent } from '../web/state.js';
import { describe, phaseStates, fmtDur, relTime, plainSkip, plainFetchFailure, verdictOutcome, isExpandable } from '../web/feed.js';

let seq = 0;
const T0 = Date.parse('2026-01-01T10:00:00Z');
const ev = (type: string, data: Record<string, unknown>, agent?: string, at = seq * 1000) => ({ seq: ++seq, ts: new Date(T0 + at).toISOString(), runId: 'r', type, agent, data });
const name = (id: string) => id;
const plain = (t: string) => t.replace(/\u00a0/g, ' ');

function play(events: ReturnType<typeof ev>[]) {
  let s = initialState();
  for (const e of events) s = applyEvent(s, e);
  return s;
}

function round1() {
  seq = 0;
  return [
    ev('run.started', { task: 't', maxRounds: 2, maxMinutes: 10, mock: false, model: 'm' }),
    ev('agent.status', { text: 'Splitting the task into questions' }, 'editor'),
    ev('round.started', { round: 1, questions: ['Q one?', 'Q two?'], lenses: ['practice', 'risks'] }),
    ev('agent.status', { text: 'Researching 1 question(s)' }, 'scout-a'),
    ev('agent.status', { text: 'Planning searches for a practice question' }, 'scout-a'),
    ev('tool.called', { tool: 'web_search', summary: 'query a' }, 'scout-a'),
    ev('tool.result', { tool: 'web_search', ok: true, summary: '12 results' }, 'scout-a'),
    ev('tool.called', { tool: 'web_search', summary: 'HN: query a' }, 'scout-a'),
    ev('tool.result', { tool: 'web_search', ok: true, summary: '0 results' }, 'scout-a'),
    ev('agent.said', { text: 'Reading 2 of 12 candidates for the practice question:\n1. x', to: 'all' }, 'scout-a'),
    ev('agent.status', { text: 'Reading www.a.com/x' }, 'scout-a'),
    ev('tool.called', { tool: 'fetch_page', summary: 'https://www.a.com/x' }, 'scout-a'),
    ev('tool.result', { tool: 'fetch_page', ok: true, summary: 'A title (3000 chars)' }, 'scout-a'),
    ev('note.saved', { noteId: 'n001', title: 'A note', url: 'https://www.a.com/x', summary: 's', lens: 'practice' }, 'scout-a'),
    ev('tool.called', { tool: 'fetch_page', summary: 'https://b.org/y.pdf' }, 'scout-a'),
    ev('tool.result', { tool: 'fetch_page', ok: false, summary: 'unsupported content type: application/pdf' }, 'scout-a'),
    ev('tool.result', { tool: 'fetch_page', ok: true, summary: 'taking the next candidate instead: c.org (replacement 1 of 2)' }, 'scout-a'),
    ev('tool.called', { tool: 'fetch_page', summary: 'https://c.org/z' }, 'scout-a'),
    ev('tool.result', { tool: 'fetch_page', ok: true, summary: 'C page (900 chars)' }, 'scout-a'),
    ev('tool.result', { tool: 'save_note', ok: false, summary: 'no note: page has nothing on the question (Unrelated) (c.org)' }, 'scout-a'),
    ev('agent.status', { text: 'Summing up what I found' }, 'scout-a'),
    ev('agent.status', { text: 'Telling the team what I found' }, 'scout-a'),
    ev('agent.said', { text: 'Found one useful page.', to: 'all' }, 'scout-a'),
    ev('agent.status', { text: 'Reviewing 1 note(s)' }, 'skeptic'),
    ev('note.reviewed', { noteId: 'n001', verdict: 'keep', reason: 'good', weakReasons: [] }, 'skeptic'),
    ev('agent.said', { text: 'n001 keep: good', to: 'all' }, 'skeptic'),
    ev('agent.status', { text: 'Outlining the report' }, 'editor'),
    ev('report.section', { round: 1, heading: 'First', noteIds: ['n001'], cached: false }, 'editor'),
    ev('report.section', { round: 1, heading: 'Second', noteIds: ['n001'], cached: true }, 'editor'),
    ev('report.updated', { version: 1, chars: 2400 }, 'editor'),
    ev('agent.status', { text: 'Reading the report as a newcomer' }, 'reader'),
    ev('report.reviewed', { round: 1, terms: [{ term: 'T', explanation: 'E' }], unclear: ['u1', 'u2'] }, 'reader'),
    ev('agent.status', { text: 'Judging the report' }, 'judge'),
    ev('judge.verdict', { round: 1, score: 6, done: false, missing: ['a gap'], lensesCovered: [] }, 'judge'),
  ];
}

test('feed: events fold into one step per piece of work, grouped by round', () => {
  const s = play(round1());
  assert.equal(s.log.rounds.length, 1);
  const kinds = s.log.rounds[0].steps.map((x: { kind: string }) => x.kind);
  assert.deepEqual(kinds, ['plan', 'research', 'summary', 'review', 'outline', 'section', 'section', 'draft', 'readthrough', 'verdict']);
  const [plan, research, summary, review, outline, sec1, sec2, , read, verdict] = s.log.rounds[0].steps;
  assert.equal(plain(describe(plan, { name }).title), 'Planned 2 questions');
  assert.equal(plan.questions[1].lens, 'risks');
  assert.equal(research.question, 'Q one?');
  const d = describe(research, { name });
  assert.equal(d.title, 'Researched: Q one?');
  assert.deepEqual(d.chips.map((c: { text: string }) => c.text.replace(/ /g, ' ')), ['Practice', '2 searches', '2 pages read', '1 note saved', '1 skipped', '1 could not open']);
  assert.equal(research.queries[1].source, 'HN');
  assert.equal(research.pages[0].noteId, 'n001');
  assert.equal(research.pages[1].reason, 'PDF files cannot be read yet');
  assert.equal(research.pages[2].reason, 'not relevant (Unrelated)');
  assert.equal(research.replaced, 1);
  assert.equal(research.picked, 2);
  assert.equal(summary.quote, 'Found one useful page.');
  assert.equal(describe(review, { name }).title.replace(/ /g, ' '), 'Reviewed 1 note');
  assert.equal(review.quote, '');
  assert.equal(outline.sections, 2);
  assert.equal(describe(sec1, { name }).title, 'Wrote section: First');
  assert.equal(describe(sec2, { name }).title, 'Reused section: Second');
  assert.ok(describe(sec2, { name }).chips.some((c: { text: string }) => c.text === 'cached'));
  assert.equal(read.terms.length, 1);
  assert.equal(describe(verdict, { name, running: true, hasLater: false }).title, 'Verdict 6/10 — another round');
  assert.ok(isExpandable(verdict));
  assert.ok(s.log.rounds[0].steps.every((x: { open: boolean }) => !x.open), 'every step is closed once the verdict is in');
});

test('feed: a step ends when the next one starts, so LLM-only steps get a duration', () => {
  const s = play(round1());
  const sec1 = s.log.rounds[0].steps.find((x: { kind: string }) => x.kind === 'section');
  assert.ok(sec1.end > sec1.start);
});

test('feed: phase stepper follows the steps; a verdict ends the round', () => {
  const e = round1();
  const mid = play(e.slice(0, 26)); // up to the skeptic
  const live = phaseStates(mid.log.rounds[0], { running: true, isLast: true }).map((p: { state: string }) => p.state);
  assert.deepEqual(live, ['done', 'done', 'current', 'todo', 'todo', 'todo']);
  const full = play(e);
  assert.deepEqual(phaseStates(full.log.rounds[0], { running: true, isLast: true }).map((p: { state: string }) => p.state), ['done', 'done', 'done', 'done', 'done', 'done']);
  const halted = play(e.slice(0, 26).concat(ev('run.finished', { reason: 'stopped' })));
  assert.equal(phaseStates(halted.log.rounds[0], { running: false, isLast: true })[2].state, 'halted');
});

test('feed: a second round opens a section; its plan step belongs to it before round.started arrives', () => {
  const e = round1();
  const s1 = play(e.concat(ev('agent.status', { text: 'Planning the next questions' }, 'editor')));
  assert.deepEqual(s1.log.rounds.map((r: { n: number }) => r.n), [1, 2]);
  assert.equal(s1.log.rounds[1].steps[0].open, true);
  assert.equal(describe(s1.log.rounds[1].steps[0], { name }).title, 'Planning the questions');
  const s2 = applyEvent(s1, ev('round.started', { round: 2, questions: ['Q3'], lenses: ['risks'] }));
  assert.equal(s2.log.rounds[1].steps[0].open, false);
  assert.equal(s2.log.rounds[1].steps[0].questions.length, 1);
});

test('feed: verdict wording never says "another round" for the last verdict of an ended run', () => {
  const st = { done: false };
  assert.equal(verdictOutcome(st, { running: false, hasLater: false, reason: 'max_rounds' }), 'round limit reached');
  assert.equal(verdictOutcome(st, { running: false, hasLater: false, reason: 'stopped' }), 'stopped');
  assert.equal(verdictOutcome(st, { running: false, hasLater: true, reason: 'max_rounds' }), 'another round');
  assert.equal(verdictOutcome({ done: true }, { running: false, hasLater: false, reason: 'done' }), 'accepted');
});

test('activity: contract shape, waiting labels, totals, final state done, replay of a finished run', () => {
  const e = round1();
  let s = initialState();
  const shape = (a: Record<string, unknown>) => {
    assert.deepEqual(Object.keys(a).sort(), ['detail', 'label', 'phase', 'since', 'totals']);
    assert.deepEqual(Object.keys(a.totals as object).sort(), ['notes', 'pages', 'reviewed', 'searches', 'sections']);
  };
  for (const x of e.slice(0, 13)) s = applyEvent(s, x);
  assert.deepEqual(Object.keys(s.activity), ['scout-a', 'scout-b', 'skeptic', 'editor', 'reader', 'judge']);
  for (const a of Object.values(s.activity)) shape(a as Record<string, unknown>);
  assert.equal(s.activity['scout-a'].phase, 'reading');
  assert.equal(s.activity['scout-a'].detail, 'a.com');
  assert.equal(s.activity['scout-a'].totals.searches, 2);
  assert.equal(s.activity['scout-a'].totals.pages, 1);
  assert.equal(s.activity['scout-b'].phase, 'waiting');
  assert.equal(s.activity['scout-b'].label, 'Waiting for questions');
  assert.equal(s.activity['scout-b'].detail, 'Ada', 'a single agent at work is named in detail');
  assert.equal(s.activity['skeptic'].label, 'Up next: review notes');
  assert.equal(s.activity['editor'].label, 'Up next: write the report');
  assert.equal(s.activity['reader'].label, 'Up next: read-through');
  assert.equal(s.activity['judge'].label, 'Up next: verdict');
  for (const id of ['scout-b', 'skeptic', 'editor', 'reader', 'judge']) assert.equal(s.activity[id].phase, 'waiting', id);
  assert.ok(!Object.values(s.activity).some((a) => /^Waiting for (Ada|Bruno|Sol|Edith|Nora|Jude)$/.test((a as { label: string }).label)), 'nobody waits for a person any more');
  for (const x of e.slice(13)) s = applyEvent(s, x);
  assert.equal(s.activity['scout-a'].totals.notes, 1);
  assert.equal(s.activity['skeptic'].totals.reviewed, 1);
  assert.equal(s.activity['editor'].totals.sections, 1, 'a cached section is not counted as written');
  assert.equal(s.activity['reader'].totals.reviewed, 1);
  assert.equal(s.activity['judge'].totals.reviewed, 1);
  assert.equal(s.activity['scout-a'].phase, 'idle');
  assert.equal(s.activity['scout-a'].label, 'Done for this round');
  for (const id of ['scout-b', 'skeptic', 'editor', 'reader']) assert.equal(s.activity[id].label, 'Done for this round', id);
  assert.equal(s.activity['judge'].label, 'Scored the report');
  s = applyEvent(s, ev('run.finished', { reason: 'done' }));
  for (const a of Object.values(s.activity)) { shape(a as Record<string, unknown>); assert.equal((a as { phase: string }).phase, 'done'); }
  assert.equal(s.generating, null);
  assert.deepEqual(s.generatingIds, []);
});

test('activity: generating is the agent waiting on the model, cleared by tools and usage', () => {
  seq = 0;
  let s = play([ev('run.started', { task: 't', mock: false })]);
  s = applyEvent(s, ev('agent.status', { text: 'Planning searches for a risks question' }, 'scout-b'));
  assert.equal(s.generating, 'scout-b');
  s = applyEvent(s, ev('tool.called', { tool: 'web_search', summary: 'q' }, 'scout-b'));
  assert.equal(s.generating, null);
  s = applyEvent(s, ev('agent.status', { text: 'Reading www.x.org/page' }, 'scout-b'));
  assert.equal(s.generating, null, 'fetching a page is not the model');
  s = applyEvent(s, ev('agent.status', { text: 'Reading the page for facts' }, 'scout-b'));
  assert.equal(s.generating, 'scout-b');
  s = applyEvent(s, ev('llm.usage', { model: 'm', completionTokens: 10, ms: 100 }, 'scout-b'));
  assert.equal(s.generating, null);
});

test('feed: a real finished run folds without leaving open steps, and activity ends done', { skip: !fs.existsSync('runs/20261208-161312-4db7/events.jsonl') }, () => {
  const lines = fs.readFileSync('runs/20261208-161312-4db7/events.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  let s = initialState();
  for (const e of lines) s = applyEvent(s, e);
  assert.equal(s.log.rounds.length, 2);
  assert.ok(s.log.rounds.every((r: { steps: { open: boolean }[] }) => r.steps.every((x) => !x.open)));
  assert.ok(Object.values(s.activity).every((a) => (a as { phase: string }).phase === 'done'));
  const research = s.log.rounds[0].steps.filter((x: { kind: string }) => x.kind === 'research');
  assert.equal(research.length, 6);
  assert.ok(research.every((x: { question: string }) => x.question), 'each question is matched to its research step by lens');
});

test('feed helpers: durations, relative times, plain reasons', () => {
  assert.equal(fmtDur(300), '<1 s');
  assert.equal(fmtDur(12_000), '12 s');
  assert.equal(fmtDur(192_000), '3 min 12 s');
  assert.equal(fmtDur(3_960_000), '1 h 6 min');
  assert.equal(relTime(1000, 4000), 'just now');
  assert.equal(relTime(0, 5 * 60_000), '5 min ago');
  assert.equal(plainFetchFailure('HTTP 404'), 'the page no longer exists (HTTP 404)');
  assert.equal(plainFetchFailure('timeout after 15 s'), 'the page took too long to load');
  assert.equal(plainSkip('no note: page has almost no readable text (x.com)'), 'almost no readable text');
  assert.equal(plainSkip('no note: a note on this page already exists (n012) (x.com)'), 'already saved as n012');
});


// ---------- two lanes: interleaved events from scout-a and scout-b, and sections written at the same time ----------

const T = (ms: number) => ms;
function lanes(parallel: number | undefined) {
  seq = 0;
  let t = 0;
  const e = (type: string, data: Record<string, unknown>, agent?: string) => ev(type, data, agent, T((t += 1000)));
  return [
    e('run.started', { task: 't', maxRounds: 1, maxMinutes: 10, mock: false, model: 'm', ...(parallel ? { parallel } : {}) }),
    e('round.started', { round: 1, questions: ['Q one?', 'Q two?'], lenses: ['practice', 'risks'] }, undefined),
    e('agent.status', { text: 'Researching 1 question(s)' }, 'scout-a'),
    e('agent.status', { text: 'Researching 1 question(s)' }, 'scout-b'),
    e('agent.status', { text: 'Planning searches for a practice question' }, 'scout-a'),
    e('agent.status', { text: 'Planning searches for a risks question' }, 'scout-b'),
    e('tool.called', { tool: 'web_search', summary: 'qa' }, 'scout-a'),
    e('tool.called', { tool: 'web_search', summary: 'qb' }, 'scout-b'),
    e('tool.result', { tool: 'web_search', ok: true, summary: '5 results' }, 'scout-b'),
    e('tool.result', { tool: 'web_search', ok: true, summary: '9 results' }, 'scout-a'),
    e('tool.called', { tool: 'fetch_page', summary: 'https://a.com/x' }, 'scout-a'),
    e('tool.called', { tool: 'fetch_page', summary: 'https://b.org/y' }, 'scout-b'),
    e('tool.result', { tool: 'fetch_page', ok: true, summary: 'B page (900 chars)' }, 'scout-b'),
    e('note.saved', { noteId: 'n001', title: 'B note', url: 'https://b.org/y', summary: 's', lens: 'risks' }, 'scout-b'),
    e('tool.result', { tool: 'fetch_page', ok: true, summary: 'A page (900 chars)' }, 'scout-a'),
    e('note.saved', { noteId: 'n002', title: 'A note', url: 'https://a.com/x', summary: 's', lens: 'practice' }, 'scout-a'),
  ];
}

test('feed: two scouts at once give two open research steps, each with its own pages, notes and clock', () => {
  const s = play(lanes(2));
  const steps = s.log.rounds[0].steps.filter((x: { kind: string }) => x.kind === 'research');
  assert.equal(steps.length, 2);
  assert.ok(steps.every((x: { open: boolean }) => x.open), 'both are still being researched');
  const [a, b] = steps;
  assert.equal(a.agent, 'scout-a');
  assert.equal(b.agent, 'scout-b');
  assert.equal(a.question, 'Q one?');
  assert.equal(b.question, 'Q two?');
  assert.deepEqual([a.queries.length, a.pages.length, a.noteIds], [1, 1, ['n002']]);
  assert.deepEqual([b.queries.length, b.pages.length, b.noteIds], [1, 1, ['n001']]);
  assert.equal(a.queries[0].results, 9);
  assert.equal(b.queries[0].results, 5);
  assert.ok(a.start < b.start && a.start !== b.start, 'each step has its own start');
  assert.equal(describe(a, { name }).title, 'Researching: Q one?');
  assert.equal(describe(b, { name }).title, 'Researching: Q two?');
  // one scout finishing its lane closes only its own steps
  const s2 = applyEvent(applyEvent(s, ev('agent.status', { text: 'Summing up what I found' }, 'scout-a')), ev('agent.said', { text: 'Ada is done.', to: 'all' }, 'scout-a'));
  const open = s2.log.rounds[0].steps.filter((x: { open: boolean }) => x.open).map((x: { agent: string }) => x.agent);
  assert.deepEqual(open, ['scout-b'], 'Bruno still researches');
  assert.equal(s2.log.rounds[0].steps.filter((x: { kind: string }) => x.kind === 'summary')[0].quote, 'Ada is done.');
});

test('feed: a log without run.started.parallel (older runs, LRA_PARALLEL=1) keeps the one-at-a-time folding', () => {
  for (const p of [undefined, 1]) {
    const s = play(lanes(p));
    const steps = s.log.rounds[0].steps.filter((x: { kind: string }) => x.kind === 'research');
    assert.equal(steps.filter((x: { open: boolean }) => x.open).length, 1, `parallel=${p}: starting scout-b's step ends scout-a's`);
  }
});

test('activity: generatingIds lists every agent waiting on the model; generating is the first', () => {
  seq = 0;
  let s = play([ev('run.started', { task: 't', mock: false, parallel: 2 })]);
  s = applyEvent(s, ev('agent.status', { text: 'Planning searches for a practice question' }, 'scout-a'));
  s = applyEvent(s, ev('agent.status', { text: 'Planning searches for a risks question' }, 'scout-b'));
  assert.deepEqual(s.generatingIds, ['scout-a', 'scout-b']);
  assert.equal(s.generating, 'scout-a');
  s = applyEvent(s, ev('llm.usage', { model: 'm', completionTokens: 10, ms: 100, concurrent: 2 }, 'scout-a'));
  assert.deepEqual(s.generatingIds, ['scout-b'], 'only the agent whose request finished is cleared');
  assert.equal(s.generating, 'scout-b');
  s = applyEvent(s, ev('tool.called', { tool: 'web_search', summary: 'q' }, 'scout-b'));
  assert.deepEqual(s.generatingIds, []);
  assert.equal(s.generating, null);
  assert.equal(s.usage.peakConcurrent, 2);
});

test('feed: sections written at the same time are open together and end on report.section.done, whatever the order', () => {
  seq = 0;
  let t = 0;
  const e = (type: string, data: Record<string, unknown>, agent?: string) => ev(type, data, agent, (t += 1000));
  let s = play([
    e('run.started', { task: 't', mock: false, parallel: 2 }),
    e('round.started', { round: 1, questions: ['Q?'], lenses: ['practice'] }),
    e('agent.status', { text: 'Outlining the report' }, 'editor'),
    e('report.section', { round: 1, heading: 'First', noteIds: ['n001'], cached: false }, 'editor'),
    e('agent.status', { text: 'Writing: First' }, 'editor'),
    e('report.section', { round: 1, heading: 'Second', noteIds: ['n002'], cached: false }, 'editor'),
    e('agent.status', { text: 'Writing: Second' }, 'editor'),
  ]);
  const secs = () => s.log.rounds[0].steps.filter((x: { kind: string }) => x.kind === 'section');
  assert.equal(secs().length, 2);
  assert.ok(secs().every((x: { open: boolean }) => x.open), 'both sections are being written');
  assert.equal(s.log.rounds[0].steps.find((x: { kind: string }) => x.kind === 'outline').open, false, 'the outline is over once sections start');
  assert.deepEqual(s.generatingIds, ['editor']);
  assert.equal(s.activity.editor.label, 'Writing 2 sections at once');
  assert.equal(s.activity.editor.detail, 'First · Second');
  // the second one finishes first
  s = applyEvent(s, e('report.section.done', { round: 1, heading: 'Second', ok: true }, 'editor'));
  assert.deepEqual(secs().map((x: { open: boolean }) => x.open), [true, false]);
  assert.equal(s.activity.editor.label, 'Writing a section');
  assert.equal(s.activity.editor.detail, 'First');
  assert.deepEqual(s.generatingIds, ['editor'], 'the editor still waits on the model for the first one');
  s = applyEvent(s, e('llm.usage', { model: 'm', completionTokens: 5, ms: 50 }, 'editor'));
  assert.deepEqual(s.generatingIds, ['editor'], 'a finished request does not clear the editor while another section is open');
  s = applyEvent(s, e('report.section.done', { round: 1, heading: 'First', ok: false }, 'editor'));
  assert.ok(secs().every((x: { open: boolean }) => !x.open));
  assert.equal(describe(secs()[0], { name }).title, 'Could not write section: First');
  assert.equal(describe(secs()[1], { name }).title, 'Wrote section: Second');
  s = applyEvent(s, e('llm.usage', { model: 'm', completionTokens: 5, ms: 50 }, 'editor'));
  assert.deepEqual(s.generatingIds, []);
  // a cached section that starts while another is still open does not end it
  seq = 0;
  s = play([
    e('run.started', { task: 't', mock: false, parallel: 2 }),
    e('round.started', { round: 1, questions: ['Q?'], lenses: ['practice'] }),
    e('report.section', { round: 1, heading: 'Slow', noteIds: ['n001'], cached: false }, 'editor'),
    e('report.section', { round: 1, heading: 'Cached', noteIds: ['n002'], cached: true }, 'editor'),
  ]);
  assert.deepEqual(secs().map((x: { open: boolean }) => x.open), [true, false]);
  // an abort leaves sections open until the run ends; then everything is closed
  s = applyEvent(s, e('run.finished', { reason: 'stopped' }));
  assert.ok(s.log.rounds[0].steps.every((x: { open: boolean }) => !x.open));
});

test('activity: while the scouts work in parallel nobody "waits for" a person; waiting labels say what is awaited', () => {
  const s = play(lanes(2));
  assert.equal(s.activity['scout-a'].phase, 'reading');
  assert.equal(s.activity['scout-b'].phase, 'reading', 'both scouts are at work at the same time');
  assert.equal(s.activity['skeptic'].label, 'Up next: review notes');
  assert.equal(s.activity['skeptic'].detail, '', 'two agents are at work, so no single name');
  assert.equal(s.activity['editor'].label, 'Up next: write the report');
  assert.equal(s.activity['reader'].label, 'Up next: read-through');
  assert.equal(s.activity['judge'].label, 'Up next: verdict');
  // scout-a tells the team and is done; scout-b is still working
  let s2 = applyEvent(s, ev('agent.status', { text: 'Summing up what I found' }, 'scout-a'));
  s2 = applyEvent(s2, ev('agent.said', { text: 'done', to: 'all' }, 'scout-a'));
  s2 = applyEvent(s2, ev('tool.called', { tool: 'web_search', summary: 'more' }, 'scout-b'));
  assert.equal(s2.activity['scout-a'].label, 'Done for this round');
  assert.equal(s2.activity['scout-a'].phase, 'idle');
  assert.equal(s2.activity['scout-b'].phase, 'searching');
  assert.equal(s2.activity['skeptic'].detail, 'Bruno', 'one agent left at work: named in detail');
});

test('activity: a new round puts everybody back to waiting for the work of that round', () => {
  const e = round1();
  let s = play(e);
  s = applyEvent(s, ev('agent.status', { text: 'Planning the next questions' }, 'editor'));
  assert.equal(s.activity['scout-a'].label, 'Waiting for questions');
  assert.equal(s.activity['scout-a'].detail, 'Edith');
  assert.equal(s.activity['judge'].label, 'Up next: verdict');
});
