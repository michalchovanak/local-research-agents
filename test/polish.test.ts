// Engine passes of the report stage (fixtures are sentences from runs/20261208-161312-4db7/report.md):
// attribution clean-up, missing-information sentences, citation spacing, recommendation length with one shortening retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOT_FOUND_HEADING, buildDraft, polishSection } from '../src/engine/compose.ts';
import { RunAbort } from '../src/engine/abort.ts';
import {
  excessSentences, fixAttribution, fixCitationSpacing, isNotFoundSentence, overlongItems, polishText, recommendationItems, sentenceCount, splitSentences, stripNotFoundSentences,
} from '../src/engine/report.ts';
import { emptySectionCache } from '../src/engine/store.ts';
import type { Ctx, Note, Provider, RecommendOpts } from '../src/engine/types.ts';

// ---- sentence splitting ----

test('splitSentences: citations stay with their sentence, abbreviations and decimals do not split, join gives the line back', () => {
  const line = 'The U.S. Copyright Office refused registration [n018] [n038]. Precedence Research forecasts $741 million in 2024 to $13.9 billion [n015]. Debevoise & Plimpton, Inc. reported it [n037].';
  const parts = splitSentences(line);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(''), line);
  assert.match(parts[0], /\[n038\]\. $/);
  assert.equal(splitSentences('One. [n001] Two [n002].').length, 2);
  assert.equal(splitSentences('A single sentence without end mark').length, 1);
});

// ---- 1. attribution ----

test('fixAttribution: an internal label is removed and the sentence capitalised', () => {
  assert.equal(
    fixAttribution('According to the unclassified source, these simulated participants show systematic bias in task completion [n003].'),
    'These simulated participants show systematic bias in task completion [n003].',
  );
  assert.equal(fixAttribution('As summarised by the weak note, speed rises [n001].'), 'Speed rises [n001].');
  assert.equal(fixAttribution('According to the economics lens, margins fell [n001].'), 'Margins fell [n001].');
  assert.equal(fixAttribution('Margins fell, according to the unclassified source, by 13% [n001].'), 'Margins fell, by 13% [n001].');
  assert.equal(fixAttribution('The unclassified source reports 13% [n001].'), 'The source reports 13% [n001].');
  assert.equal(fixAttribution('Pentagram says it is fine (according to the unclassified source) [n002].'), 'Pentagram says it is fine [n002].');
});

test('fixAttribution: "According to the vendor," is kept once per source in a paragraph, other paragraphs are independent', () => {
  const para =
    'E-Creative Agency stated that studios spend roughly $30 a month on AI tools [n007]. According to the vendor, these subscriptions cut operational costs by 30% to 40% [n007]. ' +
    'According to the vendor, more than half of organizations target real-time personalization [n016]. According to the vendor, 80% expect customized experiences [n016]. ' +
    'According to the vendor, twenty manual tasks can be automated [n022].';
  const out = fixAttribution(para);
  assert.match(out, /^E-Creative Agency stated that studios spend roughly \$30/);
  assert.match(out, / These subscriptions cut operational costs by 30% to 40% \[n007\]\./); // n007 already named in the sentence before
  assert.equal((out.match(/According to the vendor/g) ?? []).length, 2); // n016 once, n022 once
  assert.match(out, / 80% expect customized experiences \[n016\]\./);
  const second = fixAttribution(`${para}\n\nAccording to the vendor, more than half of organizations target real-time personalization [n016].`);
  assert.equal((second.split('\n\n')[1].match(/According to the vendor/g) ?? []).length, 1);
});

test('fixAttribution: a trailing "(according to the vendor)" is dropped when the source is already cited, kept otherwise; list items are separate paragraphs', () => {
  const sep = 'UntilNow warns about generic identities [n017]. It recommends early sketching instruments (according to the vendor) [n017].';
  assert.equal(fixAttribution(sep), 'UntilNow warns about generic identities [n017]. It recommends early sketching instruments [n017].');
  const fresh = 'It recommends early sketching instruments (according to the vendor) [n017].';
  assert.equal(fixAttribution(fresh), fresh);
  const items = '1. According to the vendor, A works [n001].\n2. According to the vendor, B works [n001].';
  assert.equal(fixAttribution(items), items);
});

test('fixAttribution: named attributions and ordinary text are untouched', () => {
  const t = 'According to Figma, its Make tool converts text prompts into editable user interfaces [n028]. Per Storyflow, the AI Canvas generates color palettes [n005].';
  assert.equal(fixAttribution(t), t);
});

// ---- 3. sentences about what was not found ----

test('isNotFoundSentence: clear patterns only', () => {
  for (const s of [
    'Exact monthly prices for Figma Make are not known from the sources [n028].',
    'According to the vendor, specific monthly prices for this platform are not known from the sources [n030].',
    'The sources do not state the price.',
    'No source states the monthly price [n001].',
    'The price is not stated in the notes.',
  ]) assert.ok(isNotFoundSentence(s), s);
  for (const s of [
    'BakerHostetler tracked active copyright lawsuits but did not document specific disputes involving branding agencies [n020].',
    'Anthropic does not state whether recent updates include automated moodboarding [n006].',
    'The Copyright Office refused registration for multiple works [n018].',
  ]) assert.ok(!isNotFoundSentence(s), s);
});

test('stripNotFoundSentences: the sentence and its citation go, no double spaces, facts stay', () => {
  const rec =
    '2. Embed generative image tools into workflows. Figma Make converts text prompts into editable user interfaces [n028]. Exact monthly prices for Figma Make are not known from the sources [n028]. ' +
    'Anthropic launched Claude Design on April 17, 2026 [n030]. According to the vendor, specific monthly prices for this platform are not known from the sources [n030]. Storyflow generates color palettes [n005].';
  const out = stripNotFoundSentences(rec);
  assert.equal(
    out,
    '2. Embed generative image tools into workflows. Figma Make converts text prompts into editable user interfaces [n028]. Anthropic launched Claude Design on April 17, 2026 [n030]. Storyflow generates color palettes [n005].',
  );
  assert.ok(!/ {2}/.test(out));
});

test('stripNotFoundSentences: a trailing "though ... not known" clause is cut, the fact stays with its citation', () => {
  assert.equal(
    stripNotFoundSentences('Figma Make requires a paid plan beyond the free Starter tier, though exact pricing is not known from the sources [n028].'),
    'Figma Make requires a paid plan beyond the free Starter tier [n028].',
  );
  // "which is not known" is the missing information itself: the sentence goes
  assert.equal(stripNotFoundSentences('Pentagram does not publish details on tool pricing for client work, which is not known from the sources [n001] [n003].\nNext line [n002].'), 'Next line [n002].');
});

test('stripNotFoundSentences: an emptied list item disappears and numbering stays consecutive; headings and "could not find out" text are not touched by polishSection', () => {
  const rec = '1. First step [n001].\n\n2. Prices for this platform are not known from the sources [n030].\n\n3. Third step [n003].';
  assert.equal(stripNotFoundSentences(rec), '1. First step [n001].\n\n2. Third step [n003].');
  assert.equal(stripNotFoundSentences('- a fact [n001].\n- Prices are not known from the sources [n002].\n- another fact [n003].'), '- a fact [n001].\n- another fact [n003].');
  const nf = 'Exact monthly prices for Figma Make are not known from the sources [n028].';
  assert.equal(polishSection(nf, NOT_FOUND_HEADING), nf);
  // a section that would be emptied stays as it was
  assert.equal(polishSection(nf, 'What it costs'), nf);
});

// ---- 4. citation spacing ----

test('fixCitationSpacing: "[n039] ." becomes "[n039]." and double spaces go', () => {
  assert.equal(fixCitationSpacing('Camarata integrated Claude [n039] .  Next [n001] [n002] , done.'), 'Camarata integrated Claude [n039]. Next [n001] [n002], done.');
  assert.equal(fixCitationSpacing('  - keep  indent [n001] .'), '  - keep indent [n001].');
});

test('polishText: all passes together, idempotent', () => {
  const t =
    'Figma Make converts prompts into interfaces [n028] . According to the unclassified source, bias is systematic [n003]. Exact prices are not known from the sources [n028].';
  const once = polishText(t, { stripNotFound: true });
  assert.equal(once, 'Figma Make converts prompts into interfaces [n028]. Bias is systematic [n003].');
  assert.equal(polishText(once, { stripNotFound: true }), once);
});

// ---- 2. recommendation length ----

const item = (n: number, k: number) => `${n}. ${Array.from({ length: k }, (_, i) => `Fact ${i + 1} holds [n001].`).join(' ')}`;

test('recommendation items: sentences are counted per numbered item; overlong ones are found', () => {
  const rec = [item(1, 4), item(2, 9), item(3, 2)].join('\n\n');
  assert.equal(recommendationItems(rec).length, 3);
  assert.equal(sentenceCount(recommendationItems(rec)[1]), 9);
  assert.deepEqual(overlongItems(rec), [2]);
  assert.equal(excessSentences(rec), 5);
  assert.deepEqual(overlongItems([item(1, 4), item(2, 4)].join('\n')), []);
});

const mk = (i: number, lens: string): Note => ({
  noteId: 'n' + String(i).padStart(3, '0'), title: `Note ${i}`, url: `https://s${i}.example/x`, by: 'scout-a', round: 1, lens, sourceType: 'primary', published: '2026-01', verdict: 'keep', reason: null, body: `Fact ${i}.`,
});
function recStub(recs: string[]) {
  const calls: (RecommendOpts | undefined)[] = [];
  const ctx = { task: 'T', round: 1, checkpoint() {}, move() {}, status() {}, say() {}, sectionEvent() {} } as unknown as Ctx;
  const p = {
    async outline(_c: Ctx, notes: Note[]) { return { title: 'T', sections: [{ heading: 'A', noteIds: notes.map((n) => n.noteId) }, { heading: NOT_FOUND_HEADING, noteIds: [] }] }; },
    async section(_c: Ctx, i: { notes: Note[] }) { return `A fact from the notes [${i.notes[0].noteId}].`; },
    async recommend(_c: Ctx, _s: unknown, _n: Note[], opts?: RecommendOpts) { calls.push(opts); const r = recs[Math.min(calls.length - 1, recs.length - 1)]; if (r === 'THROW') throw new Error('boom'); return r; },
  } as unknown as Provider;
  return { ctx, p, calls };
}
const run = (s: ReturnType<typeof recStub>) => buildDraft({ ctx: s.ctx, p: s.p, round: 1, cache: emptySectionCache(), saveCache() {} }, [mk(1, 'practice')], { missing: [], uncovered: [] });

test('recommendation: within the limit means one call; an overlong item triggers exactly one shortening retry whose result is used', async () => {
  const fine = recStub([[item(1, 4), item(2, 3)].join('\n\n')]);
  await run(fine);
  assert.equal(fine.calls.length, 1);

  const s = recStub([[item(1, 9), item(2, 3)].join('\n\n'), [item(1, 3), item(2, 3)].join('\n\n')]);
  const d = await run(s);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[1]?.shorten?.items, [1]);
  assert.equal(s.calls[1]?.shorten?.maxSentences, 4);
  assert.match(s.calls[1]!.shorten!.previous, /Fact 9 holds/);
  assert.deepEqual(overlongItems(d.recommendation.text), []);
});

test('recommendation: if the retry is still too long it is never looped; the better of the two is kept untruncated', async () => {
  const s = recStub([item(1, 10), item(1, 7)]);
  const d = await run(s);
  assert.equal(s.calls.length, 2, 'one retry, no loop');
  assert.equal(sentenceCount(recommendationItems(d.recommendation.text)[0]), 7);
  const worse = recStub([item(1, 6), item(1, 12)]);
  const d2 = await run(worse);
  assert.equal(worse.calls.length, 2);
  assert.equal(sentenceCount(recommendationItems(d2.recommendation.text)[0]), 6, 'a retry that is not shorter is ignored');
});

test('recommendation: a failing retry keeps the first text; an abort in the retry is not swallowed', async () => {
  const s = recStub([item(1, 8), 'THROW']);
  const d = await run(s);
  assert.equal(sentenceCount(recommendationItems(d.recommendation.text)[0]), 8);
  const ab = recStub([item(1, 8)]);
  const orig = ab.p.recommend;
  let n = 0;
  ab.p.recommend = async (...a: Parameters<Provider['recommend']>) => { if (n++) throw new RunAbort('stopped', 'x'); return orig(...a); };
  await assert.rejects(run(ab), RunAbort);
});

test('recommendation: engine passes run on it too (missing-information sentences and leaked labels go)', async () => {
  const s = recStub([`1. Embed tools [n001]. Exact monthly prices are not known from the sources [n001]. According to the unclassified source, it works [n001].\n\n2. Second [n001].`]);
  const d = await run(s);
  assert.equal(d.recommendation.text, '1. Embed tools [n001]. It works [n001].\n\n2. Second [n001].');
});
