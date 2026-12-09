// Pure tests: rule-based verdicts, weakReasons, hedging cues, spelled numbers -> digits, the Sources section.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveVerdict, weakReasonsOf } from '../src/engine/verdict.ts';
import { sectionNoteLine, validateReviews } from '../src/engine/agents.ts';
import { editorRecommendSystem, editorSectionSystem, skepticSystem } from '../src/engine/roles.ts';
import { appendGlossary, appendSources, numbersToDigits, stripSources } from '../src/engine/report.ts';
import { parseNote, serializeNote } from '../src/engine/store.ts';
import type { Note } from '../src/engine/types.ts';

const note = (id: string, extra: Partial<Note> = {}): Note => ({
  noteId: id, title: `Title ${id}`, url: `https://www.example.com/${id}`, by: 'scout-a', round: 1, lens: 'practice', sourceType: 'primary', published: '2026-03', verdict: null, reason: null, body: 'Body.', ...extra,
});
const ok = { onTopic: true, duplicateOf: null, hasCheckableClaim: true, reason: 'fine' };

test('verdict derivation table', () => {
  const rows: [string, Partial<Note>, Partial<typeof ok>, string, string[]][] = [
    ['clean primary note', {}, {}, 'keep', []],
    ['off topic', {}, { onTopic: false }, 'reject', []],
    ['duplicate', {}, { duplicateOf: 'n001' }, 'reject', []],
    ['no checkable claim', {}, { hasCheckableClaim: false }, 'reject', []],
    ['off topic beats vendor claim', { vendorClaim: true }, { onTopic: false }, 'reject', []],
    ['vendor claim', { vendorClaim: true }, {}, 'weak', ['vendor claim']],
    ['aggregator', { sourceType: 'aggregator' }, {}, 'weak', ['aggregator']],
    ['other source', { sourceType: 'other' }, {}, 'weak', ['unclassified source']],
    ['undated and quote not verified', { published: null, quoteVerified: false }, {}, 'weak', ['undated and quote not verified']],
    ['undated but quote ok', { published: null, quoteVerified: true }, {}, 'keep', []],
    ['dated, quote not verified', { quoteVerified: false }, {}, 'keep', []],
    ['old note without sourceType', { sourceType: null }, {}, 'keep', []],
    ['several flags', { vendorClaim: true, sourceType: 'aggregator', published: null, quoteVerified: false }, {}, 'weak', ['vendor claim', 'aggregator', 'undated and quote not verified']],
  ];
  for (const [name, n, r, verdict, reasons] of rows) {
    const d = deriveVerdict(note('n002', n), { ...ok, ...r });
    assert.equal(d.verdict, verdict, name);
    assert.deepEqual(d.weakReasons, reasons, name);
  }
  // a note cannot duplicate itself; a malformed duplicate id is ignored
  assert.equal(deriveVerdict(note('n002'), { ...ok, duplicateOf: 'n002' }).verdict, 'keep');
  assert.equal(deriveVerdict(note('n002'), { ...ok, duplicateOf: 'something' }).verdict, 'keep');
  assert.match(deriveVerdict(note('n002'), { ...ok, duplicateOf: 'n001' }).reason, /duplicate of n001/);
  assert.deepEqual(weakReasonsOf(note('n003')), []);
});

test('weakReasons are stored in the note file and parsed back', () => {
  const n = note('n005', { verdict: 'weak', weakReasons: ['vendor claim', 'aggregator'], reason: 'weak' });
  const text = serializeNote(n);
  assert.match(text, /^- weakReasons: vendor claim; aggregator$/m);
  assert.deepEqual(parseNote(text).weakReasons, ['vendor claim', 'aggregator']);
  assert.equal('weakReasons' in parseNote(serializeNote(note('n006', { verdict: 'keep' }))), false);
});

test('the skeptic reply is validated: three answers, defaults in the note\'s favour, bad duplicate ids dropped', () => {
  const m = validateReviews([
    { id: 'n001', onTopic: false, duplicateOf: null, hasCheckableClaim: true, reason: 'x' },
    { id: 'n002', onTopic: 'yes', duplicateOf: 'N001', hasCheckableClaim: 'false' },
    { id: 'n003', duplicateOf: 'n009' },
    { id: 'n004', verdict: 'keep' }, // old shape: not a review
  ], new Set(['n001', 'n002', 'n003']))!;
  assert.equal(m.get('n001')!.onTopic, false);
  assert.deepEqual(m.get('n002'), { onTopic: true, duplicateOf: 'n001', hasCheckableClaim: false, reason: '' });
  assert.equal(m.get('n003')!.duplicateOf, null, 'unknown note id');
  assert.equal(m.has('n004'), false);
  assert.equal(validateReviews('nope'), null);
  assert.match(skepticSystem(), /onTopic/);
  assert.match(skepticSystem(), /named person or organisation/);
});

test('section prompt: the hedge cue appears only on notes with weakReasons; the rules forbid "one report states" for named sources', () => {
  const keep = sectionNoteLine(note('n001', { verdict: 'keep' }), 500);
  const weak = sectionNoteLine(note('n002', { verdict: 'weak', weakReasons: ['vendor claim', 'aggregator'] }), 500);
  assert.doesNotMatch(keep, /hedge/i);
  assert.match(weak, /hedge: .*attribute by its company name/);
  assert.match(weak, /as summarised by example\.com/);
  // internal labels never reach the writer as wording to copy
  assert.doesNotMatch(weak, /vendor claim|unclassified|aggregator/i);
  // a weak verdict from an old run without weakReasons carries no cue either
  assert.doesNotMatch(sectionNoteLine(note('n003', { verdict: 'weak' }), 500), /hedge/i);
  for (const sys of [editorSectionSystem(), editorRecommendSystem()]) {
    assert.match(sys, /"hedge: <reasons>" is the only kind you hedge/);
    assert.match(sys, /Never write "one report states", "one survey suggests"/);
    assert.match(sys, /Deloitte found/);
    assert.match(sys, /never by the words "the vendor"/);
    assert.match(sys, /Figma says/);
    assert.match(sys, /once per source in a paragraph/);
    assert.match(sys, /Never attach an attribution to a sentence about missing information/);
    assert.match(sys, /Never write "unclassified", "vendor claim"|never write "unclassified", "vendor claim"/);
    assert.match(sys, /Today is \d{4}-\d{2}-\d{2}\. Anything dated after today has NOT happened yet/);
  }
  assert.match(editorRecommendSystem(), /4 to 6 numbered steps/);
  assert.match(editorRecommendSystem(), /AT MOST 4 sentences/);
  assert.match(editorRecommendSystem(), /belong only in the section "What we could not find out"/);
  assert.match(editorSectionSystem(new Date(), 'What it costs'), /belong only in the section "What we could not find out"/);
  assert.match(editorSectionSystem(new Date(), 'What we could not find out'), /list plainly what the sources do not state/);
  assert.doesNotMatch(editorSectionSystem(new Date(), 'What we could not find out'), /deletes them elsewhere/);
});

test('numbers: percent words become digits', () => {
  assert.equal(numbersToDigits('Eighty-five percent of leaders agree [n001].'), '85% of leaders agree [n001].');
  assert.equal(numbersToDigits('About eighty five per cent and 37 percent and 12.5 percent.'), 'About 85% and 37% and 12.5%.');
  assert.equal(numbersToDigits('It is one hundred percent sure and zero percent late, forty-two percent.'), 'It is 100% sure and 0% late, 42%.');
  assert.equal(numbersToDigits('between ten and twenty percent'), 'between ten and 20%');
  // not touched: above 100, decimals spelled out, quotes, citations
  assert.equal(numbersToDigits('one hundred and twenty percent'), 'one hundred and twenty percent');
  assert.equal(numbersToDigits('two point five percent'), 'two point five percent');
  assert.equal(numbersToDigits('He said "eighty percent of it" [n001].'), 'He said "eighty percent of it" [n001].');
  assert.equal(numbersToDigits('He said “eighty percent of it” and thirty percent.'), 'He said “eighty percent of it” and 30%.');
});

test('numbers: cardinals before a unit word become digits, tricky cases stay', () => {
  assert.equal(numbersToDigits('It took three weeks and twenty-five people over six months.'), 'It took 3 weeks and 25 people over 6 months.');
  assert.equal(numbersToDigits('Teams of nine employees saved ten hours; fifteen studios, forty agencies, twice, two times.'), 'Teams of 9 employees saved 10 hours; 15 studios, 40 agencies, twice, 2 times.');
  assert.equal(numbersToDigits('It took three to five days or one to two years.'), 'It took 3 to 5 days or 1 to 2 years.');
  // never at the start of a sentence
  assert.equal(numbersToDigits('Three weeks passed. Twenty days later, two weeks on.'), 'Three weeks passed. Twenty days later, 2 weeks on.');
  assert.equal(numbersToDigits('Done. [n001] Three weeks passed.\nTwo days later\n- Five people agreed'), 'Done. [n001] Three weeks passed.\nTwo days later\n- Five people agreed');
  assert.equal(numbersToDigits('First sentence ends [n002]. Seven years on.'), 'First sentence ends [n002]. Seven years on.');
  // tricky words
  for (const s of ['One of the studios left.', 'It was one of the best, and no one knew.', 'The twenty-twenty vision is clear.', 'She is someone years ahead.', 'One person, one times table.', 'one hundred and five people came', 'a thousand and five people', 'Forty-two is the answer.', 'tenfold in ten minutes']) {
    assert.equal(numbersToDigits(s), s, s);
  }
  assert.equal(numbersToDigits('A lone one day is fine, but three days not.'), 'A lone one day is fine, but 3 days not.');
  // quotes, code, citations and links stay
  assert.equal(numbersToDigits('She wrote "three weeks of work" and `three weeks` (see https://x.test/three-weeks).'), 'She wrote "three weeks of work" and `three weeks` (see https://x.test/three-weeks).');
  assert.equal(numbersToDigits('Cost [n001] over three weeks [n002].'), 'Cost [n001] over 3 weeks [n002].');
});

test('Sources: cited notes in order of first citation, tags for weak notes, dedupe, before the glossary', () => {
  const notes = [
    note('n001', { title: 'Deloitte survey', url: 'https://www2.deloitte.com/x', published: '2026-02-01' }),
    note('n002', { title: 'Vendor blog', url: 'https://vendor.example/blog', published: null, verdict: 'weak', weakReasons: ['vendor claim', 'undated and quote not verified'] }),
    note('n003', { title: 'Never cited', url: 'https://other.example/' }),
    note('n004', { title: 'Forrester [forecast]', url: 'https://forrester.com/p', published: '2025' }),
  ];
  const body = '# T\n\n## Recommendation\n\n1. Start [n004] [n002].\n\n## Findings\n\nDeloitte found it [n001]. Again [n004] [n099].\n';
  const once = appendSources(body, notes);
  assert.match(once, /\n## Sources\n\n- \[n004\] Forrester forecast — forrester\.com, 2025 — https:\/\/forrester\.com\/p\n- \[n002\] Vendor blog — vendor\.example, undated — https:\/\/vendor\.example\/blog \(vendor claim; undated and quote not verified\)\n- \[n001\] Deloitte survey — www2\.deloitte\.com, 2026-02-01 — https:\/\/www2\.deloitte\.com\/x\n$/);
  assert.ok(!once.includes('n003'));
  assert.ok(!/n099\] .* — /.test(once));
  // idempotent: a second call replaces the first copy
  assert.equal(appendSources(once, notes), once);
  assert.equal((once.match(/## Sources/g) ?? []).length, 1);
  assert.equal(stripSources(once).trimEnd(), body.trimEnd());
  // the glossary stays last, and Sources survives a glossary refresh
  const full = appendGlossary(once, [{ term: 'API', explanation: 'A way for programs to talk.' }]);
  assert.ok(full.indexOf('## Sources') < full.indexOf('## Terms explained'));
  const again = appendSources(full, notes);
  assert.ok(again.indexOf('## Sources') < again.indexOf('## Terms explained'));
  assert.equal((again.match(/## Sources/g) ?? []).length, 1);
  // nothing cited: nothing appended
  assert.equal(appendSources('# T\n\nNo cites.\n', notes), '# T\n\nNo cites.\n');
});
