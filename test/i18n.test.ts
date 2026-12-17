// The language of a report: the headings and sentences the engine writes follow the language of the task.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'lra-test-i18n-'));
process.env.LRA_RUNS_DIR = join(dir, 'runs');
process.env.LRA_MOCK_SPEED = '0';
for (const k of ['LRA_MOCK', 'LRA_MANAGED', 'LRA_CONFIG', 'LRA_FIRST_LOOK']) delete process.env[k];
after(() => rmSync(dir, { recursive: true, force: true }));

const i18n = await import('../src/engine/i18n.ts');
const { LENSES, LENS_HEADINGS, LENS_PLAIN, templateQuestion, freshQuestion } = await import('../src/engine/lenses.ts');
const compose = await import('../src/engine/compose.ts');
const { appendSources, appendGlossary, SOURCES_HEADING, FROM_YOU_HEADING, ASSUMPTIONS_HEADING, GLOSSARY_HEADING } = await import('../src/engine/report.ts');
const { COMPARISON_HEADING } = await import('../src/engine/format.ts');
const { startRun } = await import('../src/engine/run.ts');
const { readReport, readReportCanonical, readEvents } = await import('../src/engine/store.ts');

test('the language of a task: from its words, or from what the editor reported', () => {
  assert.equal(i18n.guessLang('Kto je Jana Nováková?'), 'sk');
  assert.equal(i18n.guessLang('Porovnaj zálohovacie služby pre našu kanceláriu'), 'sk');
  assert.equal(i18n.guessLang('Kdo je Jan Novák a které firmy řídí?'), 'cs');
  assert.equal(i18n.guessLang('Welche Farbe hat der Himmel?'), 'de');
  assert.equal(i18n.guessLang('Who is Jana Nováková?'), 'en');
  assert.equal(i18n.guessLang('Brad Frost'), 'en');
  assert.equal(i18n.normLang('sk-SK'), 'sk');
  assert.equal(i18n.normLang('Slovak'), 'sk');
  assert.equal(i18n.normLang('cz'), 'cs');
  assert.equal(i18n.normLang('hu'), null);
  assert.equal(i18n.settleLang('sk', 'Brad Frost'), 'sk', 'the editor saw the task');
  assert.equal(i18n.settleLang('hu', 'Who is Brad Frost?'), 'en', 'a language without a table: the guess');
  assert.equal(i18n.settleLang(undefined, 'Kto je Brad Frost?'), 'sk');
});

test('the English words in the table are the ones the engine writes', () => {
  const en = i18n.wordsOf('en');
  assert.equal(en.recommendation, compose.RECOMMENDATION_HEADING);
  assert.equal(en.notFound, compose.NOT_FOUND_HEADING);
  assert.equal(en.comparison, COMPARISON_HEADING);
  assert.equal('## ' + en.sources, SOURCES_HEADING);
  assert.equal('### ' + en.fromYou, FROM_YOU_HEADING);
  assert.equal('### ' + en.assumptions, ASSUMPTIONS_HEADING);
  assert.equal('## ' + en.terms, GLOSSARY_HEADING);
  assert.deepEqual(en.lens, LENS_HEADINGS);
  assert.deepEqual(en.lensPlain, LENS_PLAIN);
  assert.equal(en.emptySection, compose.EMPTY_SECTION);
  assert.equal(en.placeholder, compose.SECTION_PLACEHOLDER);
  assert.equal(en.noRecommendation, compose.NO_RECOMMENDATION);
  for (const l of LENSES) {
    assert.equal(templateQuestion(l.id, 'x').text, `${en.questions[l.id][0]} Topic: x`);
    assert.equal(templateQuestion(l.id, 'x', true).text, `${en.questions[l.id][1]} Topic: x`);
    for (const k of [0, 1]) assert.equal(freshQuestion(l.id, 'x', k).text, `${en.fresh[k].replace('{angle}', en.lensPlain[l.id])} Topic: x`);
  }
  const nf = compose.notFoundText(['What does it cost?'], ['research'], ['We assume the EU.'], ['Prices for 2027']);
  for (const s of [en.gaveUp, en.noSourceFor, en.notAnswered, en.assumed]) assert.ok(nf.includes(s), s);
  assert.equal(compose.notFoundText([], []), en.noGaps);
  for (const lang of i18n.LANGS) {
    const w = i18n.wordsOf(lang);
    assert.deepEqual(Object.keys(w).sort(), Object.keys(en).sort(), lang);
    assert.deepEqual(Object.keys(w.questions).sort(), Object.keys(en.questions).sort(), lang);
    for (const f of w.fresh) assert.ok(f.includes('{angle}'), lang);
  }
});

const EN_REPORT = [
  '# Kto je Jana Example',
  '',
  '## Recommendation',
  '',
  'No recommendation could be written in this round; the sections below hold the findings.',
  '',
  '## Kto je Jana Example: dizajnérka',
  '',
  'Pracuje v štúdiu [n001]. The Sources of the studio are open. Recommendation: none.',
  '',
  '## What is forecast',
  '',
  'No usable note covers this topic yet; it is not known from the sources.',
  '',
  '## What we could not find out',
  '',
  'No usable source has been found yet for: What the research says; What is forecast.',
  '',
  'The research has not answered these questions yet:',
  '',
  '- Kde študovala?',
  '',
  'We worked with these assumptions because you have not answered the questions yet:',
  '',
  '- Ide o dizajnérku.',
].join('\n');

test('a report is written in the language of the task and read back in the form the engine works with', () => {
  const notes = [
    { noteId: 'n001', title: 'Team', url: 'https://studio.example/team', verdict: 'keep' },
  ] as never;
  const full = appendGlossary(appendSources(EN_REPORT, notes, { facts: [], assumptions: [{ question: 'Ktorú myslíte?', assumption: 'Ide o dizajnérku.' }] }), [{ term: 'OSINT', explanation: 'hľadanie vo verejných zdrojoch' }] as never);
  const sk = i18n.localizeReport(full, 'sk');
  for (const h of ['## Odporúčanie', '## Čo sa predpovedá', '## Čo sa nepodarilo zistiť', '## Zdroje', '### Predpoklady', '## Vysvetlenie pojmov']) assert.ok(sk.includes(h + '\n'), h);
  assert.doesNotMatch(sk, /^#{2,3} (Recommendation|Sources|Assumptions|Terms explained|What )/m);
  assert.ok(sk.includes('V tomto kole sa nepodarilo napísať odporúčanie'));
  assert.ok(sk.includes('Túto tému zatiaľ nepokrýva žiadna použiteľná poznámka'));
  assert.ok(sk.includes('Zatiaľ sa nenašiel použiteľný zdroj pre: Čo hovorí výskum; Čo sa predpovedá.'));
  assert.ok(sk.includes('Na tieto otázky výskum zatiaľ neodpovedal:'));
  assert.ok(sk.includes('Pracovali sme s týmito predpokladmi'));
  assert.ok(sk.includes('studio.example, bez dátumu — https://studio.example/team'));
  assert.ok(sk.includes('(otázka: Ktorú myslíte?; bez odpovede)'));
  assert.ok(sk.includes('Pracuje v štúdiu [n001]. The Sources of the studio are open. Recommendation: none.'), 'text the model wrote is left alone');
  assert.ok(sk.includes('## Kto je Jana Example: dizajnérka'));
  assert.equal(i18n.localizeReport(full, 'en'), full);
  assert.equal(i18n.localizeReport(full, undefined), full);
  const back = i18n.canonicalReport(sk);
  for (const h of ['## Recommendation', '## What is forecast', '## What we could not find out', '## Sources', '### Assumptions', '## Terms explained']) assert.ok(back.includes(h + '\n'), h);
  for (const lang of ['cs', 'de'] as const) {
    const t = i18n.localizeReport(full, lang);
    assert.doesNotMatch(t, /^#{2,3} (Recommendation|Sources|Assumptions|Terms explained|What )/m, lang);
    assert.doesNotMatch(t, /No usable|The research has not|We worked with|undated|not answered\)/, lang);
  }
});

test('the closing section is recognised when the editor translated its heading, so it is not added twice', () => {
  for (const h of ['What we could not find out', 'Čo sme nezistili', 'Čo sa nám nepodarilo zistiť', 'Čo sa nepodarilo zistiť', 'Co se nepodařilo zjistit', 'Was wir nicht herausfinden konnten', 'Open questions']) {
    assert.equal(i18n.looksNotFound(h), true, h);
  }
  assert.equal(i18n.looksNotFound('Kto je Jana Example'), false);
  assert.equal(i18n.canonicalHeading('Odporúčanie'), 'Recommendation');
  assert.equal(i18n.canonicalHeading('Čo hovorí výskum'), 'What the research says');
  assert.equal(i18n.canonicalHeading('Vlastný nadpis'), 'Vlastný nadpis');
});

test('the lens questions the engine adds are asked in the language of the task', () => {
  const en = templateQuestion('research', 'Kto je Jana Example', true).text;
  const sk = i18n.localizeQuestion(en, 'sk');
  assert.match(sk, /^Ktoré menované analytické firmy, univerzity .* Téma: Kto je Jana Example$/);
  assert.equal(i18n.canonicalQuestion(sk), en);
  const again = i18n.localizeQuestion(en + ' Use a different kind of source than before.', 'sk');
  assert.match(again, /Použite iný druh zdroja než predtým\.$/);
  assert.equal(i18n.canonicalQuestion(again), en + ' Use a different kind of source than before.');
  const fresh = freshQuestion('technology', 'AI brand', 0).text;
  assert.match(i18n.localizeQuestion(fresh, 'sk'), /z tohto uhla: nové nástroje a technológie\? .* Téma: AI brand$/);
  assert.equal(i18n.canonicalQuestion(i18n.localizeQuestion(fresh, 'de')), fresh);
  assert.equal(i18n.localizeQuestion('Kde pracuje Jana Example?', 'sk'), 'Kde pracuje Jana Example?');
  assert.equal(i18n.localizeQuestion(en, 'en'), en);
});

test('a mock run of a Slovak task: Slovak headings in report.md, one closing section, English inside the engine', async () => {
  const h = startRun({ task: 'Ktoré zálohovacie služby sú vhodné pre našu malú kanceláriu?', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  for (let i = 0; i < 600 && !readEvents(h.run.id).some((e) => e.type === 'run.finished'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.run.lang, 'sk');
  const text = readReport(h.run.id);
  assert.match(text, /^## Odporúčanie$/m);
  assert.match(text, /^## Zdroje$/m);
  assert.equal((text.match(/^## Čo sa nepodarilo zistiť$/gm) ?? []).length, 1);
  assert.doesNotMatch(text, /^#{2,3} (Recommendation|Sources|What we could not find out|What leaders are doing)$/m);
  assert.match(readReportCanonical(h.run.id), /^## Recommendation$/m);
  const en = startRun({ task: 'Which backup services fit our small office?', maxRounds: 1, maxMinutes: 5, mock: true, intakeWaitSec: 0 });
  for (let i = 0; i < 600 && !readEvents(en.run.id).some((e) => e.type === 'run.finished'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(readReport(en.run.id), /^## Recommendation$/m);
});
