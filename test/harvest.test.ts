// The engine-driven harvest: query prompts per lens, pick validation, substitution on fetch failure, env overrides,
// extra sources (parsers, soft failure), search back-off, and stop / time limit between pages.
// Fake OpenAI-compatible server and fake network tools; nothing here touches the network or a real model.
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LENSES, LENS_IDS } from '../src/engine/lenses.ts';
import {
  LEAD_FOLLOWUPS,
  MAX_CANDIDATES,
  PAGES_PER_QUESTION,
  QUERIES_PER_QUESTION,
  dropStaleYears,
  harvestConfig,
  mergeCandidates,
  queryPrompt,
  validatePicks,
  validateQueries,
} from '../src/engine/harvest.ts';
import { arxivSearchQuery, enabledSources, parseArxiv, parseHn, parseOpenAlex, searchExtra, sourceUrl, sourcesForLens } from '../src/engine/sources.ts';
import { SearchRateLimited, parseDdgNext, setBackoffMs, setToolOverrides, webSearch } from '../src/engine/tools.ts';
import type { SearchResult } from '../src/engine/tools.ts';

const dir = mkdtempSync(join(tmpdir(), 'woa-test-harvest-'));
process.env.LRA_RUNS_DIR = dir;
process.env.LRA_FIRST_LOOK = '0'; // these tests count searches and model calls of the rounds themselves; test/firstlook.test.ts covers the first look
process.env.LRA_PARALLEL = '1'; // these tests script one scout after the other; test/parallel.test.ts covers the concurrent lanes
process.env.LRA_LMS_BIN = '/nonexistent/lms';
process.env.LRA_MODEL = 'fake-model';
process.env.LRA_EXTRA_SOURCES = 'none';
delete process.env.LRA_PAGES_PER_QUESTION;
delete process.env.LRA_QUERIES_PER_QUESTION;
delete process.env.LRA_LEAD_FOLLOWUPS;

const year = new Date().getFullYear();

// ---------- pure helpers ----------

test('constants and env overrides: LRA_PAGES_PER_QUESTION, LRA_QUERIES_PER_QUESTION, LRA_LEAD_FOLLOWUPS', () => {
  assert.deepEqual([PAGES_PER_QUESTION, QUERIES_PER_QUESTION, LEAD_FOLLOWUPS, MAX_CANDIDATES], [4, 3, 2, 15]);
  assert.deepEqual(harvestConfig({}), { pages: 4, queries: 3, leads: 2 });
  assert.deepEqual(harvestConfig({ LRA_PAGES_PER_QUESTION: '7', LRA_QUERIES_PER_QUESTION: '2', LRA_LEAD_FOLLOWUPS: '0' }), { pages: 7, queries: 2, leads: 0 });
  assert.deepEqual(harvestConfig({ LRA_PAGES_PER_QUESTION: 'many', LRA_QUERIES_PER_QUESTION: '', LRA_LEAD_FOLLOWUPS: '-3' }), { pages: 4, queries: 3, leads: 0 }, 'garbage falls back, negatives are clamped');
  assert.equal(harvestConfig({ LRA_PAGES_PER_QUESTION: '9999' }).pages, 15, 'clamped to a sane maximum');
  const prev = process.env.LRA_PAGES_PER_QUESTION;
  process.env.LRA_PAGES_PER_QUESTION = '6';
  assert.equal(harvestConfig().pages, 6, 'the process environment is read on every call');
  if (prev === undefined) delete process.env.LRA_PAGES_PER_QUESTION;
  else process.env.LRA_PAGES_PER_QUESTION = prev;
});

test('query prompt carries the lens-specific angle guidance', () => {
  for (const l of LENSES) {
    const p = queryPrompt({ task: 'T', question: { text: 'A question?', lens: l.id }, n: 3 });
    assert.ok(p.includes(l.queryAngle), `${l.id} guidance is in the prompt`);
    assert.ok(p.includes(`Question [${l.id}]`));
    assert.ok(p.includes(`${year} or ${year - 1}`), 'only the current and the previous year');
    assert.match(p, /Write 3 web search queries/);
  }
  const practice = queryPrompt({ task: 'T', question: { text: 'Q', lens: 'practice' }, n: 3 });
  for (const w of ['named agencies', 'interviews', 'podcast transcripts', 'conference talks', 'newsletter']) assert.ok(practice.includes(w), w);
  assert.match(queryPrompt({ task: 'T', question: { text: 'Q', lens: 'research' }, n: 3 }), /publishing organisation/);
  assert.match(queryPrompt({ task: 'T', question: { text: 'Q', lens: 'technology' }, n: 3 }), /release notes, changelogs and pricing pages/);
  assert.match(queryPrompt({ task: 'T', question: { text: 'Q', lens: 'forecast' }, n: 3 }), /outlook/);
  assert.match(queryPrompt({ task: 'T', question: { text: 'Q', lens: 'economics' }, n: 3 }), /margins, benchmarks, cost and ROI/);
  assert.match(queryPrompt({ task: 'T', question: { text: 'Q', lens: 'risks' }, n: 3 }), /legal rulings, regulator guidance/);
});

test('validateQueries: stale years are removed, repeats dropped, capped; nothing usable gives null', () => {
  const now = new Date(2026, 11, 8);
  assert.deepEqual(validateQueries({ queries: ['AI branding 2022 survey', 'ai branding survey', 'AI branding 2025 report', 'x'] }, 3, now), ['AI branding survey', 'AI branding 2025 report']);
  assert.deepEqual(validateQueries(['a b c 2026', 'd e f 2027', 'g h i', 'j k l'], 3, now), ['a b c 2026', 'd e f 2027', 'g h i']);
  assert.equal(validateQueries({ queries: [] }, 3, now), null);
  assert.equal(validateQueries('nope', 3, now), null);
  assert.equal(dropStaleYears('state of 2023 and 2024 and 2025', now), 'state of and and 2025');
});

test('validatePicks: 1-based, in range, unique, capped, order kept', () => {
  assert.deepEqual(validatePicks({ pick: [3, 1, 7] }, 10, 4), [3, 1, 7]);
  assert.deepEqual(validatePicks([2, 2, 99, 0, -1, 1.5, 'x', '4', 1], 5, 4), [2, 4, 1]);
  assert.deepEqual(validatePicks({ pages: [{ index: 3 }, { index: 1 }] }, 5, 4), [3, 1]);
  assert.deepEqual(validatePicks([1, 2, 3, 4, 5, 6], 6, 4), [1, 2, 3, 4], 'at most PAGES_PER_QUESTION');
  assert.equal(validatePicks([0, 99], 5, 4), null);
  assert.equal(validatePicks('the first', 5, 4), null);
  assert.equal(validatePicks({}, 5, 4), null);
});

test('mergeCandidates: interleaves lists, drops fetched urls, 2 per domain, low-value hosts last, at most 15', () => {
  const r = (url: string, source?: string): SearchResult => ({ title: url, url, snippet: '', source });
  const a = Array.from({ length: 12 }, (_, i) => r(`https://a${i}.example/p`));
  const b = Array.from({ length: 12 }, (_, i) => r(`https://b${i}.example/p`));
  const out = mergeCandidates([a, b], new Set(['https://a0.example/p']));
  assert.equal(out.length, MAX_CANDIDATES);
  assert.ok(!out.some((c) => c.url === 'https://a0.example/p'));
  assert.equal(out[0].url, 'https://b0.example/p');
  assert.equal(out[1].url, 'https://a1.example/p');
  const low = mergeCandidates([[r('https://www.reddit.com/r/x'), r('https://one.example/1'), r('https://one.example/2'), r('https://one.example/3')]], new Set());
  assert.deepEqual(low.map((c) => c.url), ['https://one.example/1', 'https://one.example/2', 'https://www.reddit.com/r/x']);
  assert.deepEqual(mergeCandidates([[r('https://full.example/1'), r('https://ok.example/1')]], new Set(), 15, new Set(['full.example'])).map((c) => c.url), ['https://ok.example/1']);
});

// ---------- extra sources ----------

const ARXIV = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>ArXiv Query</title>
  <entry>
    <id>http://arxiv.org/abs/2601.01234v2</id>
    <updated>2026-01-03T00:00:00Z</updated>
    <published>2026-01-02T18:00:00Z</published>
    <title>Agents &amp; Studios:
      A Field Study</title>
    <summary>  We study how 40 studios use
      language models &lt;in practice&gt;.  </summary>
    <author><name>A. Author</name></author>
  </entry>
  <entry>
    <id>https://arxiv.org/abs/2512.99999v1</id>
    <published>2025-12-30T00:00:00Z</published>
    <title>Second paper</title>
    <summary>Short.</summary>
  </entry>
  <entry><id>http://example.com/not-arxiv</id><title>Skipped: not an arXiv page</title></entry>
</feed>`;

const OPENALEX = JSON.stringify({
  results: [
    { display_name: 'AI in design agencies', doi: 'https://doi.org/10.1000/xyz', publication_year: 2026, primary_location: { landing_page_url: 'https://journal.example/article/1', source: { display_name: 'Design Journal' } } },
    { display_name: 'Only a DOI', doi: 'https://doi.org/10.1000/abc', publication_year: 2025, primary_location: { landing_page_url: null, source: null } },
    { display_name: 'No url at all', publication_year: 2025, primary_location: null },
    'junk',
  ],
});

const HN = JSON.stringify({
  hits: [
    { title: 'Show HN: A tool', url: 'https://tool.example/', points: 321, created_at: '2026-02-01T10:00:00Z', objectID: '1' },
    { title: 'Ask HN: no external link', url: null, points: 50, objectID: '2' },
    { title: 'Another story', url: 'https://blog.example/post', points: 7, objectID: '3' },
  ],
});

test('parsers: arXiv Atom, OpenAlex JSON and Hacker News JSON', () => {
  const ax = parseArxiv(ARXIV);
  assert.equal(ax.length, 2);
  assert.deepEqual(ax[0], {
    title: 'Agents & Studios: A Field Study',
    url: 'https://arxiv.org/abs/2601.01234',
    snippet: 'We study how 40 studios use language models <in practice>.',
    source: 'arXiv',
    published: '2026-01-02',
  });
  assert.equal(ax[1].url, 'https://arxiv.org/abs/2512.99999');
  assert.deepEqual(parseArxiv('not xml at all'), []);

  const oa = parseOpenAlex(OPENALEX);
  assert.deepEqual(oa.map((r) => r.url), ['https://journal.example/article/1', 'https://doi.org/10.1000/abc']);
  assert.deepEqual(oa[0], { title: 'AI in design agencies', url: 'https://journal.example/article/1', snippet: 'Design Journal, 2026', source: 'OpenAlex', published: '2026' });
  assert.deepEqual(parseOpenAlex('{broken'), []);
  assert.deepEqual(parseOpenAlex('{"results": 5}'), []);

  const hn = parseHn(HN);
  assert.deepEqual(hn.map((r) => r.url), ['https://tool.example/', 'https://blog.example/post'], 'stories without an external url are skipped');
  assert.deepEqual(hn[0], { title: 'Show HN: A tool', url: 'https://tool.example/', snippet: '321 points on Hacker News', source: 'HN', published: '2026-02-01' });
  assert.deepEqual(parseHn('nope'), []);
});

test('sources: urls carry only the query, lens routing and LRA_EXTRA_SOURCES', () => {
  const now = new Date(Date.UTC(2026, 11, 8));
  const q = 'agency AI workflow report';
  const ax = new URL(sourceUrl('arxiv', q, now));
  assert.equal(ax.origin, 'https://export.arxiv.org');
  assert.equal(ax.pathname, '/api/query');
  assert.equal(ax.searchParams.get('sortBy'), 'submittedDate');
  assert.equal(ax.searchParams.get('search_query'), 'all:agency AND all:ai AND all:workflow AND all:report');
  assert.deepEqual([...ax.searchParams.keys()].sort(), ['max_results', 'search_query', 'sortBy', 'sortOrder']);
  const oa = new URL(sourceUrl('openalex', q, now));
  assert.equal(oa.origin, 'https://api.openalex.org');
  assert.equal(oa.searchParams.get('search'), q);
  assert.equal(oa.searchParams.get('filter'), 'from_publication_date:2025-01-01');
  assert.equal(oa.searchParams.get('per-page'), '5');
  assert.deepEqual([...oa.searchParams.keys()].sort(), ['filter', 'per-page', 'search']);
  const hn = new URL(sourceUrl('hn', q, now));
  assert.equal(hn.origin, 'https://hn.algolia.com');
  assert.equal(hn.searchParams.get('query'), q);
  assert.equal(hn.searchParams.get('tags'), 'story');
  assert.equal(hn.searchParams.get('numericFilters'), `created_at_i>${Math.floor(now.getTime() / 1000) - 365 * 86400}`);
  assert.equal(arxivSearchQuery('the 2026 of'), '');

  assert.deepEqual(enabledSources(''), ['arxiv', 'openalex', 'hn'], 'default: all three');
  assert.deepEqual(enabledSources('none'), []);
  assert.deepEqual(enabledSources('hn, arxiv'), ['arxiv', 'hn']);
  assert.deepEqual(enabledSources('bogus'), []);
  assert.deepEqual(sourcesForLens('research', 'arxiv,openalex,hn'), ['arxiv', 'openalex']);
  assert.deepEqual(sourcesForLens('technology', 'arxiv,openalex,hn'), ['arxiv', 'hn']);
  assert.deepEqual(sourcesForLens('practice', 'arxiv,openalex,hn'), ['hn']);
  for (const l of ['forecast', 'economics', 'risks']) assert.deepEqual(sourcesForLens(l, 'arxiv,openalex,hn'), []);
  assert.deepEqual(sourcesForLens('research', 'none'), []);
});

test('an extra source fails soft: no throw, no results, one log line', async () => {
  const urls: string[] = [];
  const logged: string[] = [];
  const origErr = console.error;
  console.error = (...a: unknown[]) => void logged.push(a.join(' '));
  try {
    setToolOverrides({ httpGet: async (u) => { urls.push(u); throw new Error('HTTP 503'); } });
    const down = await searchExtra('openalex', 'some query');
    assert.deepEqual(down.results, []);
    assert.equal(down.error, 'HTTP 503');
    assert.deepEqual(logged, ['woa: OpenAlex search failed: HTTP 503']);
    setToolOverrides({ httpGet: async () => 'this is not json' });
    assert.deepEqual((await searchExtra('hn', 'some query')).results, [], 'unparseable answers give no results');
    setToolOverrides({ httpGet: async (u) => (urls.push(u), u.includes('arxiv') ? ARXIV : u.includes('openalex') ? OPENALEX : HN) });
    assert.equal((await searchExtra('arxiv', 'agency studio workflow')).results.length, 2);
    assert.equal((await searchExtra('openalex', 'agency studio workflow')).results.length, 2);
    assert.equal((await searchExtra('hn', 'agency studio workflow')).results.length, 2);
    // with the tool overrides installed and no fake for http, nothing can reach the network: the source fails soft as well
    setToolOverrides({ webSearch: async () => [] });
    assert.deepEqual((await searchExtra('arxiv', 'agency studio workflow')).results, []);
  } finally {
    console.error = origErr;
    setToolOverrides();
  }
  assert.ok(urls.every((u) => /^https:\/\/(export\.arxiv\.org|api\.openalex\.org|hn\.algolia\.com)\//.test(u)));
});

// ---------- search provider: back-off and second page ----------

const DDG_PAGE1 = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fone.example%2Fa">One</a><a class="result__snippet">first</a></div>
<div class="nav-link"><form action="/html/" method="post"><input type="submit" class="navbutton" value="Next" /><input type="hidden" name="q" value="agency ai" /><input type="hidden" name="s" value="30" /><input type="hidden" name="vqd" value="4-123&amp;x" /><input type="hidden" name="dc" value="31" /></form></div>`;
const DDG_PAGE2 = `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftwo.example%2Fb">Two</a><a class="result__snippet">second</a></div>`;

test('parseDdgNext reads the hidden fields of the Next form', () => {
  assert.deepEqual(parseDdgNext(DDG_PAGE1), { q: 'agency ai', s: '30', vqd: '4-123&x', dc: '31' });
  assert.equal(parseDdgNext('<form><input type="hidden" name="q" value="x"></form>'), null);
});

test('web search: HTTP 202/429 backs off once and retries, then reports the rate limit; a short first page asks for page 2', async () => {
  const realFetch = globalThis.fetch;
  const calls: { url: string; method: string; body?: string }[] = [];
  let plan: ('202' | '429' | 'p1' | 'p2')[] = [];
  globalThis.fetch = (async (input: unknown, init?: { method?: string; body?: string }) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body });
    const step = plan.shift();
    if (step === '202' || step === '429') return new Response('', { status: Number(step) });
    return new Response(step === 'p2' ? DDG_PAGE2 : DDG_PAGE1, { status: 200 });
  }) as typeof fetch;
  setBackoffMs(5);
  const notices: string[] = [];
  try {
    plan = ['202', 'p1', 'p2'];
    const rs = await webSearch('agency ai', (m) => notices.push(m));
    assert.deepEqual(rs.map((r) => r.url), ['https://one.example/a', 'https://two.example/b'], 'page 1 had fewer than 8 results, so page 2 was added');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].method, 'POST');
    assert.match(String(calls[2].body), /s=30/);
    assert.equal(notices.length, 1);
    assert.match(notices[0], /HTTP 202.*retrying once/);

    calls.length = 0;
    plan = ['429', '429'];
    await assert.rejects(webSearch('agency ai', (m) => notices.push(m)), (e: unknown) => e instanceof SearchRateLimited && /rate-limiting this client \(HTTP 429\)/.test((e as Error).message));
    assert.equal(calls.length, 2, 'exactly one retry');
  } finally {
    globalThis.fetch = realFetch;
    setBackoffMs(2000);
  }
});

// ---------- the harvest through the real provider, with a fake LLM ----------

interface Msg { role: string; content: string | null }
interface Script {
  /** candidates returned for the first query of a question (default: 8 distinct hosts) */
  candidates?: (q: number) => string[];
  /** the pick reply (default: [1,2,3,4]) */
  pick?: unknown;
  /** fetch behaviour per url */
  fetch?: (url: string) => Promise<void> | void;
  httpGet?: (url: string) => Promise<string>;
  /** replies for the page reader (default: a note titled after the url) */
  reader?: (url: string) => string;
}
let script: Script = {};
let requests: { system: string; user: string }[] = [];
let fetched: string[] = [];
let questionNo = 0;

const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (o: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(o));
    };
    if (req.url?.endsWith('/models')) return send({ data: [{ id: 'fake-model' }] });
    const j = JSON.parse(body) as { messages: Msg[] };
    const system = String(j.messages[0].content);
    const user = String(j.messages[1]?.content ?? '');
    requests.push({ system, user });
    const reply = (content: string) => send({ choices: [{ message: { role: 'assistant', content } }] });
    if (system.includes('Role: editor. Split')) return reply(JSON.stringify(LENS_IDS.map((lens) => ({ lens, question: `Question about ${lens}?` }))));
    if (system.includes('Role: page reader')) {
      const url = /Page url: (\S+)/.exec(user)?.[1] ?? '';
      if (script.reader) return reply(script.reader(url));
      const host = new URL(url).hostname;
      return reply(JSON.stringify({ relevant: true, title: `${host} report: ${host.length * 11} percent of studios`, summary: 'The page states that 40 percent of studios use language models and names the survey, the publisher and the year of the survey in detail.', lens: 'research' }));
    }
    if (system.includes('Role: scout')) {
      if (user.includes('web search queries')) {
        const n = ++questionNo;
        return reply(JSON.stringify({ queries: [`Q${n} alpha 2020`, `Q${n} beta`, `Q${n} gamma`] }));
      }
      if (user.includes('Candidate pages:')) return reply(JSON.stringify(script.pick ?? { pick: [1, 2, 3, 4] }));
      return reply('Found things.');
    }
    if (system.includes('Role: skeptic')) return reply(JSON.stringify([...user.matchAll(/\[(n\d{3})\]/g)].map((m) => ({ id: m[1], verdict: 'keep', reason: 'ok' }))));
    if (system.includes('Role: editor. Outline')) return reply('{"title": "T", "sections": [{"heading": "Findings", "noteIds": []}]}');
    if (system.includes('Role: editor. Section')) return reply(`Claim [${/^\[(n\d{3})\]/m.exec(user)?.[1] ?? 'n001'}].`);
    if (system.includes('Role: editor. Recommendation')) return reply('1. Do it [n001].');
    if (system.includes('Role: judge')) return reply('{"score": 3, "missing": []}');
    reply('?');
  });
});

let base = '';
let server: http.Server;
before(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  process.env.LRA_LLM_URL = `http://127.0.0.1:${(fake.address() as { port: number }).port}/v1`;
  const { startServer } = await import('../src/server.ts');
  server = await startServer(0);
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  setToolOverrides();
  server.closeAllConnections();
  server.close();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
});

interface Ev { type: string; agent?: string; data: Record<string, any> }
async function harvest(s: Script, o: { maxMinutes?: number; env?: Record<string, string> } = {}) {
  script = s;
  requests = [];
  fetched = [];
  questionNo = 0;
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(o.env ?? {})) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  setToolOverrides({
    webSearch: async (query) => {
      const m = /^Q(\d+) alpha/.exec(query);
      if (!m) return [];
      const urls = s.candidates ? s.candidates(Number(m[1])) : Array.from({ length: 8 }, (_, i) => `https://q${m[1]}-c${i + 1}.example/page`);
      return urls.map((url, i) => ({ title: `Result ${i + 1}`, url, snippet: 'snippet' }));
    },
    fetchPage: async (url) => {
      fetched.push(url);
      await s.fetch?.(url);
      return { url, title: 'T', text: 'Some page text. '.repeat(40) };
    },
    ...(s.httpGet ? { httpGet: s.httpGet } : {}),
  });
  try {
    const created = await (await fetch(base + '/api/runs', { method: 'POST', body: JSON.stringify({ task: 'How do studios use AI?', maxRounds: 1, ...(o.maxMinutes ? { maxMinutes: o.maxMinutes } : {}) }) })).json();
    let run = created;
    for (let i = 0; i < 600 && run.status !== 'finished'; i++) {
      await new Promise((r) => setTimeout(r, 25));
      run = await (await fetch(`${base}/api/runs/${created.id}`)).json();
    }
    assert.equal(run.status, 'finished');
    const events = (await (await fetch(`${base}/api/runs/${created.id}/events`)).json()) as Ev[];
    const notes = (await (await fetch(`${base}/api/runs/${created.id}/notes`)).json()) as { noteId: string; url: string; lens: string }[];
    return { run, events, notes };
  } finally {
    setToolOverrides();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('harvest: every lens gets its own guidance in the query call; the pick is validated and read in the given order', async () => {
  const { events, notes } = await harvest({ pick: { pick: [3, 3, 99, 1, 0] }, candidates: (q) => Array.from({ length: 8 }, (_, i) => `https://q${q}-c${i + 1}.example/page`) }, { env: { LRA_LEAD_FOLLOWUPS: '0' } });
  const queryReqs = requests.filter((r) => r.system.includes('Role: scout') && r.user.includes('web search queries'));
  assert.equal(queryReqs.length, 6, 'one query call per question');
  for (const l of LENSES) {
    const r = queryReqs.find((x) => x.user.includes(`Question [${l.id}]`));
    assert.ok(r, `a query call for ${l.id}`);
    assert.ok(r!.user.includes(l.queryAngle), `${l.id}: the angle guidance reached the model`);
  }
  // the stale year in "Q1 alpha 2020" was removed before the search ran
  const searches = events.filter((e) => e.type === 'tool.called' && e.data.tool === 'web_search').map((e) => e.data.summary as string);
  assert.equal(searches.length, 18, '3 queries per question');
  assert.ok(searches.every((s) => !s.includes('2020')) && searches.includes('Q1 alpha'));
  // pick [3, 3, 99, 1, 0] -> [3, 1]: only the two valid, distinct numbers, in the given order
  const q1 = notes.filter((n) => /\/\/q1-/.test(n.url)).map((n) => n.url);
  assert.deepEqual(q1, ['https://q1-c3.example/page', 'https://q1-c1.example/page']);
  const said = events.find((e) => e.agent === 'scout-a' && e.type === 'agent.said' && /^Reading 2 of 8 candidates/.test(e.data.text));
  assert.ok(said, 'the pick is announced in the feed');
  assert.match(said!.data.text, /1\. Result 3 \(q1-c3\.example\)\n2\. Result 1/);
});

test('harvest: a failed fetch is replaced by the next unused candidate, at most 2 times per question', async () => {
  const { events, notes } = await harvest(
    { fetch: (url) => { if (/-c[234]\./.test(url)) throw new Error('timed out after 25s'); } },
    { env: { LRA_LEAD_FOLLOWUPS: '0' } },
  );
  const q1Fetched = fetched.filter((u) => /\/\/q1-/.test(u));
  // pick = candidates 1-4; c2 and c3 fail -> c5 and c6 are taken; c4 fails too but the 2 replacements are used up
  assert.deepEqual(q1Fetched.map((u) => /c(\d)/.exec(u)![1]), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(notes.filter((n) => /\/\/q1-/.test(n.url)).map((n) => /c(\d)/.exec(n.url)![1]), ['1', '5', '6']);
  const fails = events.filter((e) => e.type === 'tool.result' && e.data.tool === 'fetch_page' && e.data.ok === false);
  assert.equal(fails.length, 18, '3 failures in each of the 6 questions');
  assert.ok(fails.every((e) => /timed out after 25s/.test(e.data.summary)));
  assert.equal(events.filter((e) => e.type === 'tool.result' && /taking the next candidate instead/.test(e.data.summary)).length, 12);
});

test('harvest: a page the reader cannot turn into a note gives a visible reason, and is not replaced', async () => {
  const { events, notes } = await harvest(
    { reader: (url) => (url.includes('-c2.') ? 'not json' : url.includes('-c3.') ? '{"relevant": false, "title": "", "summary": "login page"}' : JSON.stringify({ relevant: true, title: `${new URL(url).hostname} study: ${url.length * 3} percent saved`, summary: 'The page states that 40 percent of studios use language models and names the survey, the publisher and the year of the survey.' })) },
    { env: { LRA_LEAD_FOLLOWUPS: '0' } },
  );
  const reasons = events.filter((e) => e.type === 'tool.result' && e.data.tool === 'save_note' && e.data.ok === false).map((e) => e.data.summary as string);
  assert.equal(reasons.filter((r) => /^no note: reader returned invalid JSON \(q\d-c2\.example\)/.test(r)).length, 6);
  assert.equal(reasons.filter((r) => /^no note: page has nothing on the question \(login page\) \(q\d-c3\.example\)/.test(r)).length, 6);
  assert.equal(fetched.filter((u) => /\/\/q1-/.test(u)).length, 4, 'no substitution: the pages were fetched fine');
  assert.equal(notes.filter((n) => /\/\/q1-/.test(n.url)).length, 2);
});

test('harvest: env overrides change queries, pages and lead follow-ups', async () => {
  const { events } = await harvest({}, { env: { LRA_PAGES_PER_QUESTION: '2', LRA_QUERIES_PER_QUESTION: '1', LRA_LEAD_FOLLOWUPS: '0' } });
  assert.ok(requests.filter((r) => r.user.includes('web search queries')).every((r) => /Write 1 web search queries/.test(r.user)));
  assert.ok(requests.filter((r) => r.user.includes('Candidate pages:')).every((r) => /Pick up to 2 pages/.test(r.user)));
  assert.equal(events.filter((e) => e.type === 'tool.called' && e.data.tool === 'web_search').length, 6, 'one query per question');
  assert.equal(fetched.length, 12, 'two pages per question; the reply asked for 4 but only 2 are accepted');
});

test('harvest: lens-specific extra sources join the candidates; a failing source is skipped and the run goes on', async () => {
  const { run, events } = await harvest(
    {
      httpGet: async (url) => {
        if (url.includes('openalex')) throw new Error('HTTP 500');
        return url.includes('arxiv') ? ARXIV : HN;
      },
    },
    { env: { LRA_EXTRA_SOURCES: 'arxiv,openalex,hn', LRA_LEAD_FOLLOWUPS: '0', LRA_PAGES_PER_QUESTION: '15' } },
  );
  assert.equal(run.status, 'finished');
  const extra = events.filter((e) => e.type === 'tool.called' && /^(arXiv|OpenAlex|HN): /.test(e.data.summary)).map((e) => (e.data.summary as string).split(':')[0]);
  // research: arXiv + OpenAlex; technology: arXiv + HN; practice: HN
  assert.deepEqual([...extra].sort(), ['HN', 'HN', 'OpenAlex', 'arXiv', 'arXiv']);
  assert.ok(events.some((e) => e.type === 'tool.result' && /OpenAlex unavailable: HTTP 500/.test(e.data.summary)));
  // the candidate list shows the source labels
  assert.ok(requests.some((r) => r.user.includes('Candidate pages:') && /\| arXiv 2026-01-02/.test(r.user)));
  assert.ok(requests.some((r) => r.user.includes('Candidate pages:') && /\| HN 2026-02-01/.test(r.user)));
  // the shortest of the generated queries was used, and only it
  assert.ok(extra.length === 5 && events.filter((e) => e.type === 'tool.called' && /^arXiv: /.test(e.data.summary)).every((e) => /^arXiv: Q\d+ beta$/.test(e.data.summary)));
  assert.ok(fetched.some((u) => u.startsWith('https://arxiv.org/abs/')), 'an arXiv page was read');
});

test('harvest: a stop request is honoured between pages', async () => {
  // the stop request arrives while the first page is being fetched; no further page may be fetched, no further LLM call made for it
  const { run, events } = await harvest(
    {
      fetch: async () => {
        const runs = (await (await fetch(`${base}/api/runs`)).json()) as { id: string }[];
        await fetch(`${base}/api/runs/${runs[0].id}/stop`, { method: 'POST' });
      },
    },
    { env: { LRA_LEAD_FOLLOWUPS: '0' } },
  );
  assert.equal(run.reason, 'stopped');
  assert.equal(fetched.length, 1, 'the harvest ended after the page in flight, not after the 4 picked ones');
  assert.ok(!events.some((e) => e.type === 'note.saved'));
});

test('harvest: the run time limit is honoured between pages', async () => {
  const { run } = await harvest({ fetch: () => new Promise((r) => setTimeout(r, 800)) }, { maxMinutes: 0.01, env: { LRA_LEAD_FOLLOWUPS: '0' } });
  assert.equal(run.reason, 'max_time');
  assert.ok(fetched.length >= 1 && fetched.length <= 2, `${fetched.length} fetches`);
});
