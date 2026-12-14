// The result format: parsing, the outline rules (one page, no filler sections), the comparison table through the pipeline,
// and the table in the reader's text model.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-format-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

const fmt = await import('../src/engine/format.ts');
const { validateOutline, polishSection, FILLER_HEADING } = await import('../src/engine/compose.ts');
const { startRun } = await import('../src/engine/run.ts');
const { readReport, readEvents } = await import('../src/engine/store.ts');
const { parseReport } = await import('../web/annot-md.js');
const { tableLen, tableCells } = await import('../web/markdown.js');
import type { Note } from '../src/engine/types.ts';

const note = (i: number, lens: string): Note => ({ noteId: 'n' + String(i).padStart(3, '0'), title: `T${i}`, url: `https://e${i}.example/`, by: 'scout-a', round: 1, lens, sourceType: 'primary', published: null, verdict: 'keep', reason: null, body: 'b' });

test('parseFormat: nothing means a full report, unknown values are refused', () => {
  assert.deepEqual(fmt.parseFormat(undefined), { ok: true, format: 'report' });
  assert.deepEqual(fmt.parseFormat('table'), { ok: true, format: 'table' });
  assert.equal(fmt.parseFormat('essay').ok, false);
  assert.equal(fmt.parseFormat(3).ok, false);
});

test('a run without a format prompts exactly as before', () => {
  for (const f of [undefined, null, 'report'] as const) {
    assert.equal(fmt.formatOutlineBlock(f) + fmt.formatSectionBlock(f) + fmt.formatRecommendBlock(f) + fmt.formatJudgeBlock(f), '');
  }
  assert.match(fmt.formatSectionBlock('table', true), /ONE Markdown table/);
  assert.match(fmt.formatJudgeBlock('summary'), /never lower the score because the report is short/);
});

test('outline: no background in front and no "future research" at the end; their notes move to real sections', () => {
  const usable = [note(1, 'practice'), note(2, 'practice'), note(3, 'risks')];
  const o = validateOutline({ title: 'X', sections: [
    { heading: 'Introduction', noteIds: ['n001'] },
    { heading: 'What leaders do', noteIds: ['n002'] },
    { heading: 'Risks', noteIds: ['n003'] },
    { heading: 'Future research', noteIds: [] },
  ] }, usable, 'task');
  assert.deepEqual(o.sections.map((s) => s.heading), ['What leaders do', 'Risks', 'What we could not find out']);
  assert.deepEqual(o.sections[0].noteIds, ['n001', 'n002'], 'the note of the dropped section is kept');
  for (const h of ['Background', 'Conclusion', 'Areas for future research', 'Overview']) assert.match(h, FILLER_HEADING);
  for (const h of ['Background checks for vendors', 'Future prices', 'Summary of costs']) assert.doesNotMatch(h, FILLER_HEADING);
});

test('outline: a one-page summary has at most three sections and the closing one', () => {
  const usable = Array.from({ length: 12 }, (_, i) => note(i + 1, ['practice', 'research', 'technology', 'forecast', 'economics', 'risks'][i % 6]));
  const raw = { title: 'X', sections: ['A', 'B', 'C', 'D', 'E', 'F'].map((h, i) => ({ heading: h, noteIds: [usable[i].noteId, usable[i + 6].noteId] })) };
  const o = validateOutline(raw, usable, 'task', fmt.SUMMARY_MAX_SECTIONS);
  assert.deepEqual(o.sections.map((s) => s.heading), ['A', 'B', 'C', 'What we could not find out']);
  assert.equal(o.sections.flatMap((s) => s.noteIds).length, 12, 'every usable note still has a section');
});

test('tables: found, and left alone by the clean-up of a section', () => {
  const table = '| Option | Price |\n| --- | --- |\n| A | The sources do not state a price. |\n| B | 20 EUR [n002] |';
  assert.equal(fmt.hasTable(table), true);
  assert.equal(fmt.hasTable('a | b\nplain text'), false);
  assert.equal(fmt.hasTable('| only | header |\n| --- | --- |'), false);
  const text = `Lead sentence [n001]. The sources do not state the price.\n\n${table}\n\nAfter it [n002].`;
  const out = polishSection(text, 'Comparison');
  assert.ok(out.includes(table), 'the table is byte for byte the same');
  assert.ok(!/do not state the price\./.test(out.replace(table, '')), 'the prose around it is still cleaned');
  assert.equal(fmt.outsideTables(table, () => 'X'), table);
});

test('the reader: a table is its own block and is not part of the text model for highlights', () => {
  const md = '# T\n\n## Comparison\n\nBefore.\n| A | B \\| C |\n|---|:--:|\n| x [n001] | y |\n| z | |\n\nAfter the table.\n';
  const lines = md.split('\n');
  assert.equal(tableLen((k: number) => lines[k], 5), 4);
  assert.equal(tableLen((k: number) => lines[k], 4), 0);
  assert.deepEqual(tableCells(lines[5]), ['A', 'B | C']);
  assert.deepEqual(tableCells(lines[8]), ['z', '']);
  const parsed = parseReport(md);
  assert.equal(parsed.model.blocks.length, 2, 'the paragraph before and the one after; no block for the table');
});

async function finished(id: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (readEvents(id).some((e) => e.type === 'run.finished')) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the run did not finish');
}

test('a mock run with format "table": the report opens with the recommendation, then the comparison table', async () => {
  const h = startRun({ task: 'Compare three tools', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0, format: 'table' });
  await finished(h.run.id);
  assert.equal(h.run.format, 'table');
  const started = readEvents(h.run.id).find((e) => e.type === 'run.started');
  assert.equal(started?.data.format, 'table');
  const report = readReport(h.run.id);
  const heads = [...report.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(heads.slice(0, 2), ['Recommendation', 'Comparison']);
  const sec = report.slice(report.indexOf('## Comparison'), report.indexOf('## ', report.indexOf('## Comparison') + 5));
  assert.ok(fmt.hasTable(sec), sec);
  assert.match(sec, /\| Option A \| .*\[n\d{3}\]/);
  const plain = startRun({ task: 'Compare three tools', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  await finished(plain.run.id);
  assert.equal(plain.run.format, undefined, 'a full report stores no format');
  assert.ok(!/^## Comparison$/m.test(readReport(plain.run.id)));
});

test('the last round: "What we could not find out" lists what the last verdict left open, and a task that asks for a table gets one', async () => {
  const h = startRun({ task: 'Which note app should a small team pick? End with a comparison table of the options.', maxRounds: 2, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  await finished(h.run.id);
  const rep = readReport(h.run.id) ?? '';
  const open = rep.slice(rep.indexOf('## What we could not find out'), rep.indexOf('## Sources'));
  assert.match(open, /\(round 2\)/, 'the open questions of the last verdict');
  assert.doesNotMatch(open, /\(round 1\)/, 'not those of the round before');
  assert.ok(fmt.hasTable(rep), 'the full report holds the table the task asked for');
  const updates = readEvents(h.run.id).filter((e) => e.type === 'report.updated');
  assert.ok(updates.length >= 3, 'the refreshed report is a new version');
});
