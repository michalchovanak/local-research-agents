// Deterministic fake provider: no network, no model. Emits the same events as a real run.
// LRA_MOCK_SPEED scales the pauses (default 1 = 300-900 ms per step; tests use a tiny value).

import { docLabel, isDocUrl, passageAsPage, searchDocs } from './docs.ts';
import { firstLookEnabled, firstLookQueries, mergeFirstLook, subjectOf } from './firstlook.ts';
import { LENS_HEADINGS, LENS_IDS, activeLenses, freshQuestion, lensesCited, templateQuestion, underCovered } from './lenses.ts';
import type { Ctx, Provider, Question, Review, SourceType } from './types.ts';
import type { RawAsked, RawTriage } from './human.ts';

// one in six mock notes comes from an aggregator, so the engine's rules produce a few weak notes among many kept ones
const MOCK_SOURCES: SourceType[] = ['primary', 'publication', 'primary', 'publication', 'primary', 'aggregator'];

function short(task: string, n = 60): string {
  const t = task.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

/**
 * The mock asks the requester questions only when LRA_MOCK_ASK=1 (so every other mock run behaves exactly as before):
 * intake: budget and team size; later rounds: region; after the verdict: tools already in use. The engine drops the ones the
 * task or the facts already answer.
 */
const MOCK_QUESTIONS: Record<string, RawAsked[]> = {
  intake: [
    { question: 'What is your monthly budget for these tools?', why: 'The budget decides which tools are even an option.', assumption: 'We assume up to 100 EUR per month.', options: ['Up to 50 EUR per month', 'Up to 100 EUR per month', 'Up to 500 EUR per month', 'No fixed budget'] },
    { question: 'How many people will use them?', why: 'Per-seat prices change the ranking.', assumption: 'We assume a team of up to 5 people.', options: ['Just me', 'Up to 5 people', 'More than 5 people'] },
  ],
  round: [{ question: 'Which country or region do you sell in?', why: 'Pricing, tax and availability differ by region.', assumption: 'We assume the European Union.', options: ['European Union', 'United States', 'Worldwide'] }],
  verdict: [{ question: 'Which tools do you already use?', why: 'Tools that fit your existing setup are cheaper to adopt.', assumption: 'We assume you use no specialised tool yet.', options: [] }],
};

/** wording of the mock's follow-up questions: twelve different questions, so that three rounds never repeat one */
const FOLLOWUP_BANK = [
  'Which named author wrote the report behind {id}, and what else did that author publish?',
  'How were the figures in {id} measured, and which independent reviewers checked them?',
  'What did critics or competitors reply publicly to the claim in {id}?',
  'Which dataset or survey sample does {id} rely on, and who paid for it?',
  'When was the page behind {id} last updated, and what changed since the earlier version?',
  'Which regulators or standards bodies comment on the issue raised in {id}?',
  'What pricing tiers or licence terms are linked from the source of {id}?',
  'Which conference talk or interview explains the background of {id} in the speaker\'s own words?',
  'Where does the source of {id} disagree with industry analysts, and on which numbers?',
  'What case studies with named customers support the statement in {id}?',
  'Which earlier version or archived copy of the source of {id} shows a different claim?',
  'What does the documentation or changelog cited around {id} say about limits and known bugs?',
];

export function createMockProvider(): Provider {
  let tick = 0;
  const docTaken = new Set<string>();
  const pause = (ctx: Ctx) => {
    const speed = Number(process.env.LRA_MOCK_SPEED ?? '1');
    const ms = 300 + ((tick++ * 137) % 601);
    return ctx.sleep(Number.isFinite(speed) ? ms * speed : ms);
  };

  return {
    // only a "who is / what is" task gets a first look here, so the scripted runs of the other tests keep their shape
    async firstLook(ctx) {
      const subject = subjectOf(ctx.task);
      if (!subject || !firstLookEnabled()) return null;
      ctx.status('editor', 'Taking a first look at what the web has');
      await pause(ctx);
      const queries = firstLookQueries(ctx.task);
      return mergeFirstLook(queries, [[
        { title: `${subject} - profile`, url: 'https://example.org/people/subject', snippet: `${subject} works as a designer in a small studio.` },
        { title: `${subject} (another one)`, url: 'https://example.net/other', snippet: `A different ${subject}, a football coach.` },
      ]]);
    },

    async plan(ctx) {
      ctx.status('editor', 'Splitting the task into questions');
      await pause(ctx);
      const subject = subjectOf(ctx.task);
      if (subject) {
        ctx.kind = 'lookup';
        return [
          { text: `Who is ${subject}, and what do their own pages say about them?`, lens: 'practice' },
          { text: `Which different people called ${subject} do public pages show, and what tells them apart?`, lens: 'practice' },
        ];
      }
      const t = short(ctx.task);
      const asks: Record<string, string> = {
        practice: `Which leading organisations and named practitioners already work on "${t}", and what do they publish about it?`,
        research: `Which studies or reports with numbers exist about "${t}"?`,
        technology: `What new tools or capabilities are relevant to "${t}", and what do they do?`,
        forecast: `What do named analysts predict for "${t}" over the next three years?`,
        economics: `What do costs, prices and measured savings look like for "${t}"?`,
        risks: `What failures, limits and counter-arguments are documented for "${t}"?`,
      };
      // the requester's focus: a lens to go deeper on gets a second question about the newest developments, a lens to keep brief keeps one
      return LENS_IDS.flatMap((lens): Question[] => (ctx.focus?.[lens] === 'more' ? [{ text: asks[lens], lens }, freshQuestion(lens, ctx.task, 1)] : [{ text: asks[lens], lens }]));
    },

    async next(ctx, input) {
      ctx.status('editor', 'Planning the next questions');
      await pause(ctx);
      const out: Question[] = underCovered(input.coverage, ctx.focus).map((lens) => templateQuestion(lens, ctx.task));
      const pick = activeLenses(ctx.focus);
      input.missing.forEach((m, i) => out.push({ text: m, lens: pick[(ctx.round + i) % pick.length] }));
      for (const [lens, mode] of Object.entries(ctx.focus ?? {})) if (mode === 'more') out.push(freshQuestion(lens, ctx.task, ctx.round));
      // open threads (notes the report left out): one extra question about the first one, so the next round visibly picks it up
      if (input.threads?.length && out.length < 6) out.push({ text: `Which independent source confirms or extends this open thread: ${input.threads[0].replace(/\s+/g, ' ').slice(0, 90)}?`, lens: LENS_IDS[ctx.round % LENS_IDS.length] });
      return out.slice(0, 6);
    },

    async scout(ctx, agent, questions, opts) {
      // same shape as the real harvest: 3 queries -> extra sources -> the pick -> fetch each page -> note (or a "no note" reason)
      const chase = !!opts?.followup;
      const own: string[] = [];
      if (!chase && ctx.docs?.passages.length) {
        // the requester's documents first, as the real scout does: one passage per scout, each passage once
        for (const n of ctx.notes()) if (isDocUrl(n.url)) docTaken.add(n.url);
        const taken = docTaken;
        const p = searchDocs(ctx.docs, [ctx.task, ...questions.map((q) => q.text)], 1, taken)[0] ?? ctx.docs.passages.find((x) => !taken.has(x.url));
        if (p) {
          docTaken.add(p.url); // claimed before the first await, so the other scout takes another passage
          const page = passageAsPage(p);
          await ctx.callTool(agent, 'fetch_page', p.url, async () => ({ ok: true, summary: `${page.title} (${page.text.length} chars)`, text: '' }));
          const first = page.text.split(/(?<=[.!?])\s+/)[0].replace(/\s+/g, ' ').slice(0, 300);
          own.push(ctx.saveNote(agent, { title: `Your document: ${page.title}`, url: p.url, lens: questions[0].lens, sourceType: 'primary', published: null, quote: first, body: `Question: ${questions[0].text}\n\nFrom your document ${docLabel(p.url)}: ${first}` }).noteId);
        }
      }
      const count = chase ? questions.length : 3;
      const saved: string[] = [];
      for (let k = 0; k < count; k++) {
        const q = chase ? questions[k] : questions[(k + (agent === 'scout-a' ? 0 : 1)) % questions.length];
        const tag = chase ? 'f' : '';
        ctx.status(agent, `Planning searches for a ${q.lens} question`);
        for (const [i, angle] of ['', 'report', 'interview'].entries()) {
          const query = `${short(ctx.task, 40)} ${angle} ${k + 1}`.replace(/\s+/g, ' ').trim();
          ctx.status(agent, `Searching: ${query}`.slice(0, 80));
          await ctx.callTool(agent, 'web_search', query, async () => {
            await pause(ctx);
            return { ok: true, summary: `${5 + i} results`, text: 'mock results' };
          });
        }
        if (q.lens === 'research' || q.lens === 'technology') {
          await ctx.callTool(agent, 'web_search', `arXiv: ${short(ctx.task, 30)}`, async () => {
            await pause(ctx);
            return { ok: true, summary: '3 results', text: 'mock results' };
          });
        }
        ctx.say(agent, `Reading 2 of 12 candidates for the ${q.lens} question:\n1. Mock source ${k + 1} (example.org)\n2. Mock source ${k + 1}b (example.net)`);
        const url = `https://example.org/mock/r${ctx.round}-${agent}-${tag}${k + 1}`;
        ctx.status(agent, `Reading ${url.replace('https://', '')}`.slice(0, 80));
        await ctx.callTool(agent, 'fetch_page', url, async () => {
          await pause(ctx);
          return { ok: true, summary: `Mock page ${k + 1} (1200 chars)`, text: 'mock page' };
        });
        ctx.status(agent, 'Saving a note');
        const note = ctx.saveNote(agent, {
          title: chase ? `Mock deeper finding r${ctx.round}.${agent === 'scout-a' ? 'A' : 'B'}${tag}${k + 1} (${q.lens})` : `Mock finding r${ctx.round}.${agent === 'scout-a' ? 'A' : 'B'}${k + 1} (${q.lens})`,
          url,
          lens: q.lens,
          ...(q.followupOf ? { followupOf: q.followupOf } : {}),
          sourceType: MOCK_SOURCES[(ctx.round + k + (agent === 'scout-a' ? 0 : 2)) % MOCK_SOURCES.length],
          vendorClaim: k === 2 && agent === 'scout-b' && ctx.round === 1,
          published: `${new Date().getFullYear()}-${String(1 + ((ctx.round + k) % 12)).padStart(2, '0')}`,
          body:
            `Question: ${q.text}\n\nMock summary: this source describes an aspect of "${short(ctx.task)}". ` +
            `Key fact ${ctx.round}.${k + 1}: a plausible but fictional detail used to exercise the pipeline.`,
        });
        saved.push(note.noteId);
        await pause(ctx);
        // the second pick of the first question yields no note, with a visible reason
        if (k === 0 && !chase) {
          const second = `https://example.net/mock/r${ctx.round}-${agent}-skip`;
          await ctx.callTool(agent, 'fetch_page', second, async () => {
            await pause(ctx);
            return { ok: true, summary: 'Mock page (800 chars)', text: 'mock page' };
          });
          ctx.toolResult(agent, 'save_note', false, 'no note: page has nothing on the question (example.net)');
        }
      }
      if (chase) return `I chased ${questions.length} follow-up question(s) and saved ${saved.join(', ')}.`;
      for (const q of questions) ctx.onQuestionDone?.(agent, q);
      // one lead follow-up on a lead found on the first page of this round (one hop only): 1 search + 1 page
      const first = ctx.notes().find((n) => n.noteId === saved[0]);
      if (first) {
        const lead = `Mock Institute report ${ctx.round}${agent === 'scout-a' ? 'A' : 'B'}`;
        ctx.status(agent, `Following a lead: ${lead}`.slice(0, 80));
        await ctx.callTool(agent, 'web_search', lead, async () => {
          await pause(ctx);
          return { ok: true, summary: '4 results', text: 'mock results' };
        });
        const url = `https://example.org/mock/lead-r${ctx.round}-${agent}`;
        await ctx.callTool(agent, 'fetch_page', url, async () => {
          await pause(ctx);
          return { ok: true, summary: 'Mock lead page (900 chars)', text: 'mock page' };
        });
        const note = ctx.saveNote(agent, {
          title: `Mock follow-up r${ctx.round}.${agent === 'scout-a' ? 'A' : 'B'} on ${lead}`,
          url,
          lens: first.lens ?? questions[0].lens,
          sourceType: 'primary',
          published: `${new Date().getFullYear()}-0${1 + (ctx.round % 9)}`,
          body: `Question: ${first.lens}\n\nMock summary: the named report behind the first source of this round. Key fact ${ctx.round}.L: a plausible but fictional figure.`,
        });
        saved.push(note.noteId);
        await pause(ctx);
      }
      return `I saved ${saved.length} notes (${saved.join(', ')}) on: ${questions.map((q) => q.text.slice(0, 50)).join(' / ')}. One page gave no note.`;
    },

    async followups(ctx, agent, input) {
      // deterministic: one question each about the first two notes of the scout's round; the wording differs by round, scout and note
      ctx.status(agent, 'Looking for follow-up questions');
      await pause(ctx);
      return input.notes.slice(0, 2).map((n, i) => ({
        fromNoteId: n.noteId,
        question: FOLLOWUP_BANK[((ctx.round - 1) * 4 + (agent === 'scout-a' ? 0 : 2) + i) % FOLLOWUP_BANK.length].replace('{id}', n.noteId),
      }));
    },

    async moderate(ctx, input) {
      ctx.status('skeptic', 'Checking the drawer for unused notes');
      await pause(ctx);
      // deterministic: the first note is a new fact for its own lens section, the second disagrees with the report, the third goes to a new section
      const heads = new Set(input.sections.map((s) => s.heading));
      const [a, b, c] = input.notes;
      const picks = [];
      if (a) picks.push({ noteId: a.noteId, kind: 'fact', section: (a.lens && LENS_HEADINGS[a.lens]) || input.sections[0]?.heading || 'new', reason: 'It names a figure that no section of the report uses.' });
      if (b) picks.push({ noteId: b.noteId, kind: 'contradiction', section: (b.lens && heads.has(LENS_HEADINGS[b.lens]) && LENS_HEADINGS[b.lens]) || input.sections[0]?.heading || 'new', reason: 'It gives a different figure than the report does.' });
      if (c && input.max >= 3 && heads.size < 7) picks.push({ noteId: c.noteId, kind: 'consequence', section: 'new', heading: 'Further angles', reason: 'It draws a consequence that no section mentions.' });
      return { picks, later: input.notes.slice(3, 4).map((n) => ({ noteId: n.noteId, reason: 'Relevant, but it needs a second source first.' })) };
    },

    async review(ctx, notes) {
      const out: Review[] = [];
      const all = ctx.notes();
      for (const n of notes) {
        await pause(ctx);
        const idx = all.findIndex((x) => x.noteId === n.noteId);
        // the skeptic only answers three questions; the engine derives keep/weak/reject (the first notes: off topic at 8, duplicate at 15, no claim at 19)
        const dup = idx === 15 ? all[0]?.noteId ?? null : null;
        out.push({
          noteId: n.noteId,
          onTopic: idx !== 8,
          duplicateOf: dup && dup !== n.noteId ? dup : null,
          hasCheckableClaim: idx !== 19,
          reason: idx === 8 ? 'Off topic.' : idx === 15 ? 'Repeats the first note.' : idx === 19 ? 'Nothing that can be checked.' : 'Specific and consistent with the other notes.',
        });
      }
      return out;
    },

    async outline(ctx, notes, _input) {
      ctx.status('editor', 'Outlining the report');
      await pause(ctx);
      return {
        title: `Report: ${short(ctx.task, 80)}`,
        sections: [
          ...LENS_IDS.map((lens) => ({ heading: LENS_HEADINGS[lens], noteIds: notes.filter((n) => n.lens === lens).map((n) => n.noteId) })),
          { heading: 'What we could not find out', noteIds: [] },
        ],
      };
    },

    async section(ctx, input) {
      await pause(ctx);
      if (input.table) {
        const rows = input.notes.slice(0, 5).map((n, i) => `| Option ${String.fromCharCode(65 + i)} | ${n.title.slice(0, 40).replace(/\|/g, '/')} [${n.noteId}] | ${i % 2 ? 'not stated' : `${(i + 1) * 10} EUR a month [${n.noteId}]`} |`);
        return ['| Option | What the source says | Price |', '| --- | --- | --- |', ...rows].join('\n');
      }
      // every 7th note id is left out of the first draft (so the moderator has something to find); a note the moderator added is always used
      const added = new Set((input.hints ?? []).map((x) => x.noteId));
      const left = input.notes.filter((n) => added.has(n.noteId) || Number(n.noteId.slice(1)) % 7 !== 0);
      const used = left.length ? left : input.notes.slice(0, 1);
      const lines = used.map((n) => `${n.title}: ${n.body.split('\n').pop()?.slice(0, 140) ?? ''} [${n.noteId}]${n.weakReasons?.length ? ` (according to the source; ${n.weakReasons.join(', ')})` : ''}`);
      const ins = ctx.human?.().instructionsFor(input.heading) ?? [];
      // the same background sentence with the same citation in every section: the repeated-sentence pass keeps it in the first one only
      const shared = ctx.notes().find((n) => n.verdict === 'keep' || n.verdict === 'weak');
      const background = shared ? `\n\nEvery finding in this mock run is invented test data that only exercises the research pipeline [${shared.noteId}]. This section holds ${used.length} of them.` : '';
      const disagree = (input.hints ?? []).filter((x) => x.kind === 'contradiction').map((x) => {
        const other = used.find((n) => n.noteId !== x.noteId);
        return `\n\nThe sources disagree here: ${used.find((n) => n.noteId === x.noteId)?.title ?? x.noteId} [${x.noteId}] gives a different figure than ${other?.title ?? 'the other notes'}${other ? ` [${other.noteId}]` : ''}. Both are shown; neither is preferred.`;
      });
      return `Mock sections list one fictional finding per note.\n\n${lines.map((l) => `- ${l}`).join('\n')}${background}${disagree.join('')}` + (ins.length ? `\n\nWriter note applied: ${ins.join('; ')} [${used[0]?.noteId}]` : '');
    },

    async recommend(ctx, sections, notes) {
      ctx.status('editor', 'Writing the recommendation');
      await pause(ctx);
      const ids = notes.slice(0, 3).map((n) => `[${n.noteId}]`);
      const hv = ctx.human?.();
      const own = hv?.facts.length ? `\n4. Given what you told us, keep the first step small ${hv.facts.slice(0, 2).map((f) => `[${f.id}]`).join(' ')}.` : '';
      const assume = hv?.assumptions.length ? `\n5. Assuming ${hv.assumptions[0].assumption.replace(/^We assume /i, '').replace(/\.$/, '')}, check the price again before you buy.` : '';
      return `1. Start with the finding in the first section ${ids[0] ?? ''}.\n2. Check it against a second source ${ids[1] ?? ''}.\n3. Then decide on the next step ${ids[2] ?? ''}. (${sections.length} sections read.)${own}${assume}`;
    },

    async read(ctx, _report) {
      ctx.status('reader', 'Reading the report as a newcomer');
      await pause(ctx);
      return {
        terms: [
          { term: 'Pipeline', explanation: 'The fixed series of steps the mock team runs for every question.' },
          { term: 'Drawer', explanation: 'The shared store where the scouts keep their notes.' },
          { term: 'Lens', explanation: 'One angle of looking at the task, such as costs or risks.' },
        ],
        unclear: ['"Mock sections list one fictional finding per note."'],
      };
    },

    async reviseSection(ctx, input) {
      ctx.status('editor', 'Revising a section for a newcomer');
      await pause(ctx);
      return input.text.replace('Mock sections list one fictional finding per note.', 'In plain words: each line below is one fictional finding used to test the pipeline.');
    },

    async askHuman(ctx, input) {
      if (process.env.LRA_MOCK_ASK !== '1') return [];
      await pause(ctx);
      return MOCK_QUESTIONS[input.phase] ?? [];
    },

    async triage(ctx, items) {
      await pause(ctx);
      // deterministic rules, in this order: revise, question, verify, context, declined; anything else is noted
      return items.map((i): RawTriage => {
        const t = i.text;
        const note = /note (n\d+) "([^"]*)"/.exec(i.target);
        if (/^(revise|rewrite|shorten|simplify)\b/i.test(t)) {
          const sec = /^section "([^"]*)"/.exec(i.target)?.[1] ?? i.headings[0] ?? 'Recommendation';
          return { inputId: i.id, action: 'revise', reply: `Understood, I told the writer to ${t.charAt(0).toLowerCase() + t.slice(1)}.`, instruction: t, section: sec };
        }
        if (/off.?topic|\bjoke\b/i.test(t)) return { inputId: i.id, action: 'declined', reply: 'This is off topic for the research, so I left it out.' };
        if (i.tag === 'dig-deeper' || /\b(missing|what about|look into|dig)\b/i.test(t)) {
          return { inputId: i.id, action: 'question', reply: 'Good point, I added it as a research question.', question: t || `What more can be found on ${note?.[2] ?? 'this topic'}?`, lens: 'economics' };
        }
        if (i.tag === 'disagree' || /\b(wrong|not true|actually|claims?)\b/i.test(t)) {
          return { inputId: i.id, action: 'verify', reply: 'I will have the team check this claim against sources before anyone relies on it.', question: `Is it true that ${(t || note?.[2] || 'the claim').replace(/[.?!]+$/, '')}? Look for a primary source.`, lens: 'risks' };
        }
        if (t && /\b(we|our|my|i)\b/i.test(t)) return { inputId: i.id, action: 'context', reply: 'Thanks, I added this to what we know about you.', fact: t };
        return { inputId: i.id, action: 'noted', reply: 'Thanks, noted.' };
      });
    },

    async judge(ctx, report, _questions) {
      ctx.status('judge', 'Reading the report');
      await pause(ctx);
      const score = ctx.round >= 3 ? 8.5 : ctx.round === 2 ? 6 : 4;
      const missing =
        score >= 8
          ? []
          : [`What evidence is still missing about "${short(ctx.task, 40)}" (round ${ctx.round})?`, `Which claims need a second source (round ${ctx.round})?`];
      return { score, missing, lensesCovered: lensesCited(report, ctx.notes()) };
    },
  };
}

