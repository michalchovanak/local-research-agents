// The accuracy harness: reading question sets, the sample, the grader's reply, the totals, and a mock evaluation end to end.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-accuracy-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

const acc = await import('../src/eval/accuracy.ts');
import type { QaResult } from '../src/eval/accuracy.ts';

test('CSV: quoted fields, doubled quotes, commas and line breaks inside a field', () => {
  assert.deepEqual(acc.parseCsv('a,b\n"x, y","say ""hi"""\n"two\nlines",z\n'), [['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z']]);
  assert.deepEqual(acc.parseCsv('﻿a,b\r\n1,\r\n'), [['a', 'b'], ['1', '']]);
});

test('question sets: the SimpleQA shape, a plain CSV, JSON and JSON lines', () => {
  const csv = join(dir, 'simple_qa.csv');
  writeFileSync(csv, 'metadata,problem,answer\n"{\'topic\': \'Science\', \'answer_type\': \'Number\'}","What is the atomic number of gold, as a number?",79\n"{}","",skipped\n');
  assert.deepEqual(acc.loadQuestions(csv), [{ id: 'q0001', question: 'What is the atomic number of gold, as a number?', answer: '79', topic: 'Science' }]);
  const jl = join(dir, 'q.jsonl');
  writeFileSync(jl, '{"id":"a","question":"Q1?","answer":"A1"}\n\n{"question":"Q2?","answer":"A2"}\n');
  assert.deepEqual(acc.loadQuestions(jl).map((q) => q.id), ['a', 'q0002']);
  assert.equal(acc.loadQuestions(acc.SAMPLE_FILE).length, 12);
  const empty = join(dir, 'e.json');
  writeFileSync(empty, '[]');
  assert.throws(() => acc.loadQuestions(empty), /no question/);
});

test('the sample is the same for the same seed and different for another', () => {
  const all = acc.loadQuestions(acc.SAMPLE_FILE);
  const a = acc.sampleQuestions(all, 5, 7).map((q) => q.id);
  assert.deepEqual(acc.sampleQuestions(all, 5, 7).map((q) => q.id), a);
  assert.notDeepEqual(acc.sampleQuestions(all, 5, 8).map((q) => q.id), a);
  assert.equal(new Set(a).size, 5);
  assert.equal(acc.sampleQuestions(all, 100, 1).length, 12);
});

test('the grader\'s reply: a letter, a word, thinking in front, or nothing usable', () => {
  assert.equal(acc.parseGrade('A'), 'correct');
  assert.equal(acc.parseGrade(' B.'), 'incorrect');
  assert.equal(acc.parseGrade('<think>the answer says 78, so... A? no</think>\nB'), 'incorrect');
  assert.equal(acc.parseGrade('C (not attempted)'), 'not_attempted');
  assert.equal(acc.parseGrade('The grade is A'), 'correct');
  assert.equal(acc.parseGrade('NOT_ATTEMPTED'), 'not_attempted');
  assert.equal(acc.parseGrade('It is incorrect.'), 'incorrect');
  assert.equal(acc.parseGrade('hmm'), null);
});

test('what the grader reads has no Sources list and no citation marks; the word-for-word check ignores case and accents', () => {
  const report = '# T\n\n## Recommendation\n\nThe highest mountain is Gerlachovsky stit [n001].\n\n## Sources\n\n- [n001] X — a.example, 2024 — https://a.example/\n';
  const text = acc.answerText(report);
  assert.ok(!text.includes('Sources') && !text.includes('[n001]'));
  assert.equal(acc.containsGold(text, 'Gerlachovský štít'), true);
  assert.equal(acc.containsGold('It was 1979.', '79'), false, 'not inside another number');
  assert.equal(acc.containsGold('', 'x'), false);
});

test('totals: accuracy, accuracy when it answers, and the F-score', () => {
  const r = (grade: QaResult['grade'], containsGold = false): QaResult => ({ id: 'x', question: 'q', gold: 'g', runId: 'r', outcome: 'done', grade, containsGold, seconds: 10, notes: 1, answer: 'a' });
  const t = acc.totalsOf([r('correct', true), r('correct'), r('incorrect'), r('not_attempted'), r(null)]);
  assert.deepEqual([t.questions, t.graded, t.correct, t.incorrect, t.notAttempted], [5, 4, 2, 1, 1]);
  assert.equal(t.accuracy, 0.5);
  assert.equal(t.accuracyWhenAttempted, 0.6667);
  assert.equal(t.f1, 0.5714);
  assert.equal(t.containsGold, 0.25);
  assert.equal(acc.totalsOf([]).accuracy, null);
  assert.equal(acc.totalsOf([r('not_attempted')]).f1, 0);
});

test('a mock evaluation end to end: one quick run per question, graded, written after every question', async () => {
  const qs = acc.sampleQuestions(acc.loadQuestions(acc.SAMPLE_FILE), 3, 1);
  const asked: string[] = [];
  const replies = ['A', 'B', 'nonsense'];
  const { summary, file } = await acc.runAccuracy({
    set: 'smoke', questions: qs, grader: 'test', mock: true, seed: 1, resultsDir: join(dir, 'out'), pollMs: 10,
    ask: async (_s, user) => { asked.push(user); return replies[asked.length - 1]; },
  });
  assert.equal(summary.results.length, 3);
  assert.deepEqual(summary.results.map((r) => r.grade), ['correct', 'incorrect', null]);
  assert.match(summary.results[2].outcome, /no usable reply/);
  assert.ok(summary.results.every((r) => r.runId && r.answer.length > 50 && r.notes > 0));
  assert.ok(asked[0].includes(qs[0].question) && asked[0].includes(`Correct answer: ${qs[0].answer}`));
  assert.deepEqual([summary.totals.graded, summary.totals.correct, summary.totals.accuracy], [2, 1, 0.5]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).totals, summary.totals);
  assert.match(acc.renderTotals(summary), /Correct:\s+1 of 2 graded \(50\.0 %\)/);
  assert.match(acc.markdownRow(summary), /^\| mock \| smoke \| 2 \| 50\.0 % \|/);
});
