// The reader's own highlights and notes: anchoring (the pure resolver), the report model, both Markdown exports,
// and the validation of what the browser may save. No server here; the routes are in annotations-routes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLOURS, LIMITS, buildModel, canon, collapseWs, makeAnchor, makeSectionAnchor, resolveAll, resolveAnchor, resolveSection } from '../web/annot.js';
import { highlightRanges, parseReport, quoteParts } from '../web/annot-md.js';
import { AnnotationError, buildNotesMd, buildReportWithNotes, emptyDoc, escapeMd, validateInput } from '../src/engine/annotations.ts';

/** a model from plain paragraphs: [heading, [paragraphs]] */
function model(...secs: Array<[string, string[]]>) {
  const blocks: Array<{ text: string; section: number }> = [];
  secs.forEach(([, ps], i) => ps.forEach((t) => blocks.push({ text: t, section: i })));
  return buildModel(blocks, secs.map(([heading]) => ({ heading })));
}
const at = (m: { text: string }, s: string, from = 0) => {
  const i = m.text.indexOf(s, from);
  assert.ok(i >= 0, 'test text not found: ' + s);
  return [i, i + s.length] as const;
};

// ---- the resolver ----

test('resolver: an exact quote is found where it was made', () => {
  const m = model(['Costs', ['The workstation costs 3000 euros. It pays back in seven months.']], ['Risks', ['Prompt injection is real.']]);
  const [s, e] = at(m, 'pays back in seven months');
  const a = makeAnchor(m, s, e)!;
  assert.equal(a.quote, 'pays back in seven months');
  assert.equal(a.heading, 'Costs');
  assert.equal(a.occurrence, 0);
  const hit = resolveAnchor(m, a)!;
  assert.deepEqual([hit.start, hit.end, hit.how, hit.moved], [s, e, 'exact', false]);
});

test('resolver: changed whitespace, a merged paragraph and quote marks still match', () => {
  const old = model(['A', ['First paragraph ends here.', 'Second paragraph starts here.']]);
  const [s, e] = at(old, 'ends here.\nSecond paragraph');
  const a = makeAnchor(old, s, e)!;
  assert.ok(a.quote.includes('\n'), 'a quote over two paragraphs keeps the line break');
  // the new version has one paragraph, and different spacing
  const merged = model(['A', ['First paragraph ends   here. Second\tparagraph starts here.']]);
  assert.equal(merged.text.includes('  '), true, 'this model was built without collapsing');
  // the reader collapses whitespace before it makes the model
  const clean = model(['A', [collapseWs('First paragraph ends   here. Second\tparagraph starts here.').text]]);
  const hit = resolveAnchor(clean, a)!;
  assert.equal(clean.text.slice(hit.start, hit.end), 'ends here. Second paragraph');
  // quotes and dashes
  const m1 = model(['A', ['He said “it works” – and it did.']]);
  const a1 = makeAnchor(m1, ...at(m1, '“it works” – and'))!;
  const m2 = model(['A', ['He said "it works" - and it did.']]);
  const h2 = resolveAnchor(m2, a1)!;
  assert.equal(h2.how, 'loose');
  assert.equal(m2.text.slice(h2.start, h2.end), '"it works" - and');
});

test('resolver: duplicate sentences are told apart by section, then by context, then by occurrence', () => {
  const s = 'It depends on the workload.';
  const m = model(['One', [`Alpha before. ${s} Alpha after.`]], ['Two', [`Beta before. ${s} Beta after.`, `${s}`]]);
  // the second sentence of section Two, by heading and context
  const [i2] = at(m, s, m.text.indexOf('Beta before.'));
  const a = makeAnchor(m, i2, i2 + s.length)!;
  assert.equal(a.heading, 'Two');
  assert.equal(resolveAnchor(m, a)!.start, i2);
  // same text twice in one section: the context decides
  const [i3] = at(m, s, m.text.lastIndexOf(s));
  const a3 = makeAnchor(m, i3, i3 + s.length)!;
  assert.equal(a3.occurrence, 2);
  assert.equal(resolveAnchor(m, a3)!.start, i3);
  // context gone, heading gone: the occurrence number is the last tie-breaker
  const bare = { quote: s, prefix: '', suffix: '', heading: '', occurrence: 1 };
  assert.equal(resolveAnchor(m, bare)!.start, i2);
  assert.equal(resolveAnchor(m, { ...bare, occurrence: 0 })!.start, m.text.indexOf(s));
  // the section is renamed, the surrounding text is the same: still the right one
  const m2 = model(['Uno', [`Alpha before. ${s} Alpha after.`]], ['Dos', [`Beta before. ${s} Beta after.`, `${s}`]]);
  const h = resolveAnchor(m2, a)!;
  assert.equal(m2.text.slice(h.start - 13, h.start), 'Beta before. ');
});

test('resolver: text that moved to another section is found and marked as moved', () => {
  const m = model(['Costs', ['The licence is free for small studios.']], ['Risks', ['Other.']]);
  const a = makeAnchor(m, ...at(m, 'licence is free'))!;
  const moved = model(['Costs', ['Something else.']], ['Risks', ['Other.', 'The licence is free for small studios.']]);
  const hit = resolveAnchor(moved, a)!;
  assert.equal(hit.moved, true);
  assert.equal(hit.heading, 'Risks');
  assert.equal(moved.text.slice(hit.start, hit.end), 'licence is free');
});

test('resolver: text that is gone is not found, never guessed', () => {
  const m = model(['Costs', ['The licence is free for small studios.']]);
  const a = makeAnchor(m, ...at(m, 'licence is free'))!;
  assert.equal(resolveAnchor(model(['Costs', ['The licence costs money now.']]), a), null);
  assert.equal(resolveAnchor(model(['Costs', []]), a), null);
  assert.equal(resolveAnchor(m, { quote: '   ', prefix: '', suffix: '', heading: '', occurrence: 0 }), null);
  assert.equal(makeAnchor(m, 3, 3), null);
  assert.equal(makeAnchor(m, 0, 2000), null);
});

test('resolver: heading notes follow the name and the nth section of that name', () => {
  const m = model(['Costs', ['x']], ['Risks', ['y']], ['Costs', ['z']]);
  const a2 = makeSectionAnchor(m, 2)!;
  assert.deepEqual(a2, { heading: 'Costs', occurrence: 1 });
  assert.equal(resolveSection(m, a2), 2);
  assert.equal(resolveSection(model(['Risks', ['y']]), a2), -1);
  assert.equal(resolveSection(model(['costs', ['z']]), { heading: 'Costs', occurrence: 0 }), 0);
});

test('resolveAll: document order, notes that are not found last', () => {
  const m = model(['A', ['one two three four']], ['B', ['five six']]);
  const mk = (id: string, q: string, kind = 'highlight') => ({ id, kind, anchor: kind === 'section' ? { heading: q, occurrence: 0 } : { quote: q, prefix: '', suffix: '', heading: '', occurrence: 0 }, createdAt: '2026-01-01T00:00:00Z', note: '', colour: 'yellow', updatedAt: '' });
  const r = resolveAll(m, [mk('c', 'five'), mk('x', 'gone words'), mk('a', 'three'), mk('s', 'B', 'section'), mk('b', 'one')]);
  assert.deepEqual(r.map((x: { a: { id: string } }) => x.a.id), ['b', 'a', 's', 'c', 'x']);
  assert.deepEqual(r.map((x: { found: boolean }) => x.found), [true, true, true, true, false]);
});

// ---- the model of a report ----

const REPORT = `# The title

An intro with **bold text** and a claim [n001, n2].

## Costs

- First item with *emphasis* and a [link](https://example.com/a) inside [n003].
- Second item.

Para one is here
and continues here.

> A quoted line.

## Terms explained

**Model**: a thing.

## Sources

- [n001] Source one https://example.com

### From you

- [c001] I said this.
`;

test('model: paragraphs and list items only; no title, no headings, no Sources; citations as their id', () => {
  const p = parseReport(REPORT);
  assert.equal(p.title, 'The title');
  assert.deepEqual(p.model.sections.map((s: { heading: string }) => s.heading), ['Costs', 'Terms explained']);
  assert.equal(p.model.text, [
    'An intro with bold text and a claim n001 n002.',
    'First item with emphasis and a link inside n003.',
    'Second item.',
    'Para one is here and continues here.',
    'A quoted line.',
    'Model: a thing.',
  ].join('\n'));
  assert.equal(p.model.blocks[0].section, -1);
  assert.equal(p.model.blocks[1].section, 0);
  assert.equal(p.model.blocks[5].section, 1);
});

test('model: a "you" marker reads "you", code stays as written, bold inside links is followed', () => {
  const p = parseReport('## S\n\nSaid [c001] and `x < y` and [**b** c](https://e.org/x).\n');
  assert.equal(p.model.text, 'Said you and x < y and b c.');
});

test('highlight ranges: split at format boundaries so ==...== always nests', () => {
  const p = parseReport('## S\n\nA **bold part** and plain.\n');
  const t = p.model.text; // "A bold part and plain."
  const r1 = highlightRanges(p, t.indexOf('bold part'), t.indexOf('bold part') + 9);
  assert.equal(p.src.slice(r1[0].from, r1[0].to), '**bold part**');
  const r2 = highlightRanges(p, t.indexOf('part and'), t.indexOf('part and') + 8);
  // starts inside the bold text: the marks wrap the inside of the bold, then the plain text after it
  assert.deepEqual(r2.map((r: { from: number; to: number }) => p.src.slice(r.from, r.to)), ['part', 'and']);
});

test('quoteParts: plain text with citations as [n001]', () => {
  const p = parseReport('## S\n\nA claim **here** [n1] is made.\n\nNext paragraph.\n');
  const t = p.model.text;
  const parts = quoteParts(p, t.indexOf('claim'), t.indexOf('Next') + 4);
  assert.deepEqual(parts, ['claim here [n001] is made.', 'Next']);
});

// ---- exports ----

const A = (id: string, kind: string, anchor: object, note = '', colour = 'yellow', at = '2026-12-10T09:00:00.000Z') => ({ id, kind, anchor, colour, note, createdAt: at, updatedAt: at });
const doc = (annotations: object[], reportNote = '') => ({ ...emptyDoc(), rev: 1, updatedAt: '2026-12-10T10:00:00.000Z', reportNote, annotations } as ReturnType<typeof emptyDoc>);
const info = { id: '20261210-100000-abcd', title: 'The title', task: 'What is the thing?', startedAt: '2026-12-09T08:00:00.000Z' };
const hl = (p: ReturnType<typeof parseReport>, quote: string, note = '', extra: Record<string, unknown> = {}) => {
  const i = p.model.text.indexOf(quote);
  assert.ok(i >= 0, quote);
  return A('id' + Math.random().toString(36).slice(2, 8), 'highlight', makeAnchor(p.model, i, i + quote.length), note, 'yellow', ...(extra.at ? [extra.at as string] : []));
};

test('report export: ==marks== around the text, citations kept, note after its paragraph, Sources untouched', () => {
  const p = parseReport(REPORT);
  const out = buildReportWithNotes(REPORT, doc([hl(p, 'bold text and a claim n001 n002.', 'check this *one*')]));
  assert.match(out, /^<!-- My highlights are marked ==like this==/);
  assert.ok(out.includes('An intro with ==**bold text** and a claim [n001, n2].=='), out);
  assert.ok(out.includes('==**bold text** and a claim [n001, n2].==\n\n> Note: check this \\*one\\*\n\n## Costs'), out);
  assert.ok(out.endsWith('- [c001] I said this.\n'), 'the Sources section is exactly as it was');
  assert.ok(out.includes('## Sources\n\n- [n001] Source one https://example.com\n\n### From you'));
});

test('report export: a highlight inside a list item, with the note after the whole list', () => {
  const p = parseReport(REPORT);
  const out = buildReportWithNotes(REPORT, doc([hl(p, 'Second item', 'in a list')]));
  assert.ok(out.includes('- ==Second item==.\n\n> Note: in a list\n\nPara one is here'), out);
  assert.ok(out.includes('- First item with *emphasis*'), 'the first item is not touched');
});

test('report export: one highlight over two paragraphs, overlapping and adjacent highlights', () => {
  const p = parseReport(REPORT);
  const two = hl(p, 'continues here.\nA quoted', 'two blocks');
  const out = buildReportWithNotes(REPORT, doc([two]));
  assert.ok(out.includes('and ==continues here.=='), out);
  assert.ok(out.includes('> ==A quoted== line.'), out);
  // overlapping and touching ranges become one ==...==, each note stays
  const a = hl(p, 'First ite', 'n-a');
  const b = hl(p, 'm with emphasis and a link', 'n-b');
  const c = hl(p, 'link inside n003', 'n-c');
  const o2 = buildReportWithNotes(REPORT, doc([a, b, c]));
  assert.ok(o2.includes('- ==First item with *emphasis* and a [link](https://example.com/a) inside [n003]=='), o2);
  assert.equal((o2.match(/> Note: n-/g) || []).length, 3);
  assert.equal(o2.includes('===='), false);
});

test('report export: a note on a section heading and on the whole report', () => {
  const p = parseReport(REPORT);
  const sec = A('sec00001', 'section', makeSectionAnchor(p.model, 0), 'about costs');
  const out = buildReportWithNotes(REPORT, doc([sec], 'overall: good'));
  assert.ok(out.includes('# The title\n\n> Note: overall: good\n\nAn intro'), out);
  assert.ok(out.includes('## Costs\n\n> Note: about costs\n\n- First item'), out);
});

test('report export: notes that are not found go to the end, the report is otherwise unchanged', () => {
  const gone = A('gone0001', 'highlight', { quote: 'a sentence that was removed', prefix: '', suffix: '', heading: 'Costs', occurrence: 0 }, 'my thought');
  const out = buildReportWithNotes(REPORT, doc([gone]));
  assert.ok(out.includes('## My notes that could not be placed'));
  assert.ok(out.includes('> a sentence that was removed\n\n> Note: my thought'));
  assert.ok(out.replace(/\n\n## My notes that could not be placed[\s\S]*$/, '\n').endsWith(REPORT));
});

test('notes.md: title, task, dates, whole-report note, sections in order, quotes with notes, not found at the end', () => {
  const p = parseReport(REPORT);
  const a1 = hl(p, 'Second item', 'a # note with *stars* and [brackets] and <b>html</b>\nsecond line', { at: '2026-12-10T09:00:00.000Z' });
  const a2 = hl(p, 'bold text and a claim n001 n002', '');
  const a3 = hl(p, 'Model: a thing.', 'terms');
  const gone = A('gone0001', 'highlight', { quote: 'removed text', prefix: '', suffix: '', heading: 'Costs', occurrence: 0 }, 'lost note');
  const out = buildNotesMd(info, REPORT, doc([a3, gone, a1, a2], 'The whole thing is useful.'));
  const order = ['# My notes: The title', 'Task: What is the thing?', 'notes saved 2026-12-10', '## My notes on the whole report', 'The whole thing is useful.', '## Before the first section', '> bold text and a claim [n001, n002]', '## Costs', '> Second item', '## Terms explained', '> Model: a thing.', '## Not found in this version of the report', '> removed text', 'lost note'];
  let from = 0;
  for (const s of order) {
    const i = out.indexOf(s, from);
    assert.ok(i >= from, `"${s}" should come after position ${from} in:\n${out}`);
    from = i;
  }
  assert.ok(out.includes('a \\# note') === false, 'a # in the middle of a line needs no escape');
  assert.ok(out.includes('with \\*stars\\* and \\[brackets\\] and \\<b\\>html\\</b\\>  \nsecond line'), out);
  assert.ok(out.includes('*Highlighted 2026-12-10 · yellow*'));
});

test('notes.md: empty and a damaged anchor never throw', () => {
  const out = buildNotesMd(info, REPORT, doc([]));
  assert.match(out, /Nothing here yet/);
  assert.doesNotThrow(() => buildNotesMd(info, '', doc([A('abcdef1', 'highlight', { quote: 'x', prefix: '', suffix: '', heading: '', occurrence: 0 })])));
  assert.doesNotThrow(() => buildReportWithNotes('', doc([A('abcdef1', 'section', { heading: 'x', occurrence: 0 }, 'n')])));
});

test('escapeMd: nothing in a note can start Markdown structure', () => {
  assert.equal(escapeMd('# h\n- a\n1. b\n> q\n+ p'), '\\# h\n\\- a\n1\\. b\n\\> q\n\\+ p');
  assert.equal(escapeMd('a ==b== `c` _d_ [e] <f> | ~g~ & \\'), 'a =\\=b=\\= \\`c\\` \\_d\\_ \\[e\\] \\<f\\> \\| \\~g\\~ \\& \\\\');
});

// ---- validation ----

const good = (o: object = {}) => ({ id: 'abcdef12', kind: 'highlight', colour: 'green', note: 'n', anchor: { quote: 'q', prefix: 'p', suffix: 's', heading: 'H', occurrence: 0 }, ...o });
const bad = (body: unknown, re: RegExp, status = 400, existing = emptyDoc()) => assert.throws(() => validateInput(body, existing), (e: unknown) => e instanceof AnnotationError && e.status === status && re.test(e.message));

test('validation: types, lengths, limits, colours, ids', () => {
  const ok = validateInput({ reportNote: 'x', annotations: [good()] }, emptyDoc(), '2026-01-01T00:00:00.000Z');
  assert.equal(ok.rev, 1);
  assert.equal(ok.annotations[0].createdAt, '2026-01-01T00:00:00.000Z');
  bad(null, /JSON object/);
  bad([], /JSON object/);
  bad({ annotations: 'x' }, /array/);
  bad({ reportNote: 5, annotations: [] }, /reportNote/);
  bad({ reportNote: 'x'.repeat(LIMITS.reportNote + 1), annotations: [] }, /reportNote/);
  bad({ annotations: [good({ note: 'x'.repeat(LIMITS.note + 1) })] }, /note must be at most 5000/);
  validateInput({ annotations: [good({ note: 'x'.repeat(LIMITS.note) })] }, emptyDoc());
  bad({ annotations: [good({ anchor: { quote: 'x'.repeat(LIMITS.quote + 1), heading: 'H' } })] }, /quote must be at most 2000/);
  bad({ annotations: [good({ anchor: { quote: '  ', heading: 'H' } })] }, /quote must not be empty/);
  bad({ annotations: [good({ anchor: { heading: 'H' } })] }, /quote must be a string/);
  bad({ annotations: [good({ colour: 'red' })] }, /colour must be one of/);
  bad({ annotations: [good({ colour: 3 })] }, /colour/);
  bad({ annotations: [good({ id: 'a b' })] }, /id must be/);
  bad({ annotations: [good({ id: '../../etc' })] }, /id must be/);
  bad({ annotations: [good(), good()] }, /used twice/);
  bad({ annotations: [good({ kind: 'other' })] }, /kind/);
  bad({ annotations: [good({ anchor: { quote: 'q', heading: 'H', occurrence: -1 } })] }, /occurrence/);
  bad({ annotations: [good({ anchor: { quote: 'q', heading: 'H', occurrence: 1.5 } })] }, /occurrence/);
  bad({ annotations: [good({ anchor: { quote: 'q', heading: 'x'.repeat(LIMITS.heading + 1) } })] }, /heading/);
  bad({ annotations: [good({ kind: 'section', anchor: { heading: ' ' } })] }, /heading must not be empty/);
  bad({ annotations: ['x'] }, /must be an object/);
  bad({ annotations: Array.from({ length: LIMITS.annotations + 1 }, (_, i) => good({ id: 'id' + String(i).padStart(6, '0') })) }, /at most 500/);
  const many = validateInput({ annotations: Array.from({ length: LIMITS.annotations }, (_, i) => good({ id: 'id' + String(i).padStart(6, '0') })) }, emptyDoc());
  assert.equal(many.annotations.length, 500);
  assert.deepEqual(COLOURS, ['yellow', 'green', 'blue', 'pink']);
});

test('validation: unknown fields are dropped, NUL removed, times are the server\'s, rev guards two tabs', () => {
  const t0 = '2026-01-01T00:00:00.000Z';
  const t1 = '2026-01-02T00:00:00.000Z';
  const first = validateInput({ annotations: [{ ...good({ note: 'a\u0000b' }), createdAt: '1999', evil: 1, anchor: { ...good().anchor, junk: 2 } }] }, emptyDoc(), t0);
  assert.equal(first.annotations[0].note, 'ab');
  assert.deepEqual(Object.keys(first.annotations[0]).sort(), ['anchor', 'colour', 'createdAt', 'id', 'kind', 'note', 'updatedAt']);
  assert.deepEqual(Object.keys(first.annotations[0].anchor).sort(), ['heading', 'occurrence', 'prefix', 'quote', 'suffix']);
  assert.equal(first.annotations[0].createdAt, t0);
  const same = validateInput({ rev: 1, annotations: [first.annotations[0]] }, first, t1);
  assert.equal(same.rev, 1);
  assert.equal(same.annotations[0].updatedAt, t0, 'unchanged: updatedAt stays');
  const edited = validateInput({ rev: 1, annotations: [{ ...first.annotations[0], note: 'changed' }] }, first, t1);
  assert.equal(edited.rev, 2);
  assert.equal(edited.annotations[0].createdAt, t0);
  assert.equal(edited.annotations[0].updatedAt, t1);
  bad({ rev: 0, annotations: [] }, /changed somewhere else/, 409, first);
  bad({ rev: 'x', annotations: [] }, /rev/);
});
