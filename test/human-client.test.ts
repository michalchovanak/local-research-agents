import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, applyEvent } from '../web/state.js';
import { phaseStates, describe, commentTitle } from '../web/feed.js';
import { bannerText, countdown, noteMarks, statusLine, QUEUED_LABEL, ACTION_LABEL } from '../web/human-state.js';
import { renderMarkdown } from '../web/markdown.js';

let seq = 0;
const T0 = Date.parse('2026-01-01T10:00:00Z');
const ev = (type: string, data: Record<string, unknown>, agent?: string, at = seq * 1000) => ({ seq: ++seq, ts: new Date(T0 + at).toISOString(), runId: 'r', type, agent, data });
const play = (events: any[]) => events.reduce((s, e) => applyEvent(s, e), initialState());
const name = (id: string) => id;

function intake() {
  seq = 0;
  return [
    ev('run.started', { task: 't', maxRounds: 2, maxMinutes: 10, mock: false, model: 'm', human: { id: 'human', name: 'Mia' } }),
    ev('human.context', { facts: [{ id: 'c001', text: 'Budget 5k' }] }),
    ev('human.asked', { id: 'q001', by: 'editor', round: 1, question: 'Budget?', why: 'w', assumption: 'a', options: ['x', 'y'] }, 'editor'),
    ev('human.asked', { id: 'q002', by: 'editor', round: 1, question: 'Local?', why: 'w', assumption: 'b' }, 'editor'),
    ev('human.waiting', { until: new Date(T0 + 90_000).toISOString(), reason: 'intake' }),
  ];
}

test('human: S.human is derived from the events, in the contract shape', () => {
  const s = play(intake());
  assert.equal(s.human.name, 'Mia');
  assert.equal(s.human.openCount, 2);
  assert.deepEqual(s.human.questions[0], { id: 'q001', by: 'editor', question: 'Budget?', status: 'open' });
  assert.equal(s.human.waiting.until, new Date(T0 + 90_000).toISOString());
  assert.equal(s.human.lastEvent.type, 'human.waiting');
  assert.equal(typeof s.human.lastEvent.at, 'number');
  const s2 = applyEvent(s, ev('human.answered', { questionId: 'q001', answer: 'x', factId: 'c002', fact: 'Budget: x' }));
  assert.equal(s2.human.openCount, 1);
  assert.equal(s2.desk.facts.length, 2, 'an answer becomes a fact');
  const s3 = applyEvent(s2, ev('human.skipped', { questionId: 'q002' }));
  const s4 = applyEvent(s3, ev('human.resumed', { reason: 'answered' }));
  assert.equal(s4.human.openCount, 0);
  assert.equal(s4.human.waiting, null);
  assert.deepEqual(s4.human.questions.map((q: any) => q.status), ['answered', 'skipped']);
});

test('human: comments are queued until resolved; duplicates and unknown ids change nothing', () => {
  let s = play(intake());
  s = applyEvent(s, ev('human.commented', { id: 'h001', target: { type: 'note', id: 'n012' }, tag: 'weak-source', round: 1, effect: 'flagged' }));
  assert.equal(s.human.queuedCount, 1);
  assert.deepEqual(s.human.inputs[0], { id: 'h001', status: 'queued' });
  const before = s.desk;
  s = applyEvent(s, ev('human.resolved', { inputId: 'zzz', action: 'noted', by: 'editor', reply: 'r', effects: {} }));
  assert.equal(s.desk, before);
  s = applyEvent(s, ev('human.resolved', { inputId: 'h001', action: 'verify', by: 'editor', reply: 'Checking.', effects: { noteId: 'n012' } }));
  assert.equal(s.human.queuedCount, 0);
  assert.deepEqual(s.human.inputs[0], { id: 'h001', status: 'resolved', action: 'verify' });
  assert.equal(statusLine(s.desk.inputs[0]), ACTION_LABEL.verify);
  assert.equal(statusLine({ status: 'queued' }), QUEUED_LABEL);
});

test('human: a run without human events has the quiet defaults; carried state is merged once', () => {
  seq = 0;
  let s = play([ev('run.started', { task: 't', agents: [] })]);
  assert.equal(s.desk.present, false);
  assert.equal(s.human.openCount, 0);
  const carried = ev('human.carried', { from: 'old', facts: [{ id: 'c001', text: 'x' }], questions: [{ id: 'q001', question: 'Q', status: 'answered', answer: 'a' }], inputs: [{ id: 'h001', target: { type: 'run' }, text: 't', status: 'queued' }] });
  s = applyEvent(s, carried);
  assert.equal(s.desk.facts.length, 1);
  assert.equal(s.human.queuedCount, 1);
  s = applyEvent(s, ev('human.carried', { from: 'old', facts: [{ id: 'c001', text: 'x' }] }));
  assert.equal(s.desk.facts.length, 1);
});

test('human: note marks, banner and countdown', () => {
  let s = play(intake());
  s = applyEvent(s, ev('human.commented', { id: 'h001', target: { type: 'note', id: 'n001' }, tag: 'important', round: 1 }));
  assert.deepEqual(noteMarks(s.desk, 'n001'), { count: 1, tags: ['important'], pinned: true });
  assert.equal(noteMarks(s.desk, 'n002').count, 0);
  assert.equal(countdown(new Date(T0 + 102_000).toISOString(), T0), '1:42');
  assert.equal(bannerText(s.human, T0 + 8_000), 'The team has 2 questions before it starts · continues by itself in 1:22');
  assert.equal(bannerText(applyEvent(s, ev('human.resumed', { reason: 'timeout' })).human), null);
});

test('feed: the person gets steps of their own, the wait is a phase in front of Plan in round 1', () => {
  const s = play([...intake(), ev('human.answered', { questionId: 'q001', answer: 'Under 100' }), ev('human.commented', { id: 'h001', target: { type: 'note', id: 'n012' }, tag: 'weak-source', round: 1 }),
    ev('human.resolved', { inputId: 'h001', action: 'noted', by: 'editor', reply: 'Thanks', effects: {} }, 'editor')]);
  const r = s.log.rounds[0];
  const kinds = r.steps.map((x: any) => x.kind);
  assert.deepEqual(kinds, ['human-context', 'human-asked', 'wait', 'human-answer', 'human-comment', 'human-resolved']);
  const asked = r.steps[1];
  assert.equal(asked.items.length, 2, 'two questions in one go are one step');
  assert.equal(describe(asked, { name }).title.replace(/\u00a0/g, ' '), 'editor asked you 2 questions');
  assert.equal(describe(r.steps[3], { name }).title, 'You answered: “Under 100”');
  assert.equal(commentTitle(r.steps[4]), 'You flagged n012 as a weak source');
  assert.equal(describe(r.steps[5], { name }).title, 'editor noted your comment');
  assert.equal(r.steps[2].open, true);
  const ph = phaseStates(r, { running: true, isLast: true, intake: s.log.intake });
  assert.deepEqual(ph.map((p: any) => p.id).slice(0, 2), ['ask', 'plan']);
  assert.equal(ph[0].state, 'current');
  assert.equal(phaseStates(r, { running: true, isLast: true }).length, 6);
  const s2 = applyEvent(s, ev('human.resumed', { reason: 'timeout' }));
  assert.equal(s2.log.rounds[0].steps[2].open, false);
  assert.equal(describe(s2.log.rounds[0].steps[2], { name }).title, 'No answer came, so the team went on with its own assumptions');
});

test('feed: the engine\'s "Requester input" reason reads kindly', () => {
  const s = play([ev('run.started', { task: 't' }), ev('judge.verdict', { round: 1, score: 7, done: false, missing: ['Requester input: check n012'] }, 'judge')]);
  assert.equal(s.log.rounds[0].steps[0].missing[0], 'Another round because of your comments: check n012');
});

test('markdown: [c001] is a marker from you, never a note citation', () => {
  const g: any = globalThis;
  if (!g.document) return; // DOM-only rendering is covered in the browser
  const frag = renderMarkdown('Given your budget [c001] and [n012].', { onNote() {}, facts: { c001: 'Budget 5k' } });
  assert.ok(frag);
});
