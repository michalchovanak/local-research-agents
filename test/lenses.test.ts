// Pure-function tests for the steering helpers: lens coverage, unanswerable items, titles, dates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LENS_IDS, MAX_QUESTIONS, coverageOf, ensureLensCoverage, finalizeNext, looksUnanswerable, lensesCited, sortByLens, underCovered } from '../src/engine/lenses.ts';
import { duplicateTitle, isGenericTitle } from '../src/engine/titles.ts';
import { normPublished, staleYears } from '../src/engine/agents.ts';
import { extractDateHint } from '../src/engine/tools.ts';
import { splitForScouts } from '../src/engine/run.ts';
import { todayInfo, scoutSystem } from '../src/engine/roles.ts';
import type { Note } from '../src/engine/types.ts';

const note = (id: string, lens: string | null, verdict: Note['verdict'] = 'keep'): Note => ({
  noteId: id, title: id, url: '', by: 'scout-a', round: 1, lens, sourceType: 'primary', published: null, verdict, reason: null, body: '',
});

test('ensureLensCoverage: tags untagged questions, fills gaps with templates, stays within 6-8, one per lens', () => {
  const qs = ensureLensCoverage([{ text: 'A?', lens: null }, { text: 'B?', lens: 'practice' }, { text: 'C?', lens: 'nonsense' }], 'Task about bees');
  assert.ok(qs.length >= 6 && qs.length <= MAX_QUESTIONS);
  for (const l of LENS_IDS) assert.ok(qs.some((q) => q.lens === l), l);
  assert.ok(qs.some((q) => q.text === 'B?' && q.lens === 'practice'));
  assert.ok(qs.some((q) => /Topic: Task about bees/.test(q.text)), 'templated filler mentions the task');
  assert.deepEqual(qs.map((q) => q.lens), sortByLens(qs).map((q) => q.lens)); // lens order
});

test('ensureLensCoverage: eight tagged questions with a missing lens make room for the filler', () => {
  const raw = Array.from({ length: 8 }, (_, i) => ({ text: `Q${i}`, lens: i < 4 ? 'practice' : 'research' }));
  const qs = ensureLensCoverage(raw, 'T');
  assert.ok(qs.length <= MAX_QUESTIONS);
  for (const l of LENS_IDS) assert.ok(qs.some((q) => q.lens === l), l);
});

test('looksUnanswerable: guarantees and confirmed future prices yes, forecasts and current facts no', () => {
  const y = new Date().getFullYear() + 1;
  assert.equal(looksUnanswerable(`What will be the confirmed pricing for these AI tools in ${y}?`), true);
  assert.equal(looksUnanswerable('Which platforms are guaranteed to remain operational?'), true);
  assert.equal(looksUnanswerable('What internal revenue figures does the agency have?'), true);
  assert.equal(looksUnanswerable(`What do analysts forecast for tool prices in ${y}?`), false);
  assert.equal(looksUnanswerable('What does the Figma pricing page list today?'), false);
  assert.equal(looksUnanswerable(`Which agencies published AI case studies in ${y - 1}?`), false);
});

test('finalizeNext: drops unanswerable items, requires under-covered lenses, puts them first when cutting', () => {
  const coverage = { practice: 3, research: 0, technology: 2, forecast: 1, economics: 2, risks: 2 };
  assert.deepEqual(underCovered(coverage), ['research', 'forecast']);
  const y = new Date().getFullYear() + 1;
  const raw = [
    { text: `What is the confirmed price in ${y}?`, lens: 'economics' },
    ...Array.from({ length: 8 }, (_, i) => ({ text: `Practice Q${i}`, lens: 'practice' })),
  ];
  const out = finalizeNext(raw, { missing: [], coverage }, 'T');
  assert.ok(out.length <= MAX_QUESTIONS);
  assert.ok(!out.some((q) => /confirmed price/.test(q.text)));
  assert.ok(out.some((q) => q.lens === 'research') && out.some((q) => q.lens === 'forecast'));
  // nothing usable from the editor: fall back to the judge's answerable items, still covering the gaps
  const fb = finalizeNext([], { missing: [`Confirmed price in ${y}?`, 'Which named agencies publish case studies?'], coverage }, 'T');
  assert.ok(fb.some((q) => q.text.startsWith('Which named agencies')));
  assert.ok(!fb.some((q) => /Confirmed price/.test(q.text)));
  assert.ok(fb.some((q) => q.lens === 'research'));
  // everything covered and nothing to ask: still returns something to research
  const all = Object.fromEntries(LENS_IDS.map((l) => [l, 2]));
  assert.ok(finalizeNext([], { missing: [], coverage: all }, 'T').length >= 1);
});

test('coverage counts usable (keep or weak) notes; lensesCited counts only cited, non-rejected notes', () => {
  const notes = [note('n001', 'practice'), note('n002', 'practice', 'weak'), note('n003', 'risks'), note('n004', 'research', 'reject'), note('n005', null)];
  assert.equal(coverageOf(notes).practice, 2); // keep + weak
  assert.equal(coverageOf(notes).risks, 1);
  assert.deepEqual(lensesCited('x [n001] [n002] [n004] [n005]', notes), ['practice']);
});

test('splitForScouts gives each scout a mix of lenses', () => {
  const qs = ensureLensCoverage([], 'T');
  const [[a, qa], [b, qb]] = splitForScouts(qs);
  assert.equal(a, 'scout-a');
  assert.equal(b, 'scout-b');
  assert.ok(new Set(qa.map((q) => q.lens)).size >= 3 && new Set(qb.map((q) => q.lens)).size >= 3);
  assert.equal(qa.length + qb.length, qs.length);
});

test('titles: generic labels and near-duplicates are caught, specific titles pass', () => {
  assert.equal(isGenericTitle('AI Tool Pricing and Features'), true);
  assert.equal(isGenericTitle('AI Tools for Designers 2026'), true);
  assert.equal(isGenericTitle('Pricing'), true);
  assert.equal(isGenericTitle('Figma pricing page: Professional seat 16 USD per month'), false);
  assert.equal(isGenericTitle('Guide to pricing', 'https://www.figma.com/pricing'), true);
  assert.equal(isGenericTitle('Figma pricing and plans overview', 'https://www.figma.com/pricing'), false); // names the source
  assert.equal(isGenericTitle('Foo Institute survey: agencies use AI in client work'), false);
  const existing = [{ noteId: 'n001', title: 'AI Tool Pricing and Costs for Studios' }];
  assert.equal(duplicateTitle('AI tool pricing and costs for studios', existing)?.noteId, 'n001');
  assert.equal(duplicateTitle('Initech case study: proposal time cut by half', existing), null);
});

test('dates: normPublished, stale years in queries, date hints in HTML, the date in every prompt', () => {
  assert.equal(normPublished('2026-03-14T10:00:00Z'), '2026-03-14');
  assert.equal(normPublished('2026-03'), '2026-03');
  assert.equal(normPublished('2025'), '2025');
  assert.equal(normPublished('last week'), null);
  assert.equal(normPublished('1850-01-01'), null);
  assert.equal(normPublished('2099-01-01'), null);
  assert.equal(normPublished(null), null);
  const now = new Date(2026, 11, 7);
  assert.deepEqual(staleYears('ai tools 2024 2025 2026', now), [2024]);
  assert.deepEqual(staleYears('ai tools 2026 2027', now), []);
  assert.equal(extractDateHint('<head><meta property="article:published_time" content="2026-02-03T08:00:00+00:00"></head>'), '2026-02-03T08:00:00+00:00');
  assert.equal(extractDateHint('<script type="application/ld+json">{"datePublished":"2025-11-30"}</script>'), '2025-11-30');
  assert.equal(extractDateHint('<p>nothing</p>'), '');
  assert.deepEqual(todayInfo(now), { iso: '2026-12-07', year: 2026, since: '2025-06' });
  const p = scoutSystem(now);
  assert.match(p, /Today's date is 2026-12-07; the current year is 2026/);
  assert.match(p, /2025 and 2026/); // current and previous year, never earlier
  assert.match(p, /since 2025-06/);
});
