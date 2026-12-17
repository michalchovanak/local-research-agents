// Three steps of the round: follow-up questions that build on answers, the moderator for unused notes, and the removal of
// repeated sentences. Pure parts first (settings, validation, duplicate rules, guards), then the loop on the mock provider, then
// the real LLM provider against a fake OpenAI-compatible server. Nothing here touches the network or a real model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-steps-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_FIRST_LOOK = '0'; // these tests count searches and model calls of the rounds themselves; test/firstlook.test.ts covers the first look
process.env.LRA_MOCK_SPEED = '0';
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_MODEL = 'fake-model';
process.env.LRA_EXTRA_SOURCES = 'none';
process.env.LRA_PAGES_PER_QUESTION = '3';
process.env.LRA_QUERIES_PER_QUESTION = '1';
process.env.LRA_LEAD_FOLLOWUPS = '0';

const { LENS_IDS } = await import('../src/engine/lenses.ts');
const { setToolOverrides } = await import('../src/engine/tools.ts');
const fu = await import('../src/engine/followups.ts');
const mod = await import('../src/engine/moderator.ts');
const dd = await import('../src/engine/dedup.ts');
const compose = await import('../src/engine/compose.ts');
const { RunAbort } = await import('../src/engine/abort.ts');
const { parseNote, serializeNote } = await import('../src/engine/store.ts');
const { loadConfigFile, CONFIG_KEYS } = await import('../src/engine/config.ts');
const { createMockProvider } = await import('../src/engine/mock.ts');
import type { Ctx, Note, Provider, Question } from '../src/engine/types.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const note = (i: number, over: Partial<Note> = {}): Note => ({
  noteId: 'n' + String(i).padStart(3, '0'), title: `Note ${i}`, url: `https://s${i}.example/x`, by: 'scout-a', round: 1, lens: 'practice', sourceType: 'primary', published: '2026-01',
  verdict: 'keep', reason: null, body: `Fact ${i}.`, ...over,
});

// ---------- settings ----------

test('LRA_FOLLOWUPS: 0 to 2, default 2, garbage falls back; LRA_MODERATOR: on unless 0/off/false/no; both are lra.config keys', () => {
  assert.equal(fu.followupLimit({}), 2);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: '' }), 2);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: '0' }), 0);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: '1' }), 1);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: '7' }), 2);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: '-3' }), 0);
  assert.equal(fu.followupLimit({ LRA_FOLLOWUPS: 'lots' }), 2);
  assert.equal(mod.moderatorEnabled({}), true);
  assert.equal(mod.moderatorEnabled({ LRA_MODERATOR: '1' }), true);
  for (const off of ['0', 'off', 'False', ' no ']) assert.equal(mod.moderatorEnabled({ LRA_MODERATOR: off }), false, off);
  assert.ok((CONFIG_KEYS as readonly string[]).includes('LRA_FOLLOWUPS') && (CONFIG_KEYS as readonly string[]).includes('LRA_MODERATOR'));
  const env: NodeJS.ProcessEnv = {};
  const f = join(dir, 'test.config');
  // loaded from a file like the other settings; a variable that is already set wins
  import('node:fs').then(({ writeFileSync }) => writeFileSync(f, 'LRA_FOLLOWUPS=1\nLRA_MODERATOR=0\n'));
  return sleep(20).then(() => {
    assert.deepEqual(loadConfigFile(f, env).sort(), ['LRA_FOLLOWUPS', 'LRA_MODERATOR']);
    assert.equal(fu.followupLimit(env), 1);
    assert.equal(mod.moderatorEnabled(env), false);
  });
});

// ---------- follow-up questions: validation, duplicates, limits ----------

test('follow-ups: near-duplicates are found deterministically, topic words of the task do not count, a question with nothing of its own is a repeat', () => {
  const task = 'How do small design studios use AI?';
  const asked = ['Which studies or reports with numbers exist about "How do small design studios use AI?"?', 'What do costs, prices and measured savings look like for this?'];
  // reworded copy of an asked question: rejected
  assert.equal(fu.repeatsQuestion('Which reports or studies with numbers exist on small design studios using AI?', asked, task), true);
  // a different angle that only shares the topic of the run: accepted
  assert.equal(fu.repeatsQuestion('Which named author wrote the survey behind the 41 percent figure, and who funded it?', asked, task), false);
  // one shared generic word is not a repeat
  assert.equal(fu.repeatsQuestion('Which regulators comment on prices charged for client work?', asked, task), false);
  // nothing of its own left after stopwords and task words
  assert.equal(fu.repeatsQuestion('How do small studios use AI?', [], task), true);
  // both sides of the overlap threshold, on plain word sets
  const base = 'alpha beta gamma delta epsilon';
  assert.equal(fu.repeatsQuestion('alpha beta gamma delta zulu', [base]), true, '4 of 5 shared = 0.8');
  assert.equal(fu.repeatsQuestion('alpha beta gamma yankee zulu', [base]), true, '3 of 5 shared = 0.6 is the threshold and counts');
  assert.equal(fu.repeatsQuestion('alpha beta xray yankee zulu', [base]), false, '2 of 5 shared = 0.4');
});

test('follow-ups: validateFollowups accepts arrays and objects, [] is a valid answer, other shapes are not', () => {
  assert.deepEqual(fu.validateFollowups([{ fromNote: 'N001', question: ' Which  paper?  ' }]), [{ fromNoteId: 'n001', question: 'Which paper?' }]);
  assert.deepEqual(fu.validateFollowups({ followups: [{ noteId: 'n002', text: 'Who paid?' }] }), [{ fromNoteId: 'n002', question: 'Who paid?' }]);
  assert.deepEqual(fu.validateFollowups([]), []);
  assert.equal(fu.validateFollowups('no'), null);
  assert.equal(fu.validateFollowups({ x: 1 }), null);
  assert.equal(fu.validateFollowups([{ question: 'no note id' }, 5]), null);
});

test('follow-ups: selectFollowups caps at the limit, checks the note, length, answerability and repeats, and inherits the lens of the note', () => {
  const notes = [note(1, { lens: 'economics' }), note(2, { lens: null }), note(3, { lens: 'risks' })];
  const raw = [
    { fromNoteId: 'n001', question: 'Which published price list shows the Team plan cost per seat?' },
    { fromNoteId: 'n999', question: 'Which court ruled on the data protection complaint?' }, // not one of this scout's notes
    { fromNoteId: 'n002', question: 'Short?' }, // too short
    { fromNoteId: 'n003', question: 'Will the exact price in 2031 be guaranteed by the vendor?' }, // cannot be answered by a search
    { fromNoteId: 'n003', question: 'Which published price list shows the Team plan cost per seat for studios?' }, // repeats the first proposal
    { fromNoteId: 'n002', question: 'Which independent lab tested the rendering speed claimed on the page?' },
    { fromNoteId: 'n003', question: 'Which regulator fined a studio for client data leaks, and when?' },
  ];
  const picks = fu.selectFollowups(raw, { notes, asked: [], task: 'Studios and AI', max: 2, fallbackLens: 'practice' });
  assert.deepEqual(picks.map((p) => [p.fromNoteId, p.lens]), [['n001', 'economics'], ['n002', 'practice']], 'two at most; a note without a lens gives the scout\'s own lens');
  assert.equal(fu.selectFollowups(raw, { notes, asked: [], task: 't', max: 0, fallbackLens: '' }).length, 0);
  assert.equal(fu.selectFollowups(raw, { notes, asked: [], task: 't', max: 9, fallbackLens: '' }).length, 2, 'the engine cap of 2 holds even when a larger limit is passed');
  // a question asked before in the run is not asked again
  const again = fu.selectFollowups([raw[0]], { notes, asked: ['Which published price list shows the Team plan cost per seat?'], task: 't', max: 2, fallbackLens: '' });
  assert.equal(again.length, 0);
});

test('follow-ups: the budget rule needs a quarter of the time left; a context without timeLeft counts as plenty', () => {
  assert.equal(fu.followupBudgetOk({}), true);
  assert.equal(fu.followupBudgetOk({ timeLeft: () => 0.25 }), true);
  assert.equal(fu.followupBudgetOk({ timeLeft: () => 0.24 }), false);
  assert.equal(fu.followupBudgetOk({ timeLeft: () => 0 }), false);
});

function stubCtx(notes: Note[], o: { left?: number } = {}) {
  const asked: { agent: string; question: string; lens: string; fromNoteId: string }[] = [];
  const ctx = {
    task: 'Studios and AI', round: 1, notes: () => notes, checkpoint() {}, status() {}, say() {}, move() {},
    timeLeft: () => o.left ?? 1,
    followupAsked: (agent: string, i: { question: string; lens: string; fromNoteId: string }) => asked.push({ agent, ...i }),
  } as unknown as Ctx;
  return { ctx, asked };
}

test('follow-ups: chaseFollowups asks the model once, researches through scout() with followup:true, and never nests', async () => {
  const mine = [note(1, { lens: 'risks' }), note(2, { lens: 'forecast' }), note(3, { by: 'scout-b' }), note(4, { round: 0 }), note(5, { followupOf: 'n001' })];
  const { ctx, asked } = stubCtx(mine);
  let proposed = 0;
  const researched: { qs: Question[]; opts?: unknown }[] = [];
  const p = {
    async followups(_c: Ctx, agent: string, input: { notes: Note[] }) {
      proposed++;
      assert.equal(agent, 'scout-a');
      assert.deepEqual(input.notes.map((n) => n.noteId), ['n001', 'n002'], 'only this scout\'s notes of this round, no earlier follow-up notes');
      return [{ fromNoteId: 'n001', question: 'Which court ruled on the complaint about studio data leaks?' }, { fromNoteId: 'n002', question: 'Which analyst published the forecast figure for design agencies?' }, { fromNoteId: 'n001', question: 'Which third question is over the limit of two?' }];
    },
    async scout(_c: Ctx, _a: string, qs: Question[], opts?: unknown) { researched.push({ qs, opts }); return 'saved n010'; },
  } as unknown as Provider;
  const list: string[] = ['What is up?'];
  const out = await fu.chaseFollowups(ctx, p, 'scout-a', [{ text: 'x', lens: 'practice' }], list, 2);
  assert.match(out ?? '', /^Follow-ups: saved n010/);
  assert.equal(proposed, 1);
  assert.equal(researched.length, 1, 'one scout call for both follow-ups, and no further proposal for them');
  assert.deepEqual(researched[0].opts, { followup: true });
  assert.deepEqual(researched[0].qs.map((q) => [q.lens, q.followupOf]), [['risks', 'n001'], ['forecast', 'n002']]);
  assert.deepEqual(asked.map((a) => [a.agent, a.fromNoteId]), [['scout-a', 'n001'], ['scout-a', 'n002']]);
  assert.equal(list.length, 3, 'the questions are remembered for the duplicate check of the other scout');
});

test('follow-ups: no call when the limit is 0, no notes were saved, the budget is nearly spent, or the provider cannot; a failing call is not an error', async () => {
  let calls = 0;
  const p = { async followups() { calls++; return [{ fromNoteId: 'n001', question: 'Which court ruled on the complaint about studio data leaks?' }]; }, async scout() { calls += 100; return 's'; } } as unknown as Provider;
  const some = [note(1)];
  assert.equal(await fu.chaseFollowups(stubCtx(some).ctx, p, 'scout-a', [], [], 0), null);
  assert.equal(await fu.chaseFollowups(stubCtx([]).ctx, p, 'scout-a', [], [], 2), null, 'no notes this round, nothing to build on');
  assert.equal(await fu.chaseFollowups(stubCtx([note(1, { by: 'scout-b' })]).ctx, p, 'scout-a', [], [], 2), null);
  assert.equal(await fu.chaseFollowups(stubCtx(some, { left: 0.2 }).ctx, p, 'scout-a', [], [], 2), null, 'budget');
  assert.equal(await fu.chaseFollowups(stubCtx(some).ctx, {} as Provider, 'scout-a', [], [], 2), null, 'a provider without the method');
  assert.equal(calls, 0);
  const failing = { async followups() { throw new Error('model down'); }, async scout() { calls++; return 's'; } } as unknown as Provider;
  assert.equal(await fu.chaseFollowups(stubCtx(some).ctx, failing, 'scout-a', [], [], 2), null);
  const aborting = { async followups() { throw new RunAbort('stopped', 'Stopped by request'); } } as unknown as Provider;
  await assert.rejects(fu.chaseFollowups(stubCtx(some).ctx, aborting, 'scout-a', [], [], 2), RunAbort);
  assert.equal(calls, 0);
});

test('follow-ups: followupOf survives the note file and is ignored when it is not a note id', () => {
  const n = note(7, { followupOf: 'n003' });
  assert.equal(parseNote(serializeNote(n)).followupOf, 'n003');
  assert.equal(parseNote(serializeNote(note(8))).followupOf, undefined);
  assert.equal(parseNote(serializeNote(note(9)).replace('- published', '- followupOf: ../x\n- published')).followupOf, undefined);
});

// ---------- moderator: the uncited set and the validation of the picks ----------

test('moderator: uncitedUsable = usable notes the report text does not cite; rejected and unreviewed notes, Sources and the glossary do not count', () => {
  const notes = [note(1), note(2, { verdict: 'weak' }), note(3, { verdict: 'reject' }), note(4, { verdict: null }), note(5), note(6)];
  const report = '# T\n\n## Recommendation\n\n1. Do it [n001].\n\n## Body\n\nA claim [n002] [N005].\n\n## Sources\n\n- [n006] Note 6 — x — y\n\n## Terms explained\n\nExplained [n003].';
  assert.deepEqual(mod.uncitedUsable(notes, report).map((n) => n.noteId), ['n006']);
  assert.deepEqual(mod.uncitedUsable(notes, '').map((n) => n.noteId), ['n001', 'n002', 'n005', 'n006']);
  assert.deepEqual(mod.uncitedUsable([], report), []);
});

test('moderator: validateModeration accepts {picks, later} or a bare array of picks; a skeptic review or other shape is no pick', () => {
  const ok = mod.validateModeration({ picks: [{ noteId: 'N007', kind: 'Contradiction', section: 'What is new', reason: ' says  otherwise ' }], later: [{ noteId: 'n008', reason: 'maybe' }, 'n009'] });
  assert.deepEqual(ok, { picks: [{ noteId: 'n007', section: 'What is new', heading: '', kind: 'contradiction', reason: 'says otherwise' }], later: [{ noteId: 'n008', reason: 'maybe' }, { noteId: 'n009', reason: '' }] });
  assert.deepEqual(mod.validateModeration([]), { picks: [], later: [] });
  assert.deepEqual(mod.validateModeration([{ id: 'n001', onTopic: true, duplicateOf: null, reason: 'fine' }]), { picks: [], later: [] }, 'a review of a note is not a pick');
  assert.equal(mod.validateModeration('nothing'), null);
  assert.equal(mod.validateModeration({ other: 1 }), null);
});

test('moderator: validatePicks keeps only ids of the uncited set, once each, at most 3; sections must exist, new ones need room', () => {
  const uncited = [note(10, { lens: 'risks' }), note(11, { lens: 'economics' }), note(12), note(13), note(14)];
  const raw = {
    picks: [
      { noteId: 'n010', section: 'what can go wrong', kind: 'fact', reason: 'new figure' }, // heading matched without case
      { noteId: 'n001', section: 'What can go wrong', reason: 'cited already, not in the uncited set' },
      { noteId: 'n099', section: 'What can go wrong', reason: 'made up' },
      { noteId: 'n010', section: 'What can go wrong', reason: 'twice' },
      { noteId: 'n011', section: 'Recommendation', kind: 'weird', reason: 'never the recommendation' }, // becomes a new section from the lens
      { noteId: 'n012', section: 'new', heading: 'Odd one out', kind: 'consequence', reason: 'a consequence' },
      { noteId: 'n013', section: 'What we could not find out', reason: 'not there either' },
    ],
    later: [{ noteId: 'n010', reason: 'picked already' }, { noteId: 'n014', reason: 'later' }, { noteId: 'n001', reason: 'cited' }],
  };
  const v = mod.validatePicks(raw, { uncited, headings: ['Recommendation', 'What can go wrong', 'What we could not find out'], newRoom: 2 });
  assert.deepEqual(v.picks.map((p) => [p.noteId, p.section, p.isNew, p.kind]), [['n010', 'What can go wrong', false, 'fact'], ['n011', 'What it costs and returns', true, 'fact'], ['n012', 'Odd one out', true, 'consequence']]);
  assert.equal(v.picks.length, 3, 'three picks at most');
  assert.deepEqual(v.later, [{ noteId: 'n014', reason: 'later' }]);
  // no room for a new section: the section that shares the note's lens, else homeless
  const none = mod.validatePicks({ picks: [{ noteId: 'n010', section: 'new', reason: 'r' }, { noteId: 'n012', section: 'new', reason: 'r' }], later: [] }, { uncited, headings: ['What can go wrong'], newRoom: 0, lensHome: (n) => (n.lens === 'risks' ? 'What can go wrong' : null) });
  assert.deepEqual(none.picks.map((p) => [p.noteId, p.section, p.isNew]), [['n010', 'What can go wrong', false]]);
  assert.deepEqual(none.homeless.map((p) => p.noteId), ['n012']);
  assert.deepEqual(mod.validatePicks(null, { uncited, headings: [], newRoom: 1 }), { picks: [], later: [], homeless: [] });
});

test('moderator: the model sees the newest uncited notes first, at most 15', () => {
  const notes = Array.from({ length: 20 }, (_, i) => note(i + 1, { round: i < 10 ? 1 : 2 }));
  const listed = mod.listedNotes(notes);
  assert.equal(listed.length, 15);
  assert.equal(listed[0].noteId, 'n020');
  assert.ok(listed.every((n) => n.round === 2 || Number(n.noteId.slice(1)) > 5));
});

// ---------- repeated sentences: the rule, its guards, the doc pass ----------

const S = (t: string) => dd.analyse(t);
const LONG = 'Studios say language models speed up first drafts of client work in most projects [n001].';

test('dedup: a later sentence repeats an earlier one when its citations are a subset and its content words are covered; both sides of every limit', () => {
  const same = S(LONG);
  assert.equal(dd.repeats(S('In most projects, language models speed up the first drafts of client work, say studios [n001].'), same), true, 'reworded copy');
  assert.equal(dd.repeats(S(LONG), same), true);
  // citations: a subset repeats, a new citation or no citation does not
  assert.equal(dd.repeats(S(LONG.replace('[n001]', '[n001] [n002]')), same), false, 'cites a note the earlier one does not');
  assert.equal(dd.repeats(S(LONG.replace('[n001]', '')), same), false, 'no citation at all');
  assert.equal(dd.repeats(S(LONG), S(LONG.replace('[n001]', '[n001] [n002]'))), true, 'subset of a longer citation list');
  // overlap: 6 of 7 content words is still a repeat, a sentence with 3 new words is not
  assert.equal(dd.repeats(S('Studios say language models speed first drafts of client work faster [n001].'), same), true);
  assert.equal(dd.repeats(S('Studios say language models speed up first drafts, and invoices cost agencies much more [n001].'), same), false);
  // numbers must be in the earlier sentence; negation must agree
  assert.equal(dd.repeats(S('Studios say language models speed up first drafts of client work in 80% of projects [n001].'), same), false);
  assert.equal(dd.repeats(S('Studios say language models do not speed up first drafts of client work in most projects [n001].'), same), false);
  // too short to call a repeat
  assert.equal(dd.repeats(S('It costs 12 EUR per seat [n001].'), S('It costs 12 EUR per seat [n001].')), false);
  assert.ok(dd.DEDUP_COVER === 0.85 && dd.DEDUP_MIN_WORDS === 6);
});

const text = (...lines: string[]) => lines.join('\n');

test('dedup: dedupSections removes the later copy only, keeps the first, citations and spacing intact', () => {
  const out = dd.dedupSections([
    { heading: 'A', text: text(`Intro sentence about the studios here [n002]. ${LONG}`) },
    { heading: 'B', text: text(`${LONG} Another fact only B has, with a long enough tail to read well [n003].`, '', 'A second paragraph stays [n004].') },
    { heading: 'C', text: text(`${LONG}`, '', 'Only the paragraph above is a repeat, this one is new and cites [n005].') },
  ]);
  assert.equal(out[0].removed, 0);
  assert.equal(out[0].text, `Intro sentence about the studios here [n002]. ${LONG}`);
  assert.equal(out[1].removed, 1);
  assert.equal(out[1].text, text('Another fact only B has, with a long enough tail to read well [n003].', '', 'A second paragraph stays [n004].'));
  assert.equal(out[2].removed, 1, 'a whole paragraph line may go');
  assert.equal(out[2].text, 'Only the paragraph above is a repeat, this one is new and cites [n005].');
});

test('dedup: guards - a list item keeps at least one sentence, a lead-in stays, a section is never emptied, headings, tables and code are not touched', () => {
  const first = { heading: 'A', text: `${LONG} Another fact for the first section stays here [n002].` };
  // a list item that is one repeated sentence stays; one of two sentences goes
  const list = dd.dedupSections([first, { heading: 'B', text: text('Findings:', '', `- ${LONG}`, `- ${LONG} A new point for the list item [n004].`, '- Plain item [n005].') }]);
  assert.equal(list[1].removed, 1);
  assert.equal(list[1].text, text('Findings:', '', `- ${LONG}`, '- A new point for the list item [n004].', '- Plain item [n005].'));
  // a lead-in that ends with a colon is never dropped, even when it repeats
  const lead = dd.dedupSections([{ heading: 'A', text: 'The same studios say language models speed up first drafts of client work in most projects: [n001]' }, { heading: 'B', text: text('The same studios say language models speed up first drafts of client work in most projects: [n001]', '', '- one [n009]') }]);
  assert.equal(lead[1].removed, 0);
  // a section that consists only of repeats keeps them
  const only = dd.dedupSections([first, { heading: 'B', text: LONG }]);
  assert.equal(only[1].removed, 0);
  assert.equal(only[1].text, LONG);
  // headings, tables and code fences are not prose
  const odd = dd.dedupSections([first, { heading: 'B', text: text('### ' + LONG, '| ' + LONG + ' |', '```', LONG, '```', 'A plain closing line stays here [n006].') }]);
  assert.equal(odd[1].removed, 0);
  // numbered items are never dropped whole, so the numbering stays
  const num = dd.dedupSections([first, { heading: 'B', text: text(`1. ${LONG}`, '2. A real second step [n007].') }]);
  assert.equal(num[1].text, text(`1. ${LONG}`, '2. A real second step [n007].'));
});

function docOf(texts: [string, string][], rec = 'Recommendation text that restates a fact. ' + LONG): compose.Doc {
  return {
    title: 'T',
    recommendation: { heading: 'Recommendation', noteIds: [], text: rec, source: 'llm', key: null },
    sections: [...texts.map(([heading, t], i): compose.DocSection => ({ heading, noteIds: [`n00${i + 1}`], text: t, source: 'llm', key: `k${i}` })), { heading: compose.NOT_FOUND_HEADING, noteIds: [], text: `${LONG} Not found text.`, source: 'static', key: null }],
  };
}

test('dedup: dedupDoc leaves the Recommendation and "What we could not find out" alone, starts from the written text, and is repeatable', () => {
  const doc = docOf([['One', `${LONG} Own fact of one with enough words to count here [n002].`], ['Two', `${LONG} Own fact of two with enough words to count here [n003].`]]);
  const r = compose.dedupDoc(doc);
  assert.deepEqual(r, { removed: 1, sections: [{ heading: 'Two', removed: 1 }] });
  assert.equal(doc.sections[1].text, 'Own fact of two with enough words to count here [n003].');
  assert.equal(doc.sections[1].full, `${LONG} Own fact of two with enough words to count here [n003].`);
  assert.ok(doc.recommendation.text.includes(LONG), 'the recommendation may restate');
  assert.ok(doc.sections[2].text.includes(LONG), 'what we could not find out is not touched');
  assert.deepEqual(compose.dedupDoc(doc), r, 'running it again changes nothing');
  // the earlier copy goes away (a rewrite of section One): the later sentence comes back, nothing was lost for good
  doc.sections[0].text = 'A fully rewritten first section with different content words entirely [n002].';
  assert.equal(compose.dedupDoc(doc).removed, 0);
  assert.ok(doc.sections[1].text.startsWith(LONG), 'not resurrected from a cache, simply kept again');
  assert.equal(doc.sections[1].full, undefined);
});

test('dedup: a revision keeps the count of what was removed before it; the cache entry is never given the removed text back', async () => {
  const doc = docOf([['One', `${LONG} Own fact of one with enough words to count here [n002].`], ['Two', `${LONG} Own fact of two with enough words to count here [n003].`]]);
  compose.dedupDoc(doc);
  const cache = { version: 1 as const, sections: { k1: { heading: 'Two', noteIds: ['n002'], round: 1, text: doc.sections[1].full! } } };
  const notes = [note(2), note(3)];
  const env = {
    ctx: { checkpoint() {}, status() {} } as unknown as Ctx,
    p: { async reviseSection(_c: Ctx, i: { text: string }) { return i.text.replace('Own fact', 'Plain fact') + ' [n003]'; } } as unknown as Provider,
    round: 1, cache, saveCache() {},
  };
  const revised = await compose.reviseSections(env, doc, ['"Own fact of two with enough words"'], notes);
  assert.deepEqual(revised, ['Two']);
  assert.ok(!doc.sections[1].text.includes('Studios say language models'));
  assert.equal(doc.sections[1].full, undefined, 'the pass starts again from the revised text');
  assert.equal(compose.dedupDoc(doc).removed, 1, 'still counted: one sentence was taken out of this section');
  assert.ok(!Object.values(cache.sections).some((e) => e.text.includes('Studios say language models') && e.round !== 1), 'a revision does not write the removed sentence back into the cache');
});

// ---------- the loop ----------

import { startServer } from '../src/server.ts';
let server: http.Server;
let base = '';

interface Ev { seq: number; type: string; agent?: string; data: Record<string, any> }

/** the fake model: scripted per test through `cfg` */
interface Cfg {
  /** reply to the follow-up call, given the ids of the scout's notes */
  follow?: (ids: string[], asked: string) => unknown;
  /** reply to the moderator's call, given the uncited ids the model was shown and the section headings */
  drawer?: (ids: string[], headings: string[]) => unknown | 'fail' | 'garbage';
  /** text of a section; `own` = the section's note ids, `hints` = ids the moderator added, `all` = every id of the run */
  section?: (own: string[], hints: string[], all: string[]) => string;
  rounds?: number;
}
let cfg: Cfg = {};
let requests: { system: string; user: string }[] = [];
const count = (needle: string) => requests.filter((r) => r.system.includes(needle)).length;

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const json = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return json({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: { content: string | null }[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    requests.push({ system, user });
    const reply = (content: string) => json({ choices: [{ message: { role: 'assistant', content } }] });
    const lens = /(?:Question \[|found for: \[)(\w+)\]/.exec(user)?.[1] ?? LENS_IDS.find((l) => user.includes(`[${l}]`)) ?? 'research';
    const planned = LENS_IDS.map((l) => ({ lens: l, question: `Which agencies publish ${l} adoption figures for language models in design?` }));
    if (system.includes('Role: editor. Split') || system.includes('Role: editor. Next round')) return reply(JSON.stringify(planned));
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      const host = new URL(url).hostname;
      return reply(JSON.stringify({ relevant: true, title: `${host} survey: ${host.length * 7} percent of studios`, summary: 'The page states that 40 percent of studios use language models and names the survey, the publisher and the year of the survey in detail.', lens, sourceType: 'primary', leads: [] }));
    }
    if (system.includes('Follow-up questions')) {
      const ids = [...user.matchAll(/^- (n\d{3}) \[/gm)].map((m) => m[1]);
      return reply(JSON.stringify(cfg.follow ? cfg.follow(ids, user) : []));
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) return reply(JSON.stringify({ queries: [`${lens} alpha`] }));
      if (user.includes('Candidate pages:')) return reply(JSON.stringify({ pick: [1, 2, 3] }));
      return reply('Found things.');
    }
    if (system.includes('What did we leave in the drawer')) {
      const ids = [...(user.split('Usable notes the report does not cite:')[1] ?? '').matchAll(/^\[(n\d{3})\]/gm)].map((m) => m[1]);
      const headings = [...user.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      const out = cfg.drawer ? cfg.drawer(ids, headings) : { picks: [], later: [] };
      if (out === 'fail') {
        res.writeHead(500);
        return void res.end('boom');
      }
      return reply(out === 'garbage' ? 'I have no idea what you want from me.' : JSON.stringify(out));
    }
    if (system.includes('Role: skeptic')) return reply('[]');
    if (system.includes('Role: editor. Outline')) {
      const byLens = new Map<string, string[]>();
      for (const m of user.matchAll(/^- (n\d{3}) \[(\w+);/gm)) byLens.set(m[2], [...(byLens.get(m[2]) ?? []), m[1]]);
      return reply(JSON.stringify({ title: 'T', sections: LENS_IDS.filter((l) => byLens.has(l)).map((l) => ({ heading: `H-${l}`, noteIds: byLens.get(l) })) }));
    }
    if (system.includes('Role: editor. Section')) {
      const listing = user.split('Notes for this section')[1] ?? '';
      const own = [...listing.matchAll(/^\[(n\d{3})\]/gm)].map((m) => m[1]);
      const hints = [...user.matchAll(/^- (n\d{3}) \((?:fact|contradiction|consequence)\)/gm)].map((m) => m[1]);
      return reply(cfg.section ? cfg.section(own, hints, []) : `Claim [${own[0]}] is stated.${hints.map((h) => ` Extra point [${h}].`).join('')}`);
    }
    if (system.includes('Role: editor. Recommendation')) return reply('1. Do it [n001].');
    if (system.includes('Role: judge')) return reply('{"score": 3, "missing": []}');
    if (system.includes('Role: reader') || system.includes('plain-language reader')) return reply('{"terms": [], "unclear": []}');
    reply('?');
  });
});

before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  setToolOverrides();
  server.closeAllConnections();
  server.close();
  fake.closeAllConnections();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

function install(): void {
  requests = [];
  setToolOverrides({
    webSearch: async (query) => {
      const l = /^(\w+) alpha$/.exec(query)?.[1];
      if (!l) return [];
      return [`https://shared.example/page`, ...Array.from({ length: 6 }, (_, i) => `https://${l}-${i + 1}.example/p`)].map((url, i) => ({ title: `Result ${i + 1}`, url, snippet: 'snippet' }));
    },
    fetchPage: async (url) => ({ url, title: 'T', text: 'Some page text. '.repeat(40) }),
  });
}
async function runFake(o: { parallel?: string; rounds?: number; env?: Record<string, string>; c?: Cfg } = {}) {
  install();
  cfg = o.c ?? {};
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ LRA_PARALLEL: o.parallel ?? '2', ...(o.env ?? {}) })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'How do studios use AI?', maxRounds: o.rounds ?? 1 }) })).json();
    return await collect(created.id);
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}
async function collect(id: string) {
  const end = Date.now() + 30000;
  let run: any;
  while (Date.now() < end) {
    run = await (await fetch(`${base}/api/runs/${id}`)).json();
    if (run.status === 'finished') break;
    await sleep(15);
  }
  assert.equal(run.status, 'finished', 'the run finished in time');
  const events = (await (await fetch(`${base}/api/runs/${id}/events`)).json()) as Ev[];
  const notes = (await (await fetch(`${base}/api/runs/${id}/notes`)).json()) as (Note & { followupOf?: string })[];
  const report = await (await fetch(`${base}/api/runs/${id}/report`)).text();
  return { id, run, events, notes, report };
}
const ofType = (events: Ev[], t: string) => events.filter((e) => e.type === t);
const cites = (report: string) => new Set([...report.replace(/## Sources[\s\S]*$/, '').matchAll(/\[(n\d{3})\]/g)].map((m) => m[1]));

// every question is built from words of its own, so the duplicate check never sees one scout's question as a copy of another
const WORDS = ['pricing tiers', 'licence terms', 'gpu hardware', 'staff training', 'client privacy', 'hiring plans', 'invoice billing', 'cyber security', 'copyright claims', 'energy costs', 'render farms', 'font licensing'];
let wordNo = 0;
const NOTE_FOLLOW = (ids: string[]) =>
  [ids[0], ids[1] ?? ids[0], ids[2] ?? ids[0]].map((id) => ({ fromNote: id, question: `Which analyst measured ${WORDS[wordNo++ % WORDS.length]} for studios after ${id}?` }));

for (const parallel of ['2', '1']) {
  test(`follow-ups (LRA_PARALLEL=${parallel}): at most 2 per scout, validated, traced to the note that raised them, lens inherited, one level deep`, async () => {
    const o = await runFake({
      parallel,
      c: {
        follow: (ids) => [
          ...NOTE_FOLLOW(ids),
          { fromNote: 'n999', question: 'Which court ruled on the complaint of a studio about an unknown note?' }, // not this scout's note
        ],
      },
    });
    assert.equal(o.run.reason, 'max_rounds');
    const asked = ofType(o.events, 'followup.asked');
    for (const a of ['scout-a', 'scout-b']) assert.equal(asked.filter((e) => e.agent === a).length, 2, `${a}: the third proposal is over the cap`);
    assert.equal(asked.length, 4);
    assert.equal(count('Follow-up questions'), 2, 'one proposal call per scout; the follow-up questions propose nothing themselves');
    for (const e of asked) {
      assert.equal(e.data.round, 1);
      const from = o.notes.find((n) => n.noteId === e.data.fromNoteId)!;
      assert.equal(from.by, e.agent, 'raised by a note of the same scout');
      assert.equal(from.followupOf, undefined, 'never chained');
      assert.equal(e.data.lens, from.lens, 'the lens of the note');
      assert.ok(String(e.data.question).length > 15);
    }
    // the notes saved for follow-ups are traceable, on the event and in the note
    const chased = o.notes.filter((n) => n.followupOf);
    assert.ok(chased.length >= 2, `notes from follow-ups: ${chased.length}`);
    for (const n of chased) {
      assert.ok(asked.some((e) => e.data.fromNoteId === n.followupOf && e.agent === n.by), 'a followup.asked event of the same scout names the note');
      assert.equal(n.round, 1);
    }
    const savedEv = ofType(o.events, 'note.saved').filter((e) => e.data.followupOf);
    assert.deepEqual(savedEv.map((e) => e.data.noteId).sort(), chased.map((n) => n.noteId).sort());
    // the questions are announced before their research starts, after the scout's main questions
    for (const a of asked) {
      const firstNote = o.events.findIndex((e) => e.type === 'note.saved' && e.data.followupOf === a.data.fromNoteId);
      assert.ok(firstNote < 0 || o.events.indexOf(a) < firstNote);
    }
    assert.ok(o.events.findIndex((e) => e.type === 'followup.asked') < o.events.findIndex((e) => e.type === 'note.reviewed'), 'all research is done before the skeptic reviews');
    // note ids stay unique and gap-free
    assert.deepEqual(o.notes.map((n) => n.noteId), o.notes.map((_, i) => 'n' + String(i + 1).padStart(3, '0')));
  });
}

test('follow-ups: a question that repeats one already asked is rejected by the engine, whatever the model says', async () => {
  const o = await runFake({
    c: {
      follow: (ids) => [
        { fromNote: ids[0], question: 'Which agencies publish practice adoption figures for language models in design? Please.' }, // a planned question with a word added
        { fromNote: ids[0], question: `Which named author wrote the survey behind ${ids[0]}, and who paid for it?` },
      ],
    },
  });
  const asked = ofType(o.events, 'followup.asked');
  assert.ok(asked.length >= 1 && asked.every((e) => !/Please/.test(e.data.question)));
  // both scouts propose the same wording (only the note id differs in the text): the second scout's copy is a repeat of the first one's
  assert.equal(asked.filter((e) => e.agent === 'scout-a').length + asked.filter((e) => e.agent === 'scout-b').length, asked.length);
});

test('follow-ups: LRA_FOLLOWUPS=0 turns the step off completely (no proposal call, no events, no traced notes)', async () => {
  const o = await runFake({ env: { LRA_FOLLOWUPS: '0' }, c: { follow: NOTE_FOLLOW } });
  assert.equal(count('Follow-up questions'), 0);
  assert.equal(ofType(o.events, 'followup.asked').length, 0);
  assert.ok(o.notes.every((n) => !n.followupOf));
  const one = await runFake({ env: { LRA_FOLLOWUPS: '1' }, c: { follow: NOTE_FOLLOW } });
  assert.equal(ofType(one.events, 'followup.asked').length, 2, 'one per scout');
});

test('follow-ups: an unusable reply from the model means no follow-ups and the round goes on', async () => {
  const o = await runFake({ c: { follow: () => 'not a list' } });
  assert.equal(o.run.reason, 'max_rounds');
  assert.equal(ofType(o.events, 'followup.asked').length, 0);
  assert.ok(o.notes.length > 6);
});

const ONLY_FIRST = (own: string[], hints: string[]) => `Claim [${own[0]}] is stated.${hints.map((h) => ` Extra point [${h}].`).join('')}`;

test('moderator: picks are validated, the editor rewrites only those sections, the picked notes end up cited, the rest become open threads', async () => {
  const o = await runFake({
    rounds: 2,
    c: {
      section: ONLY_FIRST,
      drawer: (ids, headings) => ({
        picks: [
          { noteId: ids[0], kind: 'fact', section: headings[0], reason: 'a figure the section lacks' },
          { noteId: ids[1], kind: 'contradiction', section: 'new', heading: 'Where sources disagree', reason: 'a different figure than the report' },
          { noteId: 'n999', kind: 'fact', section: headings[0], reason: 'made up' },
        ],
        later: [{ noteId: ids[2], reason: 'needs a second source' }],
      }),
    },
  });
  const un = ofType(o.events, 'notes.unused');
  assert.equal(un.length, 2, 'one per round');
  const first = un[0];
  assert.equal(first.agent, 'skeptic');
  assert.ok(first.data.uncited > 2);
  assert.equal(first.data.picked.length, 2, 'the made-up id was dropped');
  assert.equal(first.data.placed, 2);
  assert.deepEqual(first.data.picked.map((p: any) => [p.kind, p.isNew, p.placed]), [['fact', false, true], ['contradiction', true, true]]);
  assert.equal(first.data.picked[1].section, 'Where sources disagree');
  assert.equal(first.data.round, 1);
  // really cited in the report of that round (the final report is the last round's: check the event order, then the text)
  const secEvents = o.events.filter((e) => e.type === 'report.section' && e.data.moderator && e.data.round === 1);
  assert.equal(secEvents.length, 2, 'only the two target sections were rewritten');
  assert.ok(o.events.indexOf(first) > o.events.indexOf(secEvents[1]) && o.events.indexOf(first) < o.events.findIndex((e) => e.type === 'report.updated'), 'before the draft is saved and read');
  assert.ok(o.report.includes('## Where sources disagree'));
  assert.ok(o.report.indexOf('## Where sources disagree') < o.report.indexOf('## What we could not find out'), 'a new section goes before "What we could not find out"');
  assert.match(o.report, /^## Recommendation$/m);
  const secCount = (o.report.match(/^## /gm) ?? []).length;
  assert.ok(secCount <= compose.MAX_SECTIONS + 2 + 1, `sections ${secCount}`); // + Sources + Terms (the report has no glossary here)
  for (const p of un[1].data.picked) assert.ok(cites(o.report).has(p.noteId), `${p.noteId} is cited in the final report`);
  // the moderator spoke at the table, as the skeptic
  const said = o.events.filter((e) => e.type === 'agent.said' && e.agent === 'skeptic' && /left \d+ usable note/.test(e.data.text));
  assert.equal(said.length, 2);
  // open threads go to the next round's planning
  const next = requests.find((r) => r.system.includes('Role: editor. Next round'))!;
  assert.match(next.user, /Open threads/);
  assert.match(next.user, /needs a second source/);
  // 1 moderator call + at most 3 section rewrites per round
  assert.equal(count('What did we leave in the drawer'), 2);
});

test('moderator: the picked note is in the final report text (one round)', async () => {
  let target = '';
  const o = await runFake({ c: { section: ONLY_FIRST, drawer: (ids, headings) => ((target = ids[0]), { picks: [{ noteId: ids[0], kind: 'fact', section: headings[0], reason: 'new fact' }], later: [] }) } });
  assert.ok(target);
  assert.ok(cites(o.report).has(target), `${target} is cited`);
  assert.equal(ofType(o.events, 'notes.unused')[0].data.placed, 1);
});

test('moderator: a section rewrite that does not cite the picked note leaves the section as it was and the note becomes an open thread', async () => {
  const o = await runFake({
    rounds: 2,
    c: {
      section: (own, hints) => (hints.length ? `Claim [${own[0]}] is stated again and the extra note is ignored.` : `Claim [${own[0]}] is stated.`),
      drawer: (ids, headings) => ({ picks: [{ noteId: ids[0], kind: 'fact', section: headings[0], reason: 'a figure' }], later: [] }),
    },
  });
  assert.equal(o.run.reason, 'max_rounds');
  const un = ofType(o.events, 'notes.unused')[0];
  assert.equal(un.data.placed, 0);
  assert.equal(un.data.picked[0].placed, false);
  assert.ok(!cites(o.report).has(un.data.picked[0].noteId), 'the picked note is not in the report');
  const next = requests.find((r) => r.system.includes('Role: editor. Next round'))!;
  assert.match(next.user, new RegExp(`\\(${un.data.picked[0].noteId}\\) was left out of the report`));
});

test('moderator: a failing or unusable call never fails the round; the draft goes on as it was', async () => {
  for (const how of ['fail', 'garbage'] as const) {
    const o = await runFake({ rounds: 2, c: { section: ONLY_FIRST, drawer: () => how } });
    assert.equal(o.run.reason, 'max_rounds', how);
    const un = ofType(o.events, 'notes.unused');
    assert.equal(un.length, 2, how);
    assert.ok(un.every((e) => e.data.failed === true && e.data.picked.length === 0 && e.data.placed === 0), how);
    assert.equal(ofType(o.events, 'judge.verdict').length, 2, 'the judge still ran');
    assert.ok(o.events.some((e) => e.type === 'agent.said' && e.agent === 'skeptic' && /could not go through the drawer/.test(e.data.text)));
    assert.match(o.report, /^## Recommendation$/m);
  }
});

test('moderator: LRA_MODERATOR=0 skips the step; nothing uncited skips it too (no call, no event)', async () => {
  const off = await runFake({ env: { LRA_MODERATOR: '0' }, c: { section: ONLY_FIRST, drawer: () => ({ picks: [], later: [] }) } });
  assert.equal(count('What did we leave in the drawer'), 0);
  assert.equal(ofType(off.events, 'notes.unused').length, 0);
  const all = await runFake({ c: { section: (own) => own.map((id) => `Claim [${id}] is stated.`).join(' '), drawer: () => ({ picks: [], later: [] }) } });
  assert.equal(count('What did we leave in the drawer'), 0, 'every usable note is cited');
  assert.equal(ofType(all.events, 'notes.unused').length, 0);
  assert.equal(all.run.reason, 'max_rounds');
});

test('moderator: when the model picks nothing the skeptic says so and the report is unchanged', async () => {
  const o = await runFake({ c: { section: ONLY_FIRST, drawer: () => ({ picks: [], later: [] }) } });
  const un = ofType(o.events, 'notes.unused')[0];
  assert.deepEqual([un.data.picked.length, un.data.placed], [0, 0]);
  assert.ok(o.events.some((e) => e.type === 'agent.said' && e.agent === 'skeptic' && /None of them adds enough/.test(e.data.text)));
  assert.equal(o.events.filter((e) => e.type === 'report.section' && e.data.moderator).length, 0);
});

const SHARED = 'Language models are now used by most studios for first drafts of client work in many projects';

test('dedup in the loop: a planted repeated sentence is removed from the later sections, the first one stays, the event says how many', async () => {
  const o = await runFake({
    c: { section: (own) => `${SHARED} [n001]. Own claim [${own[0]}] is stated for this section only.` },
  });
  assert.equal(o.report.split(SHARED).length - 1, 1, 'once in the report');
  const ev = ofType(o.events, 'report.deduped');
  assert.ok(ev.length >= 1);
  assert.equal(ev[0].data.round, 1);
  assert.equal(ev[0].data.stage, 'draft');
  assert.ok(ev[0].data.removed >= 3);
  assert.equal(ev[0].data.sections.reduce((a: number, s: any) => a + s.removed, 0), ev[0].data.removed);
  assert.ok(ev[0].data.sections.every((s: any) => s.heading !== 'Recommendation' && s.heading !== 'What we could not find out'));
  // every section still has its own claim and its citation; the section cache holds the text as written (the pass never writes into it)
  for (const m of o.report.matchAll(/Own claim \[(n\d{3})\] is stated/g)) assert.ok(m[1]);
  const cache = JSON.parse(readFileSync(join(dir, o.id, 'sections.json'), 'utf8')) as { sections: Record<string, { text: string }> };
  assert.ok(Object.values(cache.sections).every((s) => s.text.includes(SHARED)), 'the cache is not rewritten by the pass');
  // report.updated comes after report.deduped in the same round
  assert.ok(o.events.indexOf(ev[0]) < o.events.findIndex((e) => e.type === 'report.updated'));
});

test('dedup in the loop: two rounds do not rewrite sections endlessly (unchanged sections come from the cache and are shortened again the same way)', async () => {
  const o = await runFake({ rounds: 2, env: { LRA_FOLLOWUPS: '0', LRA_MODERATOR: '0' }, c: { section: (own) => `${SHARED} [n001]. Own claim [${own[0]}] is stated for this section only.` } });
  assert.equal(o.run.reason, 'max_rounds');
  assert.equal(o.report.split(SHARED).length - 1, 1);
  assert.ok(ofType(o.events, 'report.deduped').length >= 2, 'once per round');
  const writes = count('Role: editor. Section');
  const sections = ofType(o.events, 'report.section').filter((e) => !e.data.cached && e.data.heading !== 'Recommendation' && e.data.noteIds.length).length;
  assert.equal(writes, sections, 'every written section is one call; none was rewritten because of the pass');
});

// ---------- the mock provider shows all three ----------

async function mockRun(env: Record<string, string> = {}, rounds = 2, parallel = '2') {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ LRA_PARALLEL: parallel, ...env })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'How do small studios use AI?', maxRounds: rounds, mock: true }) })).json();
    return await collect(created.id);
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

for (const parallel of ['2', '1']) {
  test(`mock provider (LRA_PARALLEL=${parallel}): follow-ups, the moderator and the repeated-sentence pass are visible and deterministic`, async () => {
    const a = await mockRun({}, 2, parallel);
    const b = await mockRun({}, 2, parallel);
    const shape = (o: Awaited<ReturnType<typeof collect>>) => o.events.filter((e) => ['followup.asked', 'notes.unused', 'report.deduped'].includes(e.type)).map((e) => [e.type, e.agent, JSON.stringify(e.data)]);
    assert.deepEqual(shape(a), shape(b), 'the same run twice gives the same events');
    for (const r of [1, 2]) {
      for (const agent of ['scout-a', 'scout-b']) {
        const n = ofType(a.events, 'followup.asked').filter((e) => e.data.round === r && e.agent === agent).length;
        assert.ok(n >= 1 && n <= 2, `${agent} round ${r}: ${n}`);
      }
    }
    assert.ok(a.notes.some((n) => n.followupOf));
    const un = ofType(a.events, 'notes.unused');
    assert.equal(un.length, 2);
    assert.ok(un.every((e) => e.data.placed === e.data.picked.length && e.data.picked.length >= 1), JSON.stringify(un.map((e) => e.data)));
    const finalCites = cites(a.report);
    for (const p of un[1].data.picked) assert.ok(finalCites.has(p.noteId), `${p.noteId} is in the final report`);
    assert.ok(un[1].data.picked.some((p: any) => p.kind === 'contradiction'));
    assert.match(a.report, /The sources disagree here/);
    assert.ok(ofType(a.events, 'report.deduped').length >= 1);
    assert.equal(a.run.reason, 'max_rounds');
  });
}

test('mock provider: both settings switch their step off', async () => {
  const off = await mockRun({ LRA_FOLLOWUPS: '0', LRA_MODERATOR: '0' }, 1);
  assert.equal(ofType(off.events, 'followup.asked').length, 0);
  assert.equal(ofType(off.events, 'notes.unused').length, 0);
  assert.ok(off.notes.every((n) => !n.followupOf));
  assert.ok(ofType(off.events, 'report.deduped').length >= 1, 'the repeated-sentence pass has no setting: it is always on');
});

test('the mock provider implements every new method', async () => {
  const p = createMockProvider();
  assert.equal(typeof p.followups, 'function');
  assert.equal(typeof p.moderate, 'function');
});
