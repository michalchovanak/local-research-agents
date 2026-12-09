// Pure and stub-provider tests for the report pipeline: search filter, passages, quotes, outline validation,
// section cache, citation stripping, reader-driven partial revision, failure placeholders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterResults, normalizeUrl, registrableDomain, LOW_VALUE_DOMAINS } from '../src/engine/searchfilter.ts';
import { quoteInText, selectPassages, splitChunks } from '../src/engine/pages.ts';
import {
  EMPTY_SECTION, MAX_SECTION_REVISIONS, NOT_FOUND_HEADING, SECTION_PLACEHOLDER, assemble, buildDraft, needlesOf, notFoundText, reviseSections, sectionKey, sectionsForUnclear, validateOutline,
} from '../src/engine/compose.ts';
import type { Doc } from '../src/engine/compose.ts';
import { RunAbort } from '../src/engine/abort.ts';
import { appendGlossary, sanitizeCitations, stripGlossaryCitations } from '../src/engine/report.ts';
import { emptySectionCache } from '../src/engine/store.ts';
import type { Ctx, Note, Provider, RawOutline } from '../src/engine/types.ts';
import { applyEvent, initialState } from '../web/state.js';

const mk = (i: number, lens: string | null, verdict: Note['verdict'] = 'keep', extra: Partial<Note> = {}): Note => ({
  noteId: 'n' + String(i).padStart(3, '0'), title: `Note ${i}`, url: `https://s${i}.example/x`, by: 'scout-a', round: 1, lens, sourceType: 'primary', published: '2026-01', verdict, reason: null, body: `Fact ${i}.`, ...extra,
});

// ---- 1. URL normalisation and the search result filter ----

test('normalizeUrl: fragment, trailing slash, utm_* and www are ignored; other parameters stay', () => {
  const k = normalizeUrl('https://www.Example.com/a/b/?utm_source=x&id=7&UTM_medium=y#top');
  assert.equal(k, 'https://example.com/a/b?id=7');
  assert.equal(normalizeUrl('http://example.com/a/b/?id=7'), k, 'http and https are the same page');
  assert.equal(normalizeUrl('https://example.com/'), 'https://example.com');
  assert.equal(normalizeUrl('https://example.com/a?utm_campaign=z'), 'https://example.com/a');
  assert.notEqual(normalizeUrl('https://example.com/a?id=1'), normalizeUrl('https://example.com/a?id=2'));
  assert.equal(normalizeUrl('not a url'), '');
  assert.equal(normalizeUrl('ftp://example.com/x'), '');
});

test('registrableDomain: subdomains collapse, two-part public suffixes are kept', () => {
  assert.equal(registrableDomain('https://docs.blog.example.com/x'), 'example.com');
  assert.equal(registrableDomain('https://www.example.co.uk/x'), 'example.co.uk');
  assert.equal(registrableDomain('https://a.b.example.co.uk/x'), 'example.co.uk');
  assert.equal(registrableDomain('example.com'), 'example.com');
});

test('filterResults: drops fetched urls, caps 2 per domain, pushes low-value hosts to the end, returns at most 8', () => {
  const r = (url: string) => ({ title: url, url, snippet: '' });
  const results = [
    r('https://www.quora.com/q1'),
    r('https://acme.com/a'),
    r('https://acme.com/b?utm_source=n'),
    r('https://docs.acme.com/c'), // third result of acme.com: dropped
    r('https://done.example/page/#frag'), // already fetched
    r('https://reddit.com/r/x'),
    r('https://other.org/1'),
    r('https://acme.com/a/'), // repeat of the first
    ...Array.from({ length: 10 }, (_, i) => r(`https://site${i}.net/p`)),
  ];
  const out = filterResults(results, new Set([normalizeUrl('https://done.example/page')]));
  const urls = out.map((x) => x.url);
  assert.equal(out.length, 8);
  assert.ok(!urls.includes('https://done.example/page/#frag'));
  assert.equal(urls.filter((u) => /acme\.com/.test(u)).length, 2);
  assert.ok(!urls.includes('https://docs.acme.com/c'));
  assert.deepEqual(urls.slice(0, 3), ['https://acme.com/a', 'https://acme.com/b?utm_source=n', 'https://other.org/1']);
  // low-value hosts are kept, but behind everything else (and the 8 limit can push them out)
  const few = filterResults([r('https://www.quora.com/q1'), r('https://acme.com/a'), r('https://reddit.com/r/x')], new Set());
  assert.deepEqual(few.map((x) => x.url), ['https://acme.com/a', 'https://www.quora.com/q1', 'https://reddit.com/r/x']);
  assert.ok(LOW_VALUE_DOMAINS.includes('quora.com'));
});

// ---- 2. query-relevant passages ----

test('selectPassages: the relevant chunk beats the page start; the first chunk is always included; page order is kept', () => {
  const filler = (n: number) => Array.from({ length: 12 }, (_, i) => `Filler sentence ${n}-${i} about cookies and navigation menus.`).join(' ');
  const paras = Array.from({ length: 12 }, (_, i) => (i === 9 ? 'The Acme Studio Survey 2026 found that 41 percent of design agencies bill AI-assisted work at a lower hourly rate.' + ' ' + filler(i).slice(0, 700) : filler(i)));
  const text = 'Title and byline, published 2026-03-01.\n' + paras.join('\n');
  const chunks = splitChunks(text);
  assert.ok(chunks.length >= 10);
  assert.ok(chunks.every((c) => c.length <= 1000));
  const out = selectPassages(text, { question: 'Which surveys report how agencies price AI-assisted work?', query: 'agency survey AI hourly rate' });
  assert.ok(out.includes('Acme Studio Survey 2026'), 'the relevant chunk is in');
  assert.ok(out.startsWith('Title and byline, published 2026-03-01.'), 'the first chunk is in');
  assert.ok(out.length <= 5200, `budget: ${out.length}`);
  assert.ok(out.indexOf('Title and byline') < out.indexOf('Acme Studio Survey'), 'original page order');
  assert.ok(out.includes('[...]'), 'gaps are marked');
  // a short page is handed over whole
  assert.equal(selectPassages('One short paragraph.\nAnother one.', { question: 'x' }), 'One short paragraph.\nAnother one.');
  // the page start alone (the old behaviour) would have missed the fact
  assert.ok(!text.slice(0, 5000).includes('Acme Studio Survey'));
});

// ---- 7a. quote verification ----

test('quoteInText: whitespace, quote marks, dashes and case are normalised; made-up quotes fail', () => {
  const page = 'Acme says:\n“We cut review time by  half” – a result from the pilot.\nPrices start at $12 per seat.';
  assert.equal(quoteInText('We cut review time by half', page), true);
  assert.equal(quoteInText('"we cut review time by half" - a result from the pilot', page), true);
  assert.equal(quoteInText('We cut review time ... a result from the pilot.', page), true);
  assert.equal(quoteInText('We cut review time by two thirds', page), false);
  assert.equal(quoteInText('', page), false);
  assert.equal(quoteInText('short', 'short text'), false, 'too short to verify');
});

// ---- 5. outline validation ----

test('validateOutline: unknown ids dropped, repeated ids kept once, "could not find out" last, unassigned notes go to the section of their lens', () => {
  const usable = [mk(1, 'practice'), mk(2, 'research'), mk(3, 'practice', 'weak'), mk(4, 'risks'), mk(5, null), mk(6, 'forecast', 'reject')];
  const live = usable.filter((n) => n.verdict !== 'reject');
  const raw: RawOutline = {
    title: '  # My title ',
    sections: [
      { heading: 'What we could not find out', noteIds: [] },
      { heading: 'Leaders', noteIds: ['n001', 'n999', 'N002'] },
      { heading: 'Leaders', noteIds: ['n004'] }, // repeated heading: dropped
      { heading: 'Dangers', noteIds: ['n001', 'n004'] }, // n001 already used
      { heading: '', noteIds: ['n005'] },
    ],
  };
  const o = validateOutline(raw, live, 'Task');
  assert.equal(o.title, 'My title');
  assert.deepEqual(o.sections.map((s) => s.heading), ['Leaders', 'Dangers', NOT_FOUND_HEADING]);
  assert.deepEqual(o.sections[0].noteIds.slice(0, 2), ['n001', 'n002']);
  // n003 (practice) joins the section that already holds n001 (practice); n005 has no lens: first section
  assert.ok(o.sections[0].noteIds.includes('n003'));
  assert.ok(o.sections[0].noteIds.includes('n005'));
  assert.deepEqual(o.sections[1].noteIds, ['n004']);
  const all = o.sections.flatMap((s) => s.noteIds);
  assert.deepEqual([...all].sort(), ['n001', 'n002', 'n003', 'n004', 'n005']);
  assert.ok(!all.includes('n006') && !all.includes('n999'));
  // at most 8 sections, the last one stays
  const many = validateOutline({ title: 'T', sections: Array.from({ length: 12 }, (_, i) => ({ heading: `S${i}`, noteIds: i < 5 ? [live[i].noteId] : [] })) }, live, 'Task');
  assert.equal(many.sections.length, 8);
  assert.equal(many.sections.at(-1)!.heading, NOT_FOUND_HEADING);
  // an unusable outline falls back to one section per lens, every note assigned
  const fb = validateOutline(null, live, 'Some task');
  assert.deepEqual(fb.sections.map((s) => s.heading), ['What leaders are doing', 'What the research says', 'What can go wrong', 'Other findings', NOT_FOUND_HEADING]);
  assert.equal(fb.title, 'Report: Some task');
  // no notes at all: only the open-points section
  assert.deepEqual(validateOutline(null, [], 'T').sections, [{ heading: NOT_FOUND_HEADING, noteIds: [] }]);
});

// ---- stub environment for sections, cache, recommendation and revision ----

function stub(over: Partial<Provider> = {}) {
  const calls: string[] = [];
  const events: { heading: string; noteIds: string[]; cached: boolean }[] = [];
  const ctx = { task: 'T', round: 1, checkpoint() {}, move() {}, status() {}, say() {}, sectionEvent: (i: { heading: string; noteIds: string[]; cached: boolean }) => events.push(i) } as unknown as Ctx;
  const p = {
    async outline(_c: Ctx, notes: Note[]) {
      calls.push('outline');
      return { title: 'Title', sections: [{ heading: 'A', noteIds: notes.filter((n) => n.lens === 'practice').map((n) => n.noteId) }, { heading: 'B', noteIds: notes.filter((n) => n.lens === 'risks').map((n) => n.noteId) }, { heading: 'Empty', noteIds: [] }, { heading: NOT_FOUND_HEADING, noteIds: [] }] };
    },
    async section(_c: Ctx, i: { heading: string; notes: Note[] }) {
      calls.push('section:' + i.heading);
      return `Text of ${i.heading} that rests on the notes [${i.notes[0].noteId}].`;
    },
    async recommend(_c: Ctx, secs: { heading: string; text: string }[], notes: Note[]) {
      calls.push('recommend');
      return `1. Do the first thing [${notes[0].noteId}] and the invented one [n888].`;
    },
    async read() { return null; },
    async reviseSection(_c: Ctx, i: { heading: string; text: string; notes: Note[]; unclear: string[] }) {
      calls.push('revise:' + i.heading);
      return i.text.replace('rests on', 'is based on');
    },
    async judge() { return { score: 0, missing: [], lensesCovered: [] }; },
    ...over,
  } as unknown as Provider;
  return { ctx, p, calls, events };
}
const input = { missing: ['Which named agencies publish AI case studies?', 'Round 1: at least 2 rounds are needed'], uncovered: ['forecast'] };

// ---- 6. section cache ----

test('section cache: same heading, note ids and verdicts reuse the text without an LLM call; a changed verdict or new note rewrites it', async () => {
  const { ctx, p, calls, events } = stub();
  const cache = emptySectionCache();
  let saved = 0;
  const env = { ctx, p, round: 1, cache, saveCache: () => saved++ };
  const notes = [mk(1, 'practice'), mk(2, 'risks'), mk(3, 'practice', 'weak')];
  const d1 = await buildDraft(env, notes, input);
  assert.deepEqual(calls, ['outline', 'section:A', 'section:B', 'recommend']); // "Empty" and "could not find out" need no call
  assert.deepEqual(events.map((e) => [e.heading, e.cached]), [['A', false], ['B', false], ['Empty', false], [NOT_FOUND_HEADING, false], ['Recommendation', false]]);
  assert.equal(saved, 2);
  assert.deepEqual(Object.keys(cache.sections), ['a|n001:keep,n003:weak', 'b|n002:keep']);
  assert.equal(d1.sections[2].text, EMPTY_SECTION);
  assert.match(d1.sections[3].text, /^No usable source has been found yet for: What is forecast\./);
  assert.match(d1.sections[3].text, /- Which named agencies publish AI case studies\?/);
  assert.ok(!/at least 2 rounds/.test(d1.sections[3].text), 'engine gate reasons are not research questions');

  // round 2, same notes: sections come from the cache; the recommendation is always rewritten
  calls.length = 0;
  events.length = 0;
  const d2 = await buildDraft({ ...env, round: 2 }, notes, input);
  assert.deepEqual(calls, ['outline', 'recommend']);
  assert.deepEqual(events.slice(0, 2).map((e) => [e.heading, e.cached]), [['A', true], ['B', true]]);
  assert.equal(d2.sections[0].text, d1.sections[0].text);
  assert.equal(d2.sections[0].source, 'cache');

  // round 3: a verdict changed (keep -> weak) in A, a new note in B: both miss; nothing else is touched
  calls.length = 0;
  const changed = [mk(1, 'practice', 'weak'), mk(2, 'risks'), mk(3, 'practice', 'weak'), mk(4, 'risks')];
  await buildDraft({ ...env, round: 3 }, changed, input);
  assert.deepEqual(calls, ['outline', 'section:A', 'section:B', 'recommend']);
  assert.equal(sectionKey('A', changed.filter((n) => n.lens === 'practice')), 'a|n001:weak,n003:weak');
  assert.equal(Object.keys(cache.sections).length, 4);
});

// ---- 7b. citations ----

test('citations: ids that do not exist are stripped from the assembled report and the recommendation; glossary sentences carry none', async () => {
  const { ctx, p } = stub();
  const env = { ctx, p, round: 1, cache: emptySectionCache(), saveCache() {} };
  const notes = [mk(1, 'practice'), mk(2, 'risks')];
  const doc = await buildDraft(env, notes, input);
  // the model's invented [n888] never reaches the recommendation (only ids cited in the sections are allowed)
  assert.ok(!doc.recommendation.text.includes('n888'));
  doc.sections[0].text += ' A made-up source [n777] and a real one [n002].';
  const md = assemble(doc, new Set(['n001', 'n002']));
  assert.ok(!md.includes('n777') && md.includes('[n002]'));
  assert.match(md, /^# Title\n\n## Recommendation\n/);
  assert.ok(md.indexOf('## Recommendation') < md.indexOf('## A'));
  assert.equal(sanitizeCitations('Fact [N001, n042] and more [n042].', new Set(['n001'])), 'Fact [n001] and more.');
  // glossary: citations on explanation sentences go, also when the same sentence stands in the body
  const terms = [{ term: 'Lens', explanation: 'One angle of looking at the task.' }];
  const withGlossary = appendGlossary('# T\n\n## S\n\nOne angle of looking at the task. [n001]\n\nA real claim about prices [n001].\n', terms) + '\n';
  const cleaned = stripGlossaryCitations(withGlossary.replace('— One angle of looking at the task.', '— One angle of looking at the task. [n001]'), terms);
  assert.match(cleaned, /One angle of looking at the task\.\n/);
  assert.ok(!/task\. \[n001\]/.test(cleaned));
  assert.match(cleaned, /A real claim about prices \[n001\]\./);
  assert.equal(cleaned.split('## Terms explained')[1].includes('[n001]'), false);
});

// ---- failures ----

test('a failing or unusable section gets a one-line placeholder, the run goes on; an abort is not swallowed', async () => {
  let n = 0;
  const { ctx, p, calls } = stub({
    async section(_c: Ctx, i: { heading: string; notes: Note[] }) {
      calls.push('section:' + i.heading);
      if (i.heading === 'A') throw new Error('model exploded');
      return 'no citation here, so this is unusable text';
    },
  } as Partial<Provider>);
  const cache = emptySectionCache();
  const doc = await buildDraft({ ctx, p, round: 1, cache, saveCache() {} }, [mk(1, 'practice'), mk(2, 'risks')], input);
  assert.equal(calls.filter((c) => c === 'section:A').length, 2, 'retried once');
  assert.equal(calls.filter((c) => c === 'section:B').length, 2);
  assert.deepEqual(doc.sections.slice(0, 2).map((s) => [s.text, s.source]), [[SECTION_PLACEHOLDER, 'placeholder'], [SECTION_PLACEHOLDER, 'placeholder']]);
  assert.deepEqual(cache.sections, {}, 'placeholders are never cached');
  assert.match(doc.recommendation.text, /No recommendation could be written/);
  assert.ok(assemble(doc, new Set(['n001'])).includes(SECTION_PLACEHOLDER));
  // a RunAbort from the provider ends the run instead of becoming a placeholder
  const aborting = stub({ async section() { n++; throw new RunAbort('stopped', 'Stopped by request'); } } as Partial<Provider>);
  await assert.rejects(() => buildDraft({ ctx: aborting.ctx, p: aborting.p, round: 1, cache: emptySectionCache(), saveCache() {} }, [mk(1, 'practice')], input), RunAbort);
  assert.equal(n, 1);
  // the outline failing twice falls back to the lens outline
  const bad = stub({ async outline() { throw new Error('no'); } } as Partial<Provider>);
  const d = await buildDraft({ ctx: bad.ctx, p: bad.p, round: 1, cache: emptySectionCache(), saveCache() {} }, [mk(1, 'practice')], input);
  assert.equal(d.sections[0].heading, 'What leaders are doing');
});

// ---- reader-driven partial revision ----

test('reader revision: only sections containing an unclear passage are rewritten (quoted text), at most 3, no match means no call', async () => {
  const { ctx, p, calls } = stub();
  const cache = emptySectionCache();
  const env = { ctx, p, round: 1, cache, saveCache() {} };
  const notes = [mk(1, 'practice'), mk(2, 'risks')];
  const doc: Doc = await buildDraft(env, notes, input);
  const textA = doc.sections[0].text;
  const textB = doc.sections[1].text;
  assert.deepEqual(needlesOf('The sentence "Text of B that rests on the notes" is hard'), ['text of b that rests on the notes']);
  assert.equal(sectionsForUnclear(doc, ['totally unrelated wording that is nowhere']).size, 0);
  calls.length = 0;
  assert.deepEqual(await reviseSections(env, doc, ['a passage that is not in the report'], notes), []);
  assert.deepEqual(calls, [], 'nothing matched: no revision call at all');
  const revised = await reviseSections(env, doc, ['"Text of B that rests on the notes [n002]."', 'Text of B that rests'], notes);
  assert.deepEqual(revised, ['B']);
  assert.deepEqual(calls, ['revise:B']);
  assert.equal(doc.sections[0].text, textA, 'section A untouched');
  assert.notEqual(doc.sections[1].text, textB);
  assert.match(doc.sections[1].text, /is based on/);
  assert.match(cache.sections['b|n002:keep'].text, /is based on/, 'the cache holds the revised text');
  // the cap
  const many: Doc = { title: 'T', recommendation: { heading: 'Recommendation', noteIds: [], text: 'Rec text [n001].', source: 'llm', key: null }, sections: Array.from({ length: 5 }, (_, i) => ({ heading: `S${i}`, noteIds: ['n001'], text: `Passage number ${i} is cryptic [n001].`, source: 'llm' as const, key: null })) };
  calls.length = 0;
  const done = await reviseSections(env, many, many.sections.map((s, i) => `Passage number ${i} is cryptic`), notes);
  assert.equal(done.length, MAX_SECTION_REVISIONS);
  assert.deepEqual(done, ['S0', 'S1', 'S2']);
  // a revision that loses a citation is not used
  const lossy = stub({ async reviseSection() { return 'Shorter text without any citation but long enough to pass the length check.'; } } as Partial<Provider>);
  const keep: Doc = { ...many, sections: [{ ...many.sections[0] }] };
  assert.deepEqual(await reviseSections({ ...env, p: lossy.p }, keep, ['Passage number 0 is cryptic'], notes), []);
  assert.equal(keep.sections[0].text, 'Passage number 0 is cryptic [n001].');
});

test('notFoundText is deterministic and honest', () => {
  assert.match(notFoundText([], []), /no open gaps/);
  assert.match(notFoundText(['Only 3 usable notes (keep or weak); need 10'], ['risks']), /What can go wrong/);
  assert.ok(!/Only 3/.test(notFoundText(['Only 3 usable notes (keep or weak); need 10'], [])));
});

// ---- web: report.section ----

test('state.js: report.section shows a feed line, tolerates bad data, unknown events stay ignored', () => {
  let s = initialState();
  s = applyEvent(s, { seq: 1, ts: 't', runId: 'r', type: 'report.section', agent: 'editor', data: { round: 1, heading: 'What is new', noteIds: ['n001'], cached: false } });
  s = applyEvent(s, { seq: 2, ts: 't', runId: 'r', type: 'report.section', agent: 'editor', data: { round: 2, heading: 'What is new', noteIds: ['n001'], cached: true } });
  s = applyEvent(s, { seq: 3, ts: 't', runId: 'r', type: 'report.section', agent: 'editor', data: 'garbage' });
  s = applyEvent(s, { seq: 4, ts: 't', runId: 'r', type: 'report.something.new', data: {} });
  assert.deepEqual(s.feed.map((f: { text: string }) => f.text), ['writes section: What is new', 'reuses section: What is new']);
  assert.equal(s.lastSeq, 4);
});

test('written sections, the recommendation and revisions get spelled numbers as digits', async () => {
  const usable = [mk(1, 'practice'), mk(2, 'risks')];
  const { ctx, p } = stub({
    async section(_c: Ctx, i: { heading: string; notes: Note[] }) {
      return `Deloitte found that eighty-five percent of teams saved three weeks [${i.notes[0].noteId}]. "Eighty percent" stays in quotes.`;
    },
    async recommend(_c: Ctx, _s: { heading: string; text: string }[], notes: Note[]) {
      return `1. Plan for twelve months and forty percent more people [${notes[0].noteId}].`;
    },
  });
  const env = { ctx, p, round: 1, cache: { version: 1 as const, sections: {} }, saveCache() {} };
  const doc = await buildDraft(env, usable, input);
  const md = assemble(doc, new Set(usable.map((n) => n.noteId)));
  assert.match(md, /85% of teams saved 3 weeks \[n001\]/);
  assert.match(md, /"Eighty percent" stays in quotes/);
  assert.match(md, /Plan for 12 months and 40% more people/);
  assert.ok(!/eighty-five|twelve months/i.test(md));
});
