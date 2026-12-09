// Pure tests: acceptance gate, glossary, heading normalisation, vendor claims, and state.js handling of report.reviewed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_KEPT_NOTES_FOR_DONE, MIN_USABLE_NOTES_FOR_DONE, MIN_ROUND_FOR_DONE, LENS_IDS, applyAcceptanceGate, rephraseForUncovered, templateQuestion } from '../src/engine/lenses.ts';
import { GLOSSARY_NOTE, appendGlossary, normalizeHeadings, stripGlossary } from '../src/engine/report.ts';
import { parseNote, serializeNote } from '../src/engine/store.ts';
import { applyEvent, initialState, DEFAULT_AGENTS } from '../web/state.js';
import type { Note } from '../src/engine/types.ts';

const mk = (i: number, lens: string, verdict: Note['verdict'] = 'keep'): Note => ({
  noteId: 'n' + String(i).padStart(3, '0'), title: 't', url: '', by: 'scout-a', round: 1, lens, sourceType: 'primary', published: null, verdict, reason: null, body: '',
});
const notes = (n: number) => Array.from({ length: n }, (_, i) => mk(i + 1, LENS_IDS[i % LENS_IDS.length]));
const report = (n: number) => Array.from({ length: n }, (_, i) => `x [n${String(i + 1).padStart(3, '0')}]`).join(' ');
const gate = (o: Partial<Parameters<typeof applyAcceptanceGate>[0]>) =>
  applyAcceptanceGate({ score: 9, missing: [], round: 2, notes: notes(12), report: report(6), lensesCovered: LENS_IDS, ...o });

test('constants: round 2, 10 usable notes of which 5 keep', () => {
  assert.equal(MIN_ROUND_FOR_DONE, 2);
  assert.equal(MIN_USABLE_NOTES_FOR_DONE, 10);
  assert.equal(MIN_KEPT_NOTES_FOR_DONE, 5);
});

test('gate: passes when every condition holds, and never touches a score below 8', () => {
  assert.deepEqual(gate({}), { score: 9, done: true, missing: [] });
  assert.deepEqual(gate({ score: 6, round: 1, notes: [] }), { score: 6, done: false, missing: [] });
});

test('gate: round 1, too few kept notes, uncovered lens, few lenses, few citations each cap at 7 with a plain reason', () => {
  const r1 = gate({ round: 1 });
  assert.equal(r1.score, 7);
  assert.equal(r1.done, false);
  assert.match(r1.missing[0], /Round 1/);
  const few = gate({ notes: notes(6) });
  assert.ok(few.missing.includes('Only 6 usable notes (keep or weak); need 10'));
  assert.equal(few.score, 7);
  // weak notes count toward the 10, rejected ones do not
  const mixed = [...notes(9), mk(10, 'practice', 'weak'), mk(11, 'risks', 'reject')];
  assert.equal(gate({ notes: mixed }).done, true);
  assert.ok(gate({ notes: [...notes(8), mk(10, 'practice', 'weak'), mk(11, 'risks', 'reject')] }).missing.includes('Only 9 usable notes (keep or weak); need 10'));
  // ... but at least 5 of them must be keep
  const mostlyWeak = [...notes(4), ...Array.from({ length: 8 }, (_, i) => mk(20 + i, LENS_IDS[i % 6], 'weak'))];
  const mw = gate({ notes: mostlyWeak });
  assert.equal(mw.done, false);
  assert.deepEqual(mw.missing, ['Only 4 kept notes; need 5 of them to be keep']);
  // lens coverage counts keep or weak
  const weakForecast = [...Array.from({ length: 11 }, (_, i) => mk(i + 1, ['practice', 'research', 'technology', 'economics', 'risks'][i % 5])), mk(12, 'forecast', 'weak')];
  assert.deepEqual(gate({ notes: weakForecast }), { score: 9, done: true, missing: [] });
  // 12 kept notes but none for forecast
  const noForecast = Array.from({ length: 12 }, (_, i) => mk(i + 1, ['practice', 'research', 'technology', 'economics', 'risks'][i % 5]));
  const nf = gate({ notes: noForecast });
  assert.deepEqual(nf.missing, ['Lens not covered: forecast']);
  assert.equal(nf.done, false);
  assert.equal(gate({ lensesCovered: ['practice'] }).done, false);
  assert.equal(gate({ report: report(3) }).done, false);
  assert.deepEqual(gate({ round: 1, notes: notes(3), score: 9, missing: ['keep me'] }).missing.slice(0, 1), ['keep me']);
});

test('rephraseForUncovered: a repeated question for an uncovered lens is replaced by a differently angled one', () => {
  const prev = [templateQuestion('forecast', 'T'), { text: 'Practice Q', lens: 'practice' }];
  const out = rephraseForUncovered([templateQuestion('forecast', 'T'), { text: 'Practice Q', lens: 'practice' }], prev, ['forecast'], 'T');
  const f = out.find((q) => q.lens === 'forecast')!;
  assert.notEqual(f.text, prev[0].text);
  assert.match(f.text, /named analyst/i);
  assert.equal(out.find((q) => q.lens === 'practice')!.text, 'Practice Q'); // covered lens untouched
  // a lens that got no question at all gets one
  assert.ok(rephraseForUncovered([{ text: 'Practice Q', lens: 'practice' }], prev, ['forecast'], 'T').some((q) => q.lens === 'forecast'));
  // asked the alternative before too: still a new wording
  const again = rephraseForUncovered([f], [f], ['forecast'], 'T')[0];
  assert.notEqual(again.text, f.text);
});

test('rephraseForUncovered: an uncovered lens gets two differently worded questions, the total stays within 8', () => {
  const task = 'T';
  const out = rephraseForUncovered([{ text: 'Practice Q', lens: 'practice' }, { text: 'Risks Q', lens: 'risks' }], [], ['practice', 'forecast'], task);
  assert.equal(out.filter((q) => q.lens === 'practice').length, 2);
  assert.equal(out.filter((q) => q.lens === 'forecast').length, 2);
  assert.equal(out.filter((q) => q.lens === 'risks').length, 1, 'covered lenses are not doubled');
  assert.equal(new Set(out.map((q) => q.text.toLowerCase())).size, out.length, 'no repeated wording');
  // all six lenses uncovered: one question each first, then the cap of 8 stops the second ones
  const all = rephraseForUncovered([], [], [...LENS_IDS], task);
  assert.equal(all.length, 8);
  for (const l of LENS_IDS) assert.ok(all.some((q) => q.lens === l), `${l} keeps at least one question`);
});

test('editor prompts: practice questions name two agencies or people, research questions a named report', async () => {
  const { editorPlanSystem, editorNextSystem, NAMED_RULES } = await import('../src/engine/roles.ts');
  assert.match(NAMED_RULES, /"practice" lens must name at least two specific agencies or people/);
  assert.match(NAMED_RULES, /"research" lens must name at least one specific report, survey or publishing organisation when any lead mentions one/);
  assert.ok(editorPlanSystem().includes(NAMED_RULES) && editorNextSystem().includes(NAMED_RULES));
});

test('glossary: appended last, sorted, one line per term, never duplicated, earlier copy stripped', () => {
  const terms = [
    { term: 'Zebra', explanation: 'An animal.' },
    { term: 'apple', explanation: 'A fruit.\nWith a newline.' },
    { term: 'ZEBRA', explanation: 'dup' },
    { term: '', explanation: 'no term' },
  ];
  const base = '# T\n\n## Recommendation\n\nDo it [n001].\n';
  const once = appendGlossary(base, terms);
  assert.match(once, /\n## Terms explained\n\nExplanations are the model's own and are not sourced\.\n\n\*\*apple\*\* — A fruit\. With a newline\.\n\n\*\*Zebra\*\* — An animal\.\n$/);
  assert.ok(once.includes(GLOSSARY_NOTE));
  const twice = appendGlossary(once, [{ term: 'Only', explanation: 'One.' }]);
  assert.equal(twice.match(/## Terms explained/g)?.length, 1);
  assert.ok(!twice.includes('Zebra') && twice.includes('**Only** — One.'));
  assert.equal(appendGlossary(once, []), stripGlossary(once)); // no terms: no section
  assert.ok(!stripGlossary(once).includes('Terms explained'));
  // a section after the glossary survives
  assert.match(stripGlossary('# T\n\n## Terms explained\n\nold\n\n## Sources\n\n- a [n001]\n'), /## Sources/);
});

test('headings: known titles become ## headings, ordinary prose is left alone', () => {
  const src = 'Report title\n\nRecommendation\n\nDo the simple thing first [n001].\n\nWhat can go wrong:\n\nIt can fail. Details [n002].\n\nThis line is a normal short sentence.\n';
  const out = normalizeHeadings(src);
  assert.match(out, /^## Recommendation$/m);
  assert.match(out, /^## What can go wrong$/m);
  assert.match(out, /^# Report title$/m);
  assert.ok(out.includes('This line is a normal short sentence.') && !/^#+ This line/m.test(out));
});

test('headings: a report with no markdown at all gets # title and ## sections, but never lines with citations, periods or list marks', () => {
  const src = [
    'Hiring plan', '', 'Recommendation', '', 'Start with a small pilot and measure the result over one month [n001].', '',
    'Costs and returns', '', 'The notes give a price of $12 per seat per month and no measured saving [n002].', '',
    '- a list item', '', 'A short claim [n003]', '', 'Ends with a period.', '', 'Some longer paragraph that follows the heading-like lines above and goes on for a while.',
  ].join('\n');
  const out = normalizeHeadings(src);
  assert.match(out, /^# Hiring plan$/m);
  assert.match(out, /^## Recommendation$/m);
  assert.match(out, /^## Costs and returns$/m);
  assert.ok(!/^#+ (- a list|A short claim|Ends with)/m.test(out));
  assert.equal(normalizeHeadings(out), out); // idempotent
  // already structured: untouched
  const ok = '# T\n\n## Recommendation\n\nText one.\n\nShort plain line\n\nMore text that continues here and is long enough to count as a paragraph.\n';
  assert.equal(normalizeHeadings(ok), ok);
});

test('vendorClaim: round-trips through the note file and defaults to absent', () => {
  const base: Note = { ...mk(1, 'economics'), body: 'Facts.' };
  assert.equal(parseNote(serializeNote(base)).vendorClaim, undefined);
  const v = parseNote(serializeNote({ ...base, vendorClaim: true }));
  assert.equal(v.vendorClaim, true);
  assert.ok(!serializeNote(base).includes('vendorClaim'));
});

test('state.js: report.reviewed is stored, bad data is tolerated, old runs without a reader still work', () => {
  assert.ok(DEFAULT_AGENTS.some((a) => a.id === 'reader' && a.name === 'Nora'));
  let s = initialState();
  const old = ['scout-a', 'scout-b', 'skeptic', 'editor', 'judge'].map((id) => ({ id, name: id, role: 'x', color: '#112233' }));
  s = applyEvent(s, { seq: 1, ts: 't', runId: 'r', type: 'run.started', data: { task: 'x', agents: old } });
  assert.equal(s.agents.length, 5);
  assert.equal(s.review, null);
  s = applyEvent(s, { seq: 2, ts: 't', runId: 'r', type: 'report.reviewed', agent: 'reader', data: { round: 1, terms: [{ term: 'API', explanation: 'A way for programs to talk.' }, { term: '' }, 5, null], unclear: ['a hard passage', 7] } });
  assert.deepEqual(s.review, { round: 1, terms: [{ term: 'API', explanation: 'A way for programs to talk.' }], unclear: ['a hard passage'] });
  assert.match(s.feed.at(-1)!.text, /1 term to explain, 1 unclear passage/);
  assert.equal(s.agents.length, 5, 'reviewing does not invent agents');
  s = applyEvent(s, { seq: 3, ts: 't', runId: 'r', type: 'report.reviewed', data: 'garbage' });
  assert.deepEqual(s.review!.terms, []);
  // a reader event on an old log (no reader in run.started) still renders: the agent is added on demand
  s = applyEvent(s, { seq: 4, ts: 't', runId: 'r', type: 'agent.status', agent: 'reader', data: { text: 'Reading' } });
  assert.equal(s.agentStates.reader.status, 'Reading');
  // vendorClaim on note.saved
  s = applyEvent(s, { seq: 5, ts: 't', runId: 'r', type: 'note.saved', agent: 'scout-a', data: { noteId: 'n001', title: 'x', url: '', summary: 's', vendorClaim: true } });
  s = applyEvent(s, { seq: 6, ts: 't', runId: 'r', type: 'note.saved', agent: 'scout-a', data: { noteId: 'n002', title: 'y', url: '', summary: 's' } });
  assert.equal(s.notes.n001.vendorClaim, true);
  assert.equal(s.notes.n002.vendorClaim, false);
});
