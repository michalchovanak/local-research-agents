import test from 'node:test';
import assert from 'node:assert/strict';
import { fitReport, SHORTENED_MARK, sectionNoteLine } from '../src/engine/agents.ts';
import { openQuestion, notFoundText } from '../src/engine/compose.ts';
import * as fmt from '../src/engine/format.ts';
import * as human from '../src/engine/human.ts';

test('a long report is shortened section by section, so the judge still sees the last sections', () => {
  const sec = (h: string, n: number) => `## ${h}\n` + 'A sentence with a fact in it [n001]. '.repeat(n);
  const report = ['# Title\n', sec('Recommendation', 20), sec('Vendors', 400), sec('Checks', 400), sec('Comparison', 30), sec('What we could not find out', 5)].join('\n');
  assert.equal(fitReport('short', 1000), 'short');
  const fit = fitReport(report, 9000);
  assert.ok(fit.length <= 9000, `fits (${fit.length})`);
  for (const h of ['Recommendation', 'Vendors', 'Checks', 'Comparison', 'What we could not find out']) assert.ok(fit.includes(`## ${h}`), h);
  assert.equal(fit.split(SHORTENED_MARK).length - 1, 2, 'only the two long sections are shortened');
  assert.ok(fit.includes(sec('Comparison', 30).trim()), 'a short section is whole');
  assert.match(fit, /\[n001\]\.\n\[\.\.\. this section is shortened/, 'a shortened section ends at a sentence');
});

test('a full report gets the table when the task asks for one', () => {
  assert.equal(fmt.taskAsksTable('End with: a comparison table of the approaches and a ranked list.'), true);
  assert.equal(fmt.taskAsksTable('Compare the three tools in a table.'), true);
  assert.equal(fmt.taskAsksTable('Which backup service should our office choose?'), false);
  assert.equal(fmt.taskAsksTable('What is on the table for 2027?'), false);
  assert.equal(fmt.wantsTable('report', 'End with a comparison table.'), true);
  assert.equal(fmt.wantsTable(undefined, 'End with a comparison table.'), true);
  assert.equal(fmt.wantsTable('summary', 'End with a comparison table.'), false, 'a one-page summary stays one');
  assert.equal(fmt.wantsTable('table', 'anything'), true);
  assert.match(fmt.formatOutlineBlock('report', 'End with a comparison table.'), /do not plan a comparison or table section/);
  assert.match(fmt.formatJudgeBlock(undefined, 'End with a comparison table.'), /must contain one/);
  assert.equal(fmt.formatOutlineBlock('report', 'Which tool?') + fmt.formatJudgeBlock('report', 'Which tool?'), '');
});

test('the open questions drop the judge\'s remarks on the report', () => {
  assert.equal(openQuestion('The report stops mid-sentence and never delivers the table. What public evidence ranks these approaches by effort?'), 'What public evidence ranks these approaches by effort?');
  assert.equal(openQuestion('Canva Brand Kit is named in the task but absent from the report. What does Canva publish about Brand Kit? Look for release notes.'), 'What does Canva publish about Brand Kit? Look for release notes.');
  assert.equal(openQuestion('Forecast lens is thin next to practice. What has been announced with named dates?'), 'What has been announced with named dates?');
  const plain = 'Practice lens: named case studies of small teams using a brand MCP server. Look for customer stories.';
  assert.equal(openQuestion(plain), plain);
  assert.equal(openQuestion('What do vendors charge in EUR? Which resellers publish prices?'), 'What do vendors charge in EUR? Which resellers publish prices?');
  assert.doesNotMatch(notFoundText(['The report stops mid-sentence. What ranks the approaches?'], []), /mid-sentence/);
});

test('an answer about tools is not labelled Region because the question says "marketing"', () => {
  const q = 'Which AI tools do your clients actually use day to day, and is it the marketing team or the outside developers?';
  assert.equal(human.answerFactText(q, 'Mostly ChatGPT and Claude, Figma.'), `Mostly ChatGPT and Claude, Figma (answer to: ${q})`);
  assert.match(human.answerFactText('Which market do you sell in?', 'Slovakia'), /^Region: /);
});

test('a note from the requester\'s own document tells the writer to say "your"', () => {
  const note = { noteId: 'n001', title: 'Backlog', url: 'doc://local/backlog.md#part-1', body: 'x', lens: 'practice' } as never;
  assert.match(sectionNoteLine(note, 300), /requester's OWN document \(backlog\.md, part 1\): write "your/);
  assert.doesNotMatch(sectionNoteLine({ ...(note as object), url: 'https://example.com/a' } as never, 300), /OWN document/);
});
