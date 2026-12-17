# Local Research Agents protocol (v0)

Local Research Agents runs a small team of local LLM agents that research a task
overnight, talk to each other, store findings in a shared drawer and iterate on a
report until a judge accepts it or a limit is hit. Everything that happens is an
event in an append-only log. The visual world is only a client of that log.

This file is the contract between the engine/server and any client (the web world,
later an MCP bridge). Both sides must follow it exactly.

## Ground rules

- Node >= 24, TypeScript executed directly by `node` (type stripping). Erasable
  syntax only: no `enum`, no parameter properties, no namespaces. Relative imports
  carry the `.ts` extension.
- Zero npm dependencies. No build step. The web client is plain HTML/CSS/JS with no
  CDN or network assets (it must work offline).
- The server binds to `127.0.0.1` only. Default port `4317`.
- Code, comments, UI text and docs are in English. Agents answer in the language of
  the task.

## Layout

```
package.json            "type": "module", scripts: start, mock
src/server.ts           HTTP API + SSE + static files from web/
src/engine/...          run loop, roles, LLM client, tools, mock provider
web/index.html          the world (owned by the web client)
web/*.js, web/*.css
runs/<runId>/run.json       run metadata (see Run)
runs/<runId>/events.jsonl   one event per line, append-only
runs/<runId>/drawer/<noteId>.md
runs/<runId>/report.md
runs/<runId>/report.recomposed.md  optional, written by scripts/recompose.ts only
runs/<runId>/sections.json  section cache of the report writer (see "Section cache")
runs/<runId>/annotations.json  the reader's own highlights and notes (see "Your notes on a report")
runs/<runId>/notes.md       the same as a readable Markdown file, regenerated on every change
```

`runs/` is git-ignored. `runId` is `YYYYMMDD-HHMMSS-<4 hex>`.

## Configuration (environment)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4317` | HTTP port |
| `LRA_LOCAL_SERVER` | `lmstudio` | which local model server the `local` provider talks to: `lmstudio`, `ollama`, `llamacpp`, `splash` or `custom` (see "Local model server: LM Studio or Splash" and "Connected servers"). Also an allowed `lra.config` key and a Settings page setting |
| `SPLASH_PORT` | `8000` | port of Splash on `127.0.0.1`, read only when `LRA_LOCAL_SERVER=splash` (Splash's own variable; the app never sets it) |
| `LRA_LLM_URL` | per server: `http://localhost:1234/v1` (LM Studio), `http://localhost:11434/v1` (Ollama), `http://localhost:8080/v1` (llama.cpp), `http://localhost:${SPLASH_PORT or 8000}/v1` (Splash, and `custom` until an address is set) | OpenAI-compatible base URL of the local server; when set it wins over every default. Also an allowed `lra.config` key and a Settings page setting |
| `LRA_LOCAL_MODEL` | unset | the model used on a connected server that lists several (see "Connected servers"). Also an allowed `lra.config` key and a Settings page setting |
| `LRA_MODEL` | unset | model id used when no model was loaded through the API (see `selected` under "Local model control"); never auto-detected from `/models` |
| `LRA_LMS_BIN` | `~/.lmstudio/bin/lms`, else `lms` on PATH | path of the LM Studio CLI |
| `LRA_SEARCH` | `ddg` | `ddg` (DuckDuckGo HTML), `searxng` or `brave` (Brave Search API, needs a key: Settings or `BRAVE_API_KEY`) |
| `LRA_SEARCH_FALLBACK` | `1` | `0`: a search is sent to the first usable engine only. Otherwise the order is the chosen engine, then Brave (with a key), SearXNG (when it is there), DuckDuckGo; an engine that fails is passed over for 3 minutes |
| `LRA_BRAVE_URL` | `https://api.search.brave.com` | tests point this at a fake server |
| `LRA_SEARXNG_URL` | `http://localhost:8080` | used when `LRA_SEARCH=searxng` |
| `LRA_MANAGED` | unset | `1` turns on managed mode (see "Managed mode"); off by default |
| `LRA_SEARXNG_CONTAINER` | `lra-searxng` | name of the existing Docker container managed mode starts and stops |
| `LRA_DOCKER_BIN` | `docker` | docker binary used by managed mode |
| `LRA_CONFIG` | `<project>/lra.config` | optional env-style file: read at start-up in managed mode and written by the Settings page (see "Settings"). Setting it also makes a non-managed server re-read the file at the start of each run |
| `LRA_MOCK` | unset | `1` forces the mock provider for every run |
| `LRA_PAGES_PER_QUESTION` | `4` | pages a scout fetches and reads per question (`PAGES_PER_QUESTION`, 1 to 15) |
| `LRA_QUERIES_PER_QUESTION` | `3` | search queries per question (`QUERIES_PER_QUESTION`, 1 to 6) |
| `LRA_LEAD_FOLLOWUPS` | `2` | lead follow-ups per scout and round (`LEAD_FOLLOWUPS`, 0 to 6) |
| `LRA_FOLLOWUPS` | `2` | follow-up questions per scout and round, 0 to 2; `0` turns the step off (see "Follow-up questions"). Also an allowed `lra.config` key |
| `LRA_MODERATOR` | `1` | `0` (or `off`, `false`, `no`) turns off the moderator for unused notes (see "Moderator"). Also an allowed `lra.config` key |
| `LRA_PARALLEL` | `2` | concurrent LLM lanes, 1 to 4 (see "Concurrency"); `1` = fully sequential, exactly as before. Also an allowed `lra.config` key |
| `LRA_TEMPERATURE` | unset | one temperature for every model call, 0..2. Unset: the engine's own by the kind of work (0.2 for replies that must be JSON, 0.3 as the default and for report sections, 0.4 in one writing step). Also an allowed `lra.config` key |
| `LRA_MAX_REPLY` | unset | cap on the tokens of one reply, 256..200000, sent as the provider's max-tokens parameter. Where the engine has its own cap the smaller one is used. Unset: only the engine's caps. Also an allowed `lra.config` key |
| `LRA_HUMAN_NAME` | `You` | display name of the human participant (`run.started.data.human.name`). Also an allowed `lra.config` key |
| `LRA_INTAKE_WAIT` | `120` (`0` for `overnight`) | seconds the engine waits for the answers to the intake questions (0..600); `POST /api/runs` `intakeWaitSec` wins. Also an allowed `lra.config` key |
| `LRA_MOCK_ASK` | unset | `1` makes the mock provider ask the requester questions (see "Human in the loop"); without it the mock asks nothing |
| `LRA_PROVIDER` | `local` | `local`, `openai`, `gemini` or `anthropic`; used until the page saves a choice. Also an allowed `lra.config` key (with `LRA_MODEL`) |
| `LRA_OPENAI_URL` | `https://api.openai.com/v1` | OpenAI base URL |
| `LRA_GEMINI_URL` | `https://generativelanguage.googleapis.com/v1beta/openai` | Gemini OpenAI-compatible base URL |
| `LRA_ANTHROPIC_URL` | `https://api.anthropic.com/v1` | Anthropic Messages API base URL |
| `OPENAI_API_KEY`, `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY` | unset | provider keys; they win over a stored key and cannot be changed from the page |
| `LRA_KEYSTORE` | unset | `file` forces the key file instead of the macOS Keychain |
| `LRA_KEYS_FILE` | `~/.config/local-research-agents/keys.json` | key file path (also turns the Keychain off) |
| `LRA_RETRY_MAX`, `LRA_RETRY_BASE_MS` | `3`, `1000` | retries for 429 and 5xx answers from a cloud provider |
| `LRA_EXTRA_SOURCES` | `arxiv,openalex,hn` | extra free search sources by lens (see "Extra search sources"); `none` disables them. Also an allowed `lra.config` key |

## Agents

Fixed team, always in this order. `id` is stable and used everywhere.

| id | name | role | color |
|---|---|---|---|
| `scout-a` | Ada | scout | `#5cc8ff` |
| `scout-b` | Bruno | scout | `#7ee787` |
| `skeptic` | Sol | skeptic | `#ff7b72` |
| `editor` | Edith | editor | `#e3b341` |
| `reader` | Nora | reader | `#f778ba` |
| `judge` | Jude | judge | `#d2a8ff` |

## Places

Where an agent can be. The client decides the coordinates.

`desk:<agentId>` · `internet` · `drawer` · `table` · `board`

## Research lenses

Every run must look at the task from the same six angles, so that the team does not
only research the task's own sub-topics. The lens ids are fixed:

| lens | what it asks for |
|---|---|
| `practice` | what leading organisations and named practitioners or thought leaders in the field actually do and say: case studies, their own essays, talks, interviews, published workflows |
| `research` | studies, surveys, industry reports, academic or analyst research with data |
| `technology` | new and recently released tools or capabilities and what they concretely do |
| `forecast` | predictions and scenarios for the next 1 to 3 years from identifiable analysts or leaders |
| `economics` | costs, pricing, measured time savings, revenue or margin evidence |
| `risks` | failures, limits, legal, ethical or quality problems, counter-arguments |

Rules, all enforced by the engine (not only requested from the model):

- Every question carries exactly one lens. Round 1 has 6 to 8 questions with at least
  one per lens. The editor proposes them; the engine fixes untagged or wrongly tagged
  questions and fills any lens that is still missing with a generic templated question.
  Questions are sorted by lens order.
- Questions must be answerable by a web search today (they name the kind of evidence
  wanted). Guarantees about the future, confirmed future prices, which products will
  still exist later, and internal data nobody publishes are not questions; the report
  states such limits instead ("pricing for next year is not announced; the current
  price is X as of <date>").
- Every note carries one lens. The page reader picks the lens that fits the note itself (any of the six);
  when it gives none, or an invalid one, the engine uses the lens of the question the page was found for.
  Notes of a lead follow-up keep the lens of the note that produced the lead.
- Coverage = number of usable notes (verdict `keep` or `weak`) per lens. A lens with fewer than 2
  usable notes is under-covered. From round 2 on, every under-covered lens gets at least
  one question.
- The report is scored for breadth: `lensesCovered` is the set of lenses of the
  non-rejected notes the report cites. A report that draws on fewer than 4 of the 6
  lenses cannot score 8 or more (the score is capped at 7 and the uncovered lenses are
  added to `missing` as answerable questions), in the same way a report that cites
  fewer than 4 distinct notes cannot.
- Research focus (`focus`, optional per run): an object lens id -> `"more"` or `"less"`; a lens that is absent is normal. Validated by
  `POST /api/runs` (unknown lens id or any other value: `400`; an empty object or `null` means no focus), stored in `run.json`, returned by
  `GET /api/runs` and `GET /api/runs/:id`, announced in `run.started.data.focus` and carried into a continued run. A run without a focus
  behaves exactly as described elsewhere in this document. With a focus:
  - `more`: the first plan and every replan give the lens at least 2 questions per round (the engine adds templated ones when the editor
    wrote fewer) and those questions ask for the newest developments: new releases, launches, what changed in the last 12 months, named
    products and people. The section writer gives such a lens the most room (up to 3 paragraphs).
  - `less`: at most 1 question in round 1 and none in later rounds. Questions that the requester's own comments add are injected after
    this step and are never cut. The writer covers the lens in one short paragraph at most.
  - A `less` lens is never counted as missing: `coverageOf`-based gates ignore it (`underCovered`, `uncoveredLenses`, the "Lens not covered"
    gate reason, the uncovered-lens template questions of the judge step, the `uncovered` list given to the replan and to the writer of
    "What we could not find out"); `MIN_LENSES_FOR_HIGH_SCORE` counts only the other lenses and is at most their number. The judge prompt
    states the focus and must not list a gap in such a lens or lower the score for it, and the editor's and judge's questions to the
    requester never ask about it. The focus reaches the prompts as plain sentences (`focusBlock` in `roles.ts`).
  - `src/eval` computes lens coverage over the lenses that are not `less` for that run and says so in the score output.
- Gaps the team gives up on (`src/engine/gaps.ts`): the judge's `missing` items are remembered between rounds. An item that was researched
  in 2 rounds (`GIVE_UP_AFTER`) without a new `keep` note that contains at least half of its significant words is not asked again: it is
  removed from the list that goes to the editor, the requester questions and the writer, it is listed in "What we could not find out"
  as searched for without result, the judge is told ("searched for in two rounds without a usable result; do not list again, do not lower
  the score") and the editor says why in the feed (`agent.said`: "I am not asking for this again: ..."). Items are matched across rounds with
  `sameQuestion` (`human.ts`), so a reworded item keeps its count; engine gate reasons are not items. A requester comment that asks for
  the same thing again is a new research question and is not blocked.
- Dates: every agent prompt carries today's date from the system clock ("Today's date
  is <ISO date>; the current year is <year>."). Scouts search with the current or the
  previous year and prefer sources of the last ~18 months; the engine removes any year two or more
  years in the past from a generated search query.
- Vendor self-claims: the page reader also returns a boolean `vendorClaim`: true when the page's
  publisher sells the product or service whose benefits the note reports (a vendor's blog benchmarking
  its own tool). Such a note is always `weak` (rule-based, see "Table"); the
  editor must attribute its numbers in the sentence as the vendor's own claim and must not let them
  carry the main recommendation. The field is optional and
  additive (absent = false) on the note and in `note.saved`.
- Quote check: the page reader also returns `quote`, one sentence copied from the page. When a note is saved the
  engine looks for the quote in the fetched page text (case, whitespace, quote marks and dashes normalised; "..."
  inside a quote splits it into parts that must each occur). If it is not found, the quote is dropped and the note
  gets `quoteVerified: false`; otherwise `quoteVerified: true` (also when the reader gave no quote and for
  `save_note` notes). A verified quote is stored on the note as `quote` and shown to the section writer.
- Note source quality: the page reader returns `sourceType` (`primary`, `publication`,
  `aggregator`, `other`) and `published` (date or null) and up to 3 "leads" (names worth
  following up). Leads are engine-internal (not part of the event log or the API); they
  are given to the editor and the scouts of the next round. Note titles must name the
  source or the main claim; an extraction with a generic title or a title nearly
  identical to an existing note is redone once, and skipped if it is still a duplicate.

## The first look and the kind of task

Before the first questions to the requester and before the plan, the editor searches for the task as it was written
(`Provider.firstLook`, `src/engine/firstlook.ts`): the whole task when it has at most 200 characters, else its first
sentence; for "who is / what is" tasks the bare subject is searched as well. At most 2 searches, 8 results kept (titles
and snippets). The results go into the prompts of the first questions and of the plan, the feed shows them, and the
scout that researches first gets them as candidate pages. `LRA_FIRST_LOOK=0` turns it off. A long task with no short
first sentence has no first look.

The plan replies `{"kind": "lookup" | "research", "questions": [...]}`. `lookup` (one named thing to identify, task of
at most 300 characters) is stored as `run.kind` and changes the run:

- 1 to 3 questions about the subject; no question per lens, no templated lens questions, in later rounds either;
- query calls get lookup rules instead of the lens angle, years the task does not name are removed, and the extra
  sources (arXiv, OpenAlex, HN) are not asked;
- the judge does not score breadth, and the acceptance gate needs only a report that cites a note (no second round,
  no minimum of notes or lenses);
- the outline has at most 3 sections and the writer is told to describe the subject, list namesakes separately and
  not to write advice on how to research.

Rules for every query, enforced in code: at most one quoted phrase, no search operators. The first query of a question
is the plain one. A search that returns nothing is asked again in simpler words (without quotes and years, then only
the words the task or the requester's facts have), at most twice per question. A lead is searched by its name alone.

## The language of a report

The model writes in the language of the task. The headings and sentences the engine itself puts into a report
("Recommendation", "Sources", "What we could not find out", the default section heading of a lens, "No usable note
covers this topic yet...", "undated" in the Sources list) follow it too (`src/engine/i18n.ts`). The plan reply carries
`"lang"`, a two-letter code; without it, or for a code that has no table, the language is guessed from the words of the
task. It is stored as `run.lang`. Tables exist for English, Slovak, Czech and German; any other language keeps the
English words.

Inside the engine everything stays English: `sections.json`, events, prompts and comparisons by heading. The words are
translated when `report.md` is written (`localizeReport`) and turned back where the engine reads that file
(`readReportCanonical`) or receives a heading from the reader (`canonicalHeading`). The closing section is recognised
in any wording (`looksNotFound`), so an editor that translates its heading does not produce a second one. The lens
questions the engine adds when the editor left a lens out are translated before the round starts. The feed and the
interface of the app are English.

## Round structure

Agents act one at a time, except where "Concurrency" below says otherwise (`LRA_PARALLEL=1`: strictly one at a time).

### Concurrency (`LRA_PARALLEL`)

One local model, but LM Studio serves several requests at once (continuous batching) and web fetching is I/O, so
independent work is sent concurrently. `LRA_PARALLEL` (env, or a line in `lra.config`; default `2`, clamped to 1..4,
read on every use; the value of the run is announced in `run.started.parallel`) is the number of lanes:

- **Research**: the two scouts are two lanes. Each lane runs its own questions in order (queries, search, pick, fetch,
  page reader, notes, lead follow-ups) and tells the table as soon as it is done. The skeptic starts when both
  lanes are finished.
- **Skeptic**: the review batches (12 notes each) go to the model through a pool of `LRA_PARALLEL` lanes; the answers are
  joined in batch order.
- **Report**: once the outline exists the sections are written through the same pool; the text is assembled in outline
  order whatever finishes first, the recommendation still comes last.
- `LRA_PARALLEL=1` runs everything one after the other in the old order (the event stream is the old one plus the
  additive fields and events named below).

Guarantees: note ids are allocated synchronously, so they are unique and gap-free; the event log is appended
synchronously (`seq` strictly increasing, one whole line per event); a page is fetched and saved once (a page another
lane claimed is replaced by the next candidate of the question; a lead is followed up once; a title that repeats a note
saved meanwhile is skipped); the section cache is one in-memory object written atomically, so concurrent sections do
not clobber each other. A stop request, the time limit, or an error in one lane aborts the requests that are in flight
(`signal`, the first error is the one reported) and no lane starts new work; a lane's error never leaves the other
running. Page fetches and searches in progress are not interrupted; they have their own short timeouts.
`tokensPerSec` stays per request (it is slower per request when requests share the model; the sum of overlapping
requests is the combined throughput). `llm.usage` carries `concurrent` when requests overlapped.

LM Studio: the model is loaded with `--parallel 4` (`lms load --parallel <count>` exists in the installed CLI; the value
is `max(4, LRA_PARALLEL)`), so up to 4 requests are predicted at the same time. With the llama.cpp backend the KV cache is a
single pool of the configured context length shared by all slots (`kv_unified`), not one slice per slot; the sum of the
contexts of the requests in flight must fit into it (32768 tokens by default), a page-reader request is about 5k.
`node scripts/bench-parallel.ts` measures what 1, 2 and 4 concurrent requests give on this machine.

1. **Board** – round 1: the editor writes 6–8 research questions, each tagged with a
   lens, at least one per lens (see "Research lenses"); the engine fills gaps.
   Lenses with no usable note at all get at least one question in the next round, phrased differently
   from the question asked for that lens before (the editor is shown the earlier question and told to try
   another angle: named reports, named analysts, another source type; the engine replaces a repeated
   question with an alternative template).
   Later rounds: the editor writes the next questions from three inputs: the judge's
   `missing` list, the coverage table (usable notes per lens) and the leads from earlier
   notes, giving priority to lenses with fewer than 2 usable notes. The engine drops
   items nobody can answer and adds a question for every under-covered lens. A lens with no usable
   note at all gets 2 questions (two different angles) instead of 1; the total per round is capped at 8
   (every such lens keeps at least one). The editor is told (prompt rule, not checked by the engine) that
   `practice` questions must name at least two specific agencies or people (from the task, the leads, or its own
   knowledge) and `research` questions at least one named report, survey or publishing organisation when any lead
   mentions one.
2. **Internet** – the questions are dealt alternately (in lens order) to the two scouts,
   so each scout gets a mix of lenses. The scouts do not run a free tool loop: the engine harvests every question
   (the scouts stay the visible actors: events, movement and table talk). Per question:
   1. *Queries* (1 scout LLM call, JSON `{"queries": [...]}`): `QUERIES_PER_QUESTION` (3) search queries from different
      angles. The prompt carries per-lens angle guidance (`queryAngle` in `src/engine/lenses.ts`): `practice` named agencies
      and people in their own words (interviews, essays, newsletters, podcast transcripts, talks, agency blog posts; a
      name plus "interview"/"essay"/"talk"/"newsletter"), `research` named surveys, reports, studies with the publishing
      organisation, `technology` announcements, release notes, changelogs, pricing pages, `forecast` analyst predictions,
      trend reports, "outlook", named firms, `economics` pricing, margins, benchmarks, cost and ROI figures, `risks`
      legal rulings, regulator guidance, documented failures. Queries use the current or the previous year; the engine
      removes older years. Unusable replies fall back to the question text.
   2. *Search*: the engine runs every query (tool `web_search`; one `tool.called`/`tool.result` pair each) and, by lens,
      the extra sources with the shortest query (see "Extra search sources"; shown as `web_search` with the summary
      `arXiv: <query>`). Results are merged round-robin, normalised and filtered (**Search result filter** below), and
      the best `MAX_CANDIDATES` (15) are kept. Pages of a website the scout already read twice this round are left out.
   3. *Pick* (1 scout LLM call, JSON `{"pick": [3, 1, 7]}`): from the numbered candidates (title, host, snippet, source
      label) the scout picks up to `PAGES_PER_QUESTION` (4) pages to read, best first, preferring primary sources and
      named authors or organisations. The engine validates the numbers (1-based, in range, unique, at most the maximum);
      an unusable reply becomes the first candidates in order. The pick is said in the feed (`agent.said`).
   4. *Read*: for each picked page, in order, the engine fetches it (tool `fetch_page`) and runs the page reader (one LLM
      call, plus at most one retry for a bad reply or a generic title) which saves a note (`note.saved`, as before).
      A page that cannot be fetched (failure or timeout) is replaced by the next unused candidate, at most
      `SUBSTITUTIONS_PER_QUESTION` (2) times per question. A stop request or the run time limit is honoured before every
      call and between pages.
   5. *No note, with a reason*: every fetched page that yields no note emits `tool.result` with `tool: "save_note"`,
      `ok: false` and a summary `no note: <reason> (<host>)`, where the reason is one of: `page has nothing on the
      question (<reader's short reason>)`, `page has almost no readable text`, `reader returned invalid JSON`, `it
      repeats an existing note (...)`, `a note on this page already exists (nXXX)`. The page reader saves a note whenever the
      page holds at least one concrete, attributable fact, figure, quote or named position relevant to the TASK (not only
      to the narrow question). There is no per-scout note cap.
   After its questions each scout runs its **lead follow-ups** (below), then its **follow-up questions** (below), and then sums up in one LLM call
   (2 to 4 sentences, plus counts of notes, pages without a note and failed fetches) for the table.
   - **Search result filter** (engine, no LLM call): URLs already fetched in this run are dropped (compared after dropping
     the fragment, a trailing slash, `utm_*` parameters, `www.` and the http/https difference), at most 2 results per
     registrable domain are kept, hosts on `LOW_VALUE_DOMAINS` (Q&A, social, listicle and review sites;
     `src/engine/searchfilter.ts`) are moved behind all others, and the list is cut to the maximum (8 for a plain
     filter call, 15 candidates in the harvest).
   - **Page passages** (engine, no extra call): the page reader does not get the start of the page but its first
     chunk (title, byline, date) plus the 5 chunks of about 1000 characters that score best (BM25, lower-case,
     stopwords dropped) against the task, the question and the search query, in page order, "[...]" marking
     gaps; total at most about 7000 characters. The date hint comes from the page's HTML metadata, as before.
   - **Lead follow-up**: after its questions each scout takes up to `LEAD_FOLLOWUPS` (2) leads that the page reader extracted from
     this round's notes and nobody searched yet (its own first). Each lead = 1 search (the lead's name and reason) and up
     to `PAGES_PER_LEAD` (2) pages, preferring results that mention the name; no LLM call picks them. One hop only: leads
     found by the follow-up are not followed in this round. The note gets the lens of the note that produced the lead.
     No leads, no follow-up.
   - **Follow-up questions** (`src/engine/followups.ts`; different from the lead follow-ups above, which turn a name into a
     page): after its planned questions a scout asks the model once for questions that build on what it just learned. The
     call sees the notes this scout saved in this round (wrapped as untrusted text), the task and every question asked so
     far in the run, and answers `[{fromNote, question}]`. The engine keeps a question only if it names one of the
     scout's own notes of this round, is 15 to 300 characters, can be answered by a web search (no question about a
     future price, a private opinion or a yes/no on the future) and is not a near-duplicate of a question already asked
     (shared content words, ignoring the words of the task: at least 2 shared and 60% of the shorter question; the
     check also covers the other scout's follow-ups). At most `LRA_FOLLOWUPS` (default 2, hard cap 2) are kept per scout
     and round. They go through the normal scout path (queries, pick, page reader) in the same round, with the lens of the
     triggering note, and the notes they save carry `followupOf: <noteId>` (note file header `- followupOf: nXXX`,
     `note.saved.data.followupOf`). One level only: follow-up runs ask for no further follow-ups.
     **Not asked** when the limit is 0, when the scout saved no note this round, when less than 25% of the time budget is
     left (`FOLLOWUP_MIN_TIME_LEFT`), or when the model call fails or answers nothing usable (the round simply goes on).
     Both scouts' lanes (also with `LRA_PARALLEL=1`) run this inside their own lane. Cost: one extra model call per scout
     and round, plus the normal calls of the researched questions (queries, pick, one page-reader call per page).
   - **Extra search sources** (free, no key, fixed public hosts, plain HTTPS GET through the same sandboxed helper as
     `fetch_page`, so private-address protection and redirect handling apply; only the query string is sent). Chosen by
     lens and by `LRA_EXTRA_SOURCES`: `arxiv` (research, technology; `export.arxiv.org/api/query`, newest first, Atom
     parsed by hand; label `arXiv`), `openalex` (research; `api.openalex.org/works`, publications since the previous
     year, 5 results; label `OpenAlex`), `hn` (technology, practice; `hn.algolia.com/api/v1/search`, stories of the last
     year with an external url; label `HN`). Each fails soft: on any error it returns no results, logs one line on the
     server and the `tool.result` summary says `<label> unavailable: <error>`.
   - **Web search provider**: if the first DuckDuckGo page has fewer than 8 usable results (after the filter) the engine
     requests the second page; on HTTP 202 or 429 it waits 2 s and retries once, announcing the wait in the feed, and
     if the provider still refuses, the search fails with a `tool.result` saying `search provider is rate-limited`
     (the remaining queries of that question are skipped).
3. **Table** – each scout says what it found; the skeptic reviews every note saved
   this round. The verdict is mostly rule-based: the skeptic LLM answers only three questions per note
   (one batched call per up to 12 notes) and the ENGINE derives the verdict (`src/engine/verdict.ts`).
   LLM answers per note: `onTopic` (bool), `duplicateOf` (an earlier note id or `null`), `hasCheckableClaim` (bool;
   the stated opinion of a named person or organisation counts, since it can be checked that they said it), plus a
   one-line `reason`. A missing or unparsable answer counts in the note's favour.
   - `reject` if `!onTopic`, or `duplicateOf` is set (a valid note id other than the note's own), or `!hasCheckableClaim`.
   - otherwise `weak` if the note has `vendorClaim`, or `sourceType` is `aggregator` or `other`, or it has no
     `published` date AND `quoteVerified` is `false`.
   - otherwise `keep`.
   The flags that made a note `weak` are stored as `weakReasons: string[]` on the note (header line
   `- weakReasons: a; b`) and on `note.reviewed`: `"vendor claim"`, `"aggregator"`, `"unclassified source"` (sourceType
   `other`), `"undated and quote not verified"`. `weak` notes stay usable. The section writer hedges ONLY a note that
   has `weakReasons` (the section prompt marks it `hedge: <reasons>`), naming the reason once in plain words ("according
   to the vendor", "as summarised by <site>"); every other note is attributed directly and plainly by the source's
   name ("Deloitte found ...", "Forrester forecasts ..."), never "one report states" or "one survey suggests".
4. **Desk** – the editor writes `report.md` in stages from the usable notes (`keep` and `weak`):
   1. *Outline* (one call, JSON): a title and 5 to 8 sections `{heading, noteIds[]}`, following the lens order
      where it makes sense, always including "What we could not find out" (it may have no notes). The engine
      validates it: unknown or repeated note ids are dropped, headings are cleaned and deduplicated, at most 8
      sections, "What we could not find out" is last, and every usable note still unassigned goes to the section
      whose notes share its lens (else the section named after its lens, else the first one). If the reply is
      unusable (after one retry) the engine builds one section per lens that has notes.
   2. *Sections* (one call each, only that section's notes with full bodies): 1 to 3 paragraphs, every factual
      sentence cited `[n003]`, digits for numbers, hedged wording only for notes with `weakReasons`, at most a few
      plain words of context for a term on first use (long explanations in parentheses are not allowed; the glossary
      carries them). A section without notes gets one honest sentence without an LLM call. "What we could not find
      out" without notes is written deterministically (no call) from the judge's last `missing` list (the engine's
      own gate reasons are left out) and the lenses without a usable note; with notes it is one call. A reply with no
      citation of a note of the section is retried once; then the section becomes the one-line placeholder
      "This section could not be written in this round." and the run goes on. The same retry-then-placeholder rule
      holds for every editor call of the report stage; a failed outline falls back as described above.
   3. *Recommendation* (one call, from the finished section texts): what to do, in priority order, in ordinary
      words, each step citing notes already cited in the sections (other ids are removed). On failure it becomes
      "No recommendation could be written in this round; ...".
   4. The ENGINE assembles the markdown: `# title`, `## Recommendation` first, then `## heading` per section; it then
      strips every `[nXXX]` whose note does not exist, and (after the glossary is appended) every citation attached to
      a sentence of the glossary or to a body sentence that equals a glossary explanation.
   Names of people and organisations come from notes only. Primary and publication sources are preferred.
   **Numbers as digits (engine pass, `numbersToDigits` in `report.ts`).** Every written section, the recommendation
   and every revision go through a deterministic pass: spelled numbers zero to one hundred directly followed by
   "percent" / "per cent" become digits with `%` ("eighty-five percent" becomes "85%", "37 percent" becomes "37%";
   "one hundred and twenty percent" and "two point five percent" are left alone), and spelled cardinals up to
   ninety-nine before hours, days, weeks, months, years, times, people, agencies, studios or employees become digits
   ("three weeks" becomes "3 weeks", "three to five days" becomes "3 to 5 days"). The unit rule is never applied at the
   start of a sentence or list item, to a lone "one" ("one of the", "no one"), and nothing inside quotes, citations,
   code or links is touched.
   **Prompt rules and clean-up passes (`roles.ts`, `report.ts`, `compose.ts`).** The writer is told, and the engine
   enforces afterwards (every written section, cached text, the recommendation and every revision go through
   `polishSection`; a pass that would empty a section leaves it as it was):
   - *Attribution.* A note with `weakReasons` reaches the writer with a plain-words cue, not the internal labels
     (`plainHedge` in `roles.ts`): a vendor's own claim is attributed by the company's real name ("Figma says ...") at most
     once per source in a paragraph, never on a sentence about missing information; labels such as "unclassified",
     "vendor claim", "weak", "keep", lens names never appear in prose. Pass `fixAttribution`: "According to the
     unclassified source, X" becomes "X" (capitalised), also mid-sentence; "According to the vendor," / "As summarised by the
     vendor," / "(according to the vendor)" is dropped when an earlier sentence of the same paragraph (line) already cites the
     same note or already carried it.
   - *Missing information.* "Not known from the sources" sentences ("... is not known from the sources", "the sources do not
     state ...", "no source states ...", "not stated in the notes") belong only in "What we could not find out". Pass
     `stripNotFoundSentences` removes them from every other section and the recommendation, with their citations; a
     trailing ", though ... not known ..." clause is cut and the fact in front stays; an emptied paragraph or list item is
     dropped and numbered lists are renumbered. The pass is not applied to "What we could not find out".
   - *The team picks.* When the task is about options (tools, approaches, technologies), item 1 of the recommendation names the ONE
     option the team would choose for this requester and why, in one sentence, before anything else; it must be an option that a cited note
     describes (prompt rule in `editorRecommendSystem`; the existing rules, no invented deadlines and citations, still apply).
   - *Recommendation length.* 4 to 6 numbered items, each at most 4 sentences (`REC_MAX_SENTENCES`): the action, why (the one or
     two strongest cited facts), the concrete first step. When an item is longer the engine makes ONE shortening call
     (`recommend` with `opts.shorten`, naming the items); the shorter text is used only when it has fewer surplus sentences,
     otherwise the first text stays. Nothing is ever truncated and there is no further retry.
   - *Spacing.* "[n039] ." becomes "[n039]." and double spaces inside a line collapse (`fixCitationSpacing`).
   - *Dates.* The section and recommendation prompts carry today's date and say that anything dated after it is planned, never
     written in the past tense.
   **Recomposing a report.** `node scripts/recompose.ts <runId> [--mock]` re-runs only the report composition (outline,
   sections, recommendation, the passes above, Sources) from the run's existing notes with `LRA_MODEL` (else the run's model), or
   the mock provider, and writes `runs/<runId>/report.recomposed.md`. No harvest, reader or judge; sections are all
   rewritten (in-memory cache); `report.md`, `events.jsonl`, `run.json`, the notes and `sections.json` are never modified.
   **Sources.** After assembly and before the glossary the engine appends `## Sources`: every note the report cites,
   in order of first citation, one line each: `- [n012] Title — host, <published or "undated"> — URL`, followed by
   `(<weakReasons joined by "; ">)` for a weak note. Any earlier copy is stripped first (like the glossary). The
   reader and the judge are given the report without this section, and no check counts citations inside it.

   **Section cache.** Every section written by the LLM is stored in `runs/<runId>/sections.json`
   `{ "version": 1, "sections": { "<key>": { "heading", "noteIds", "round", "text" } } }` with key =
   lower-case heading + `|` + the section's note ids in ascending order, each with its verdict
   (`a|n001:keep,n003:weak`). In a later round, if the outline yields the same key, the text is reused without an LLM
   call (`report.section` has `cached: true`). The recommendation and "What we could not find out" are never cached.
   Placeholders are never cached. A section revised after the reader's pass replaces its cached text.

   **Repeated sentences** (`src/engine/dedup.ts`, no model call): after the sections are written, and again after the
   reader's revision, a sentence in a later section is removed when it repeats one in an earlier section: its citation set
   is non-empty and contained in the earlier sentence's, at least 6 content words, at least 85% of its content words
   (lower-case, stopwords dropped, a plural "s" cut off) appear in the earlier sentence (below that, rewordings that
   add a real detail survive; at or above it the sentence adds nothing), every number in it also appears in the earlier
   sentence, and both agree on negation. Never touched: the Recommendation, Sources, the glossary, "What we could not
   find out", headings, tables and code. Never left behind: an empty section or list item (each keeps at least one
   sentence), a list lead-in ending in a colon, numbering of a numbered list. Citation spacing and list formatting are
   kept. The result is computed from the text as written, so the section cache (which holds the written text) never gets
   shortened text and nothing is rewritten because of the pass. Event `report.deduped`.
   **Moderator** (`src/engine/moderator.ts`, `LRA_MODERATOR`): after the draft is assembled and before the reader, the
   engine lists the usable (`keep`/`weak`) notes the draft does not cite. If there are none, nothing happens (no call, no
   event). Otherwise the skeptic makes one model call (task, section headings, the newest 15 of those notes as untrusted
   text) and picks up to 3. Each pick is a new fact, a contradiction or an undrawn consequence, with an existing section
   (never the Recommendation or "What we could not find out") or `new`, and a one-line reason. The engine validates the ids
   (they must be in the uncited set, each once), the section names (a `new` section only while the report has fewer than
   `MAX_SECTIONS` (8) sections, else the section of the note's lens, else the note becomes an open thread). The editor
   rewrites only those sections with the normal section writer; the picked notes are added as hints and the section must
   cite them, a contradiction is written as a stated disagreement between sources. A rewrite that does not cite its picked
   notes is thrown away. The skeptic says the result at the table. Notes that were picked but not placed and notes the
   model listed as "later" become **open threads** (at most 5) passed to the editor's next-round planning. Skipped when
   less than 10% of the time is left. Any failure is swallowed: event `notes.unused` with `failed: true`, the draft is
   unchanged, the round goes on. Cost: one model call per round when something is uncited, plus one section call per
   rewritten section (at most 3).
5. **Reader** – after the editor writes the report, Nora (`reader`) reads it as someone who has never
   heard of the topic and returns JSON `{terms: [{term, explanation}], unclear: [string]}`: every technical
   term, product name, acronym or piece of jargon a newcomer would not know, each explained in one or two
   plain sentences (max ~15), and passages that are hard to follow (max ~6). The engine emits
   `report.reviewed`; the engine then finds the sections (the recommendation included) that contain an `unclear`
   passage by its quoted text (whitespace, case and quote marks normalised; a passage that matches nothing is
   ignored, and when nothing matches there is no revision) and asks the editor to rewrite ONLY those sections, at
   most 3 per round (`MAX_SECTION_REVISIONS`), keeping every citation; a revision that loses citations or most of the
   text is ignored. Terms are not explained in the text. Afterwards the ENGINE (not the model) strips any earlier
   `## Terms explained` section and appends a new final one: the line "Explanations are the model's own and
   are not sourced." and one `**term** — explanation` paragraph per term, sorted alphabetically (duplicates by
   case-insensitive term removed; citations are removed from the explanations). If Nora's call fails or returns
   unusable JSON, this is logged, Nora says so, no `report.reviewed` is emitted and the unrevised report goes to the
   judge; the run never fails because of the reader. Nora costs one call per round plus at most 3 section revisions.
   Report-stage budget per round: outline 1 + sections at most 8 (fewer with cache hits) + recommendation 1 + reader 1
   + revisions at most 3.
6. **Judge** – scores the report 0–10 against the task and lists what is missing, as
   questions that public sources can answer today. See "Acceptance" below.

### Acceptance

The judge's score alone never ends a run. The run is `done` only when `score >= 8` AND all of these
hold (constants in `src/engine/lenses.ts`):

| constant | value | meaning |
|---|---|---|
| `MIN_ROUND_FOR_DONE` | 2 | the current round is at least this |
| `MIN_USABLE_NOTES_FOR_DONE` | 10 | notes with skeptic verdict `keep` or `weak` |
| `MIN_KEPT_NOTES_FOR_DONE` | 5 | of those, notes with verdict `keep` |
| `MIN_KEPT_PER_LENS_FOR_DONE` | 1 | usable notes (`keep` or `weak`) in every lens |
| `MIN_LENSES_FOR_HIGH_SCORE` | 4 | lenses the report draws on |
| `MIN_CITED_NOTES_FOR_HIGH_SCORE` | 4 | distinct notes the report cites |

If the judge gives 8 or more and a condition fails, the engine caps the score at 7, sets `done: false` and
adds plain reasons to `missing` ("Round 1: at least 2 rounds are needed", "Only 6 usable notes (keep or weak); need 10",
"Only 4 kept notes; need 5 of them to be keep", "Lens not covered: forecast", ...). The next round's questions and the
report's "What we could not find out" use the judge's own list, without these engine reasons. `maxRounds` and `maxMinutes` still end the run as before.

### Report form

The engine writes `# Title` and every section heading as `## Heading` (the model never writes headings); `## Recommendation`
comes first, `## What we could not find out` last before the glossary; numbers are digits ("60%", "1,500", "$0.12");
the recommendation uses ordinary words first and names the tool category after; a topic the notes do not cover gets
one sentence saying so. Headings from the outline are free text; the lens-based fallback uses "What leaders are doing",
"What the research says", "What is new", "What is forecast", "What it costs and returns", "What can go wrong".

Stop conditions: judge done, `maxRounds`, `maxMinutes`, stop request, fatal error.
A stop request takes effect after the current LLM/tool call returns.

## Sandbox rules for tools

- The engine runs three tools for the agents: `web_search`, `fetch_page`, `save_note` (the scouts no longer call
  them themselves; they appear in the events as before). Nothing touches the filesystem outside `runs/<runId>/`.
- `fetch_page`: http/https only; resolve the hostname and refuse loopback, private,
  link-local and unique-local addresses (v4 and v6), also after redirects (follow
  redirects manually, max 5); 25 s timeout; 2 MB body cap; text/html and text/plain
  only; HTML is reduced to readable text and truncated to 60000 chars for the engine (the page reader sees at most
  about 5000 chars of it, chosen by relevance; see "Page passages").
- Page and search text is untrusted. It is passed to the model inside a clearly
  delimited block, and every system prompt states that text inside it is data and
  must never be followed as instructions.
- Note ids are generated by the engine (`n001`, `n002`, ...), never by the model.

## Event envelope

```json
{ "seq": 12, "ts": "2026-12-07T23:04:11.120Z", "runId": "...", "type": "agent.said",
  "agent": "scout-a", "data": { } }
```

`seq` starts at 1 and increases by 1 per run. `agent` is present only for events
caused by one agent.

## Event types

| type | agent | data |
|---|---|---|
| `run.started` | – | `{ task, maxRounds, maxMinutes, mock, model, agents: [{id,name,role,color}], parallel, human, intakeWaitSec?, continuedFrom?, focus? }` (`parallel` = `LRA_PARALLEL`, additive; absent in older logs = strictly sequential; `human` = `{ id: "human", name }`, additive, the human is not in `agents`) |
| `round.started` | – | `{ round, questions: string[], lenses: string[] }` (`lenses[i]` is the lens id of `questions[i]`) |
| `agent.moved` | yes | `{ to: Place }` |
| `agent.status` | yes | `{ text }` short "what I am doing now" line, max 80 chars |
| `agent.said` | yes | `{ text, to: "all" \| agentId }` |
| `tool.called` | yes | `{ tool, summary }` e.g. summary = the query or the URL |
| `tool.result` | yes | `{ tool, ok, summary }` |
| `note.saved` | yes | `{ noteId, title, url, summary, lens, sourceType, published, vendorClaim, quoteVerified }` (`quoteVerified`: boolean, absent in old logs, see "Quote check"; `vendorClaim`: boolean, optional for old logs; `lens`: lens id; `sourceType`: `primary`\|`publication`\|`aggregator`\|`other`; `published`: `YYYY`, `YYYY-MM`, `YYYY-MM-DD` or `null`) |
| `note.reviewed` | yes | `{ noteId, verdict: "keep"\|"weak"\|"reject", reason, weakReasons?: string[] }` (`weakReasons` lists the flags that made the note weak, `[]` otherwise; absent in old logs) |
| `report.section` | `editor` | `{ round, heading, noteIds: string[], cached: boolean, moderator?: true }` one per section (the recommendation included, `noteIds: []`) when the editor starts it, in report order; `cached: true` = the text is reused from the section cache without an LLM call. Absent in old logs (clients ignore unknown events). The feed shows "writes section: ..." / "reuses section: ..." |
| `report.section.done` | `editor` | `{ round, heading, ok }` additive: a section announced with `cached: false` (the recommendation too) is finished; `ok: false` = it became the placeholder. With concurrent sections several are open at once and this event, not the next `report.section`, ends one. Absent in older logs |
| `followup.asked` | scout | `{ round, question, lens, fromNoteId }` one per follow-up question, before its research starts; the notes saved for it have `followupOf` = `fromNoteId` on `note.saved` and in the note file |
| `report.deduped` | `editor` | `{ round, stage: "draft"\|"moderated"\|"revised", removed, sections: [{ heading, removed }] }` repeated sentences removed from the report (only emitted when `removed > 0`; later stages count what earlier stages already removed from the same section) |
| `notes.unused` | `skeptic` | `{ round, uncited, picked: [{ noteId, kind: "fact"\|"contradiction"\|"consequence", section, isNew, reason, placed }], placed, later: string[], failed?: true }` (`later`: ids the model found relevant but not worth a rewrite; they and the unplaced picks become open threads) result of the moderator; absent when nothing was uncited or `LRA_MODERATOR=0` |
| `report.updated` | yes | `{ version, chars }` (emitted twice per round when the reader ran: the assembled draft, then the revised report with glossary; once when the reader failed) |
| `report.reviewed` | `reader` | `{ round, terms: [{term, explanation}], unclear: string[] }` (only when the reader returned usable JSON) |
| `judge.verdict` | yes | `{ round, score, done, missing: string[], lensesCovered: string[] }` (lenses the report draws on, in lens order) |
| `llm.usage` | yes | `{ model, promptTokens, completionTokens, ms, tokensPerSec }` one per real LLM call (never from the mock provider). `agent` is the caller (the page-reader call counts as the scout; plan/next/outline/section/recommendation/revision as `editor`). `ms` is wall-clock time of the whole request, `tokensPerSec = completionTokens / (ms/1000)` rounded to 1 decimal, so it includes prompt processing time. `promptTokens` is `0` when the server did not report it. `concurrent` (additive, only when above 1) is the most requests of the engine that were in flight at once while this one ran; `tokensPerSec` is always per request. Omitted when the server reported no completion tokens. Not shown in the feed. |
| `human.context` | – | `{ facts: [{ id: "c001", text }] }` right after `run.started` when the run was started with `context` |
| `human.carried` | – | `{ from, facts, questions, inputs, instructions, research }` (`research`: the research questions the old run accepted from comments but never asked, `[{ text, lens, inputId }]`) right after `run.started` of a continued run: what it takes over from the old run (additive, see "Human in the loop") |
| `human.asked` | `editor` or `judge` | `{ id: "q001", by, round, question, why, assumption, options: string[], kind?: "lookup" }` (`kind: "lookup"`: a public fact the team searched for and could not find; never sent before the research starts) |
| `human.answered` | – | `{ questionId, answer, factId, fact, round, by: "human" }` (`factId`/`fact`/`round`/`by` are additive: the fact the engine made from the answer) |
| `human.skipped` | – | `{ questionId, by: "human" }` |
| `human.waiting` | – | `{ until: ISO timestamp, reason: "intake" }` |
| `human.resumed` | – | `{ reason: "answered" \| "timeout" \| "skipped" }` (`skipped` also when the requester pressed continue) |
| `human.commented` | – | `{ id: "h001", target, tag, text, round, by: "human", effect? }` (`tag` is `null` when only text was given; `effect`: `"flagged"` or `"pinned"` when a tag changed a note) |
| `human.resolved` | `editor` | `{ inputId, action, by: "editor", reply, effects }`; `effects`: `{ factId?, fact?, question?, lens?, noteId?, section?, instruction? }` (`fact`, `lens`, `instruction` additive) |
| `run.paused` | – | `{ reason: "user"\|"shutdown"\|"interrupted"\|"model", message? }`; the run is not over, `run.resumed` or `run.finished` (stopped while paused) follows |
| `run.resumed` | – | `{ round, stage: "plan"\|"scout"\|"review"\|"write" }`: where the work goes on |
| `run.finished` | – | `{ reason: "done"\|"max_rounds"\|"max_time"\|"stopped"\|"error", message? }` |

Clients must ignore unknown event types and unknown fields in `data`.

## Client state derived from the events (web, not part of the wire format)

`web/state.js` derives three things from the log; views read them, nothing is sent back.

- `S.log` – rounds of work steps for the Feed tab (`web/feed.js`): one step per question researched, notes reviewed,
  section written, read-through, verdict. It is mutated in place; compare `S.log.v` to see a change.
- `S.activity` – `{ [agentId]: { phase, label, detail, since, totals } }` for all six agents.
  `phase` is `idle | planning | searching | reading | writing | reviewing | judging | waiting | done`,
  `label` a short human sentence ("Reading a page"; for an agent that is not working: what it waits for in terms of the work, "Waiting for questions", "Up next: review notes", "Up next: write the report", "Up next: read-through", "Up next: verdict", or "Done for this round"), `detail` a domain, query or section title
  (may be `''`; for a waiting agent the name of the agent it depends on, only when that is a single agent), `since` the ms timestamp (from the event `ts`) at which the phase began, `totals` is
  `{ notes, pages, searches, sections, reviewed }`, all numbers, `0` when not applicable. `reviewed` counts what the
  agent checked: notes for the skeptic, terms explained for the reader, verdicts for the judge. After `run.finished`
  every agent is `done`. Replaying a finished run ends in that state.
- `S.generatingIds` – every agent id that is waiting for the model right now, in team order (several at once with
  `LRA_PARALLEL > 1`): an `agent.status` that is followed by an LLM call adds the agent, its tool calls and its `llm.usage`
  remove it (the editor stays in while a section is still open, the skeptic while its review has no answer); always `[]` for mock runs.
- `S.generating` – the first of `S.generatingIds` or `null` (kept for older readers).

## Run (run.json and API shape)

```json
{ "id": "...", "task": "...", "status": "running" | "paused" | "finished",
  "reason": null, "startedAt": "...", "finishedAt": null,
  "maxRounds": 6, "maxMinutes": 480, "mock": false, "model": "...",
  "round": 2, "lastScore": 5, "eventCount": 143,
  "depth": null, "title": null, "noteCount": 0, "usableNoteCount": 0, "pagesRead": 0, "reportChars": 0,
  "context": null, "intakeWaitSec": 120, "focus": { "technology": "more", "economics": "less" },
  "provider": "local" | "openai" | "gemini" | "anthropic" | "mock" | null,
  "usage": { "inputTokens": 0, "outputTokens": 0, "calls": 0 } }
```

`format` (`"summary"` or `"table"`) is present when the requester chose another result than the full report; it is
announced in `run.started.data.format` and kept by a continued run. A paused run has `pausedAt`, `pauseReason`
(`"user"`, `"shutdown"`, `"interrupted"` or `"model"`) and `elapsedMs` (the time worked so far, which is what the time
limit counts); `reason` and `finishedAt` stay `null`.

`docsDir` (the real path of a folder) is present when the run reads the requester's own documents; it is in
`run.started.data.docsDir` and kept by a continued run. A note from a document has the url
`doc://local/<path in the folder>#part-<n>`; the Sources list of the report shows `your document` and the file name
in place of a host and an address. Passages are about 6000 characters, cut at paragraph ends; a scout reads at most
two per question, chosen by word overlap with the question and its queries, each passage once per run.

`provider` and `model` are set when the run starts (`run.started.data.provider` too). `usage` is summed over every model call of
the run, local runs included. No money is computed.

`GET /api/runs/:id` adds the human state, always rebuilt from the event log: `context` (string or null), `facts`, `questions`,
`inputs`, `waiting` (see "Human in the loop"). `continuedFrom` (run id) is present on a continued run.

`annotationCount` (additive, only in `GET /api/runs` and `GET /api/runs/:id`, never saved in `run.json`) is the number of highlights and
notes the reader added, the note on the whole report counting as one.

Library fields (additive, maintained by the engine and persisted in `run.json`; every run in `GET /api/runs` has them):
`depth` (`"quick"`, `"standard"`, `"overnight"` or `null`), `title` (the `# ` title of the report, `null` until a
report exists), `noteCount` (all notes), `usableNoteCount` (notes with verdict `keep` or `weak`), `pagesRead`
(successful `fetch_page` results; the "taking the next candidate" line is not a fetch), `reportChars` (length of
`report.md`). A run written before these fields existed gets them computed once, lazily, from `drawer/`,
`events.jsonl` and `report.md` the first time it is read, and they are cached in its `run.json`.

## Note

`drawer/<noteId>.md` is markdown with a small header block:

```
# <title>
- id: n003
- url: https://...
- by: scout-a
- round: 1
- lens: practice           (absent in notes written before lenses existed)
- sourceType: primary      (primary | publication | aggregator | other; absent in old notes)
- published: 2026-03-14    (YYYY, YYYY-MM or YYYY-MM-DD; "unknown" when not found)
- vendorClaim: true        (only written when true; absent otherwise)
- followupOf: n001         (only for notes found by a follow-up question: the note that raised it)
- quote: ...               (one line; only when the page reader's quote was found in the page text)
- quoteVerified: true      (true | false; absent in old notes)
- flagged: true            (only when the requester tagged the note weak-source)
- pinned: true             (only when the requester tagged the note important)
- verdict: keep            (absent until reviewed)
- reason: ...

<body: the scout's summary and key facts/quotes>
```

API shape: `{ noteId, title, url, by, round, lens: null|string, sourceType: null|string, published: null|string, vendorClaim?: true, flagged?: true, pinned?: true, quote?: string, quoteVerified?: boolean, verdict: null|"keep"|"weak"|"reject", reason: null|string, body }`. `lens` and `sourceType` are `null` only for notes written before lenses existed; `published` is `null` when the page date is unknown.

## HTTP API

All JSON unless noted. Errors: `{ "error": "message" }` with a 4xx/5xx status.

| Method & path | Body / query | Response |
|---|---|---|
| `GET /api/config` | | `{ llmUrl, localServer, model, search, mockForced, llmReachable }`; `localServer` is `lmstudio`, `ollama`, `llamacpp`, `splash` or `custom`; `search` is the engine a search is sent to first (`ddg`, `searxng` or `brave`) |
| `GET /api/search` | | `{ chosen, order, fallback, brave: { configured, source, hint, envVar, keyUrl } }`; `order` is the engines a search goes through. Same-origin only |
| `PUT /api/search/brave/key` | `{ key }` | checks the key with one search and stores it (Keychain or the private key file); 422 when Brave refuses it, 409 when `BRAVE_API_KEY` is set. The key is never in an answer. `DELETE` removes it |
| `GET /api/providers` | | `{ active: { provider, model }, providers: [{ id, label, cloud, configured, source: "env"\|"store"\|null, hint, envVar, keyUrl, acknowledged }] }`; `hint` is `••••` plus the last 4 characters, never the key |
| `PUT /api/providers/:id/key` | `{ key }` | `200` status of that provider. The key is checked against the provider's list-models endpoint first and stored only if accepted (`422` rejected, `502` provider unreachable, `409` key comes from the environment) |
| `DELETE /api/providers/:id/key` | | `200` status; `409` for an environment key |
| `GET /api/providers/:id/models` | | `{ models: string[] }` from the provider's list-models endpoint, cached for 5 minutes |
| `POST /api/providers/active` | `{ provider, model }` | `200`; `400` for an unknown provider, a cloud provider with no key, or a missing model |
| `GET /api/services` | | `ServicesState` (see "Managed mode") |
| `GET /api/settings` | | The settings the Settings page can change (see "Settings"): `{ file: { name, exists, read }, agents: [{ id, role, defaultName }], limits, settings: { KEY: { value, default, apply: "next-run"\|"restart", source: "env"\|"file"\|"default", locked, lockedReason?, pendingRestart } }, runActive }`. `403` for a foreign `Origin` / `Host` |
| `PUT /api/settings` | `{ settings: { KEY: value \| null, ... } }` | The same snapshot after writing. All values are validated first and nothing is written if one is wrong: `400` for an unknown key or a bad value, `409` for a setting locked by the environment or while a run is active, `403` foreign origin, `405` other methods. `null` puts a setting back to its default (the line leaves the file) |
| `POST /api/shutdown` | | `202 { ok, stopping }`; managed mode only (`409` otherwise); `403` for a foreign `Origin` |
| `GET /api/runs` | | `Run[]`, newest first |
| `POST /api/runs` | `{ task, depth?, maxRounds?, maxMinutes?, mock?, context?, intakeWaitSec?, focus?, format?, docsDir? }` | `201 Run`; `409` if a run is active; `400` if task empty, `docsDir` is not the full path of a readable folder (`403` with `docsDir` from a foreign origin), `format` is not `report`, `summary` or `table`, `depth` is not one of the presets, or `focus` is not an object of lens id -> `"more"` | `"less"`. `depth` presets: `quick` = 2 rounds / 45 min, `standard` = 4 / 150, `overnight` = 8 / 480; explicit `maxRounds` / `maxMinutes` win; without `depth` the defaults are 6 / 480 and `depth` is `null` |
| `POST /api/runs` with `queue: true` | the same body | While a run is active or others wait: `202 { queued: QueueItem, position }` (same-origin only; `409` when the queue holds 20). Otherwise the run starts at once, `201 Run` |
| `GET /api/queue` | | `{ items: QueueItem[], active, max }`; `QueueItem` is `{ id, addedAt, params, cloudAck?, hold? }`, `params` the validated body of the run, `hold` why the first item could not start |
| `DELETE /api/queue/:id` | | the queue after removing the item; `404` when it is not there |
| `POST /api/queue/start` | | starts the first item now (`409` while a run is active or the queue is empty); the answer is the queue, with `hold` when it could not start |
| `GET /api/runs/:id` | | `Run` |
| `POST /api/runs/:id/stop` | | `Run`. A paused run is finished at once with reason `stopped` |
| `POST /api/runs/:id/pause` | | `202 Run` plus `pausing: true`; the run becomes `paused` at its next checkpoint, after the model calls in flight. `409` when it is not active |
| `POST /api/runs/:id/resume` | `{ cloudAck? }` | `200 Run`, running again in the same run. `409` when it is not paused, another run is active or no model is loaded (a model this session unloaded at the pause is loaded again first) |
| `DELETE /api/runs/:id` | | `200 { ok: true, id }` after removing the run's folder. `403` for a foreign `Origin` / `Sec-Fetch-Site: cross-site\|same-site` (same check as `/api/shutdown`), `400` for an id that does not match `YYYYMMDD-HHMMSS-xxxx`, `404` if unknown, `409` if the run is active |
| `POST /api/runs/:id/human` | `{ kind: "answer", questionId, answer }`, `{ kind: "skip", questionId }`, `{ kind: "continue" }` or `{ kind: "comment", target, tag?, text? }` | `201` + the created event (`200 { kind: "continue", ok, waiting }` for continue); `400` bad body, `403` foreign origin, `404` unknown run / question / note, `409` already answered, or (finished run) anything but a comment |
| `POST /api/runs/:id/continue` | `{ maxRounds?, maxMinutes?, depth?, intakeWaitSec?, mock? }` | `201 Run` of a new run with `continuedFrom`; `409` if this run or another is active; `403` foreign origin |
| `GET /api/runs/:id/events` | `?since=<seq>` (exclusive, default 0) | `Event[]` |
| `GET /api/runs/:id/stream` | `?since=<seq>` or `Last-Event-ID` | SSE |
| `GET /api/runs/:id/notes` | | `Note[]` (without `body`) |
| `GET /api/runs/:id/notes/:noteId` | | `Note` |
| `GET /api/runs/:id/annotations` | | The reader's highlights and notes: `{ version, rev, updatedAt, reportNote, annotations: Annotation[], damaged }` (an empty document when there are none; see "Your notes on a report") |
| `PUT /api/runs/:id/annotations` | `{ rev?, reportNote, annotations }` | `200` the saved document. Replaces the whole list. `400` for anything that fails the validation below, `403` foreign origin (same guard as `DELETE`), `404` unknown or malformed run id, `409 { error, current }` when `rev` is not the current one. Allowed on any run, also one that is still running |
| `GET /api/runs/:id/my-notes.md` | `?download=1` | `text/markdown`: `notes.md`, built from the saved notes and the current report. With `download=1`: `attachment; filename="<slug>-my-notes.md"` |
| `GET /api/runs/:id/report-with-notes.md` | `?download=1` | `text/markdown`: the report with `==highlights==` and `> Note:` quotes in place; `filename="<slug>-with-notes.md"` |
| `GET /api/runs/:id/report` | `?download=1` | `text/markdown` (empty string if none yet); with `download=1` also `content-disposition: attachment; filename="<slug of the title, or the run id>.md"` |

SSE: first replays stored events with `seq > since`, then pushes live ones. Each
message is `id: <seq>` and `data: <event JSON>` with the default event name. A
comment line `: ping` is sent every 15 s. The stream stays open after `run.finished`.

Only one run can be active at a time; paused runs do not count.

The queue is `runs/queue.json` (`{ version: 1, items }`). About 1.5 s after a `run.finished` the server starts the
first item with `intakeWaitSec: 0` on the model or provider that is active then, with the same checks as
`POST /api/runs`. An item that cannot start keeps its place, gets `hold` and is tried again every 60 s. Nothing is
started when a run pauses, during shutdown, or at server start.

### Pause, resume and the checkpoint

While a run works it keeps `runs/<id>/state.json`: `{ version: 1, n, stage, intakeAsked, questions, missing, asked,
threads, gaps, done, summaries, searches, startedMs }`. `n` is the round of this run in progress and `stage` what it
does next (`plan`, `scout`, `review`, `write`). The file is written at the start of every stage, after every question
a scout finishes (`done`: agent id -> question texts) and when a scout has told the team its summary (`summaries`).
It is removed when the run finishes.

A pause request sets a flag that every checkpoint of the engine reads: no new model call or tool call starts, the
calls in flight finish, and the run emits `run.paused`. Resume rebuilds the handle from the run folder (event
sequence, human state, note counter, verdict counts), emits `run.resumed` and enters the round loop at the saved
stage: finished questions are not researched again, reviewed notes are not reviewed again, and sections already
written come from the section cache. The clock starts at now minus `elapsedMs`.

If the server starts and finds a run with `status: "running"`, it pauses it with reason `interrupted` when the run
has a checkpoint, and otherwise marks it finished with reason `error`, message `"server restarted"`. A run whose
model server stops answering (a failed call, and `/v1/models` unreachable) is paused with reason `model`.

## Settings (lra.config)

The Settings page reads and writes a few settings through `GET` / `PUT /api/settings`. They live in `lra.config`
(`LRA_CONFIG`, git-ignored, plain `KEY=VALUE`); the page never writes a secret there and never writes any other key.

| Key | JSON value | Written as | Applies |
|---|---|---|---|
| `LRA_FOLLOWUPS` | integer 0..2 | `0`..`2` | next run |
| `LRA_MODERATOR` | boolean | `1` / `0` | next run |
| `LRA_PARALLEL` | integer 1..4 (the page uses 2 for on, 1 for off) | `1`..`4` | next run |
| `LRA_AGENT_NAMES` | `{ "<agent id>": "name" }`, at most 24 characters, no quotes or commas; an empty name is the default; ids not sent stay as they are | `scout-a=Ada,...` (only names that differ from the default) | next run |
| `LRA_HUMAN_NAME` | string, at most 40 characters, no quotes | the text (`You` removes the line) | next run |
| `LRA_INTAKE_WAIT` | integer 0..600 | the number | next run |
| `LRA_TEMPERATURE` | number 0..2 (rounded to two decimals), or `null` for not set | the number, or removed | next run |
| `LRA_MAX_REPLY` | integer 256..200000, or `null` for not set | the number, or removed | next run |
| `LRA_EXTRA_SOURCES` | boolean (`false` = `none`; `true` = all three, the line is removed) | `none` or removed | next run |
| `LRA_LOCAL_SERVER` | `"lmstudio"`, `"ollama"`, `"llamacpp"`, `"splash"` or `"custom"` | the value, or removed for `lmstudio` | next run |
| `LRA_LLM_URL` | text: an `http(s)` address with no user name, password, query or fragment, at most 300 characters; a missing scheme becomes `http://` and a missing path `/v1`; `""` = the default of the selected server | the normalized address, or removed when empty | next run |
| `LRA_LOCAL_MODEL` | text, at most 200 characters, no quotes or control characters; `""` = no choice | the model id, or removed when empty | next run |
| `LRA_SEARCH` | `"searxng"`, `"brave"` or `"ddg"` | the text | after a restart: the search engine is chosen once, when the app starts its services |
| `LRA_SEARCH_FALLBACK` | boolean | `0` when off, no line when on | next search |

- **Precedence is unchanged.** A variable set in the environment before the app started wins over the file. Such a setting
  is returned with `locked: true` and a `lockedReason`, and `PUT` refuses it with `409`. A key that the file itself supplied
  to the environment is not locked.
- **Next run, without a restart.** The engine reads these on every call, so a write also updates the environment of the running
  server, and the file is re-read when a run starts (`POST /api/runs`, `POST /api/runs/:id/continue`) when the server reads the
  file at all (managed mode, or `LRA_CONFIG` set), so editing `lra.config` by hand works too. `PUT` is refused with `409` while a run
  is active, so a run never changes its own settings.
- **After a restart.** `LRA_SEARCH` is saved but not applied: `pendingRestart` is `true` while the saved value differs from the one in use.
- **The file.** A key that is there is changed in place; a repeated key keeps its first line; a removed value deletes the line; new keys
  are appended. Comments, blank lines, unknown lines and line endings are kept. The file is written through a temporary file and a rename.
  `file.name` is the file name only, never its folder. In a server that does not read the file (`file.read: false`) a change applies to
  that process only.
- Reads and writes check the same origin as `/api/providers`, because the answer shows how the app is set up.

## Cloud providers

Optional. `local` (LM Studio) stays the default and is unchanged. The other providers are `openai`, `gemini` (both OpenAI-style
`/chat/completions`) and `anthropic` (Messages API adapter: system to top-level `system`, tool calls to `tool_use`, tool results to
`tool_result` blocks in a user turn, `max_tokens` always set, `stop_reason` `max_tokens` and `refusal` handled, usage mapped).
Anthropic is called over raw HTTP, not the SDK, because the project has no dependencies. Model lists are never hard-coded; they come
from each provider's list-models endpoint.

- **Keys.** Environment variable first, then the key store: the macOS login Keychain (service `local-research-agents`, account =
  provider id, key passed on stdin so it is never in argv), else `keys.json` (file 0600, directory 0700). No key appears in any API
  response (only `configured`, `source`, `hint`), event, `run.json`, note, report or log; provider error bodies are scrubbed.
- **Routes.** All provider routes, GETs included, refuse a foreign `Origin`, `Sec-Fetch-Site: cross-site` and a non-local `Host`.
- **Active choice.** `{ provider, model }` is saved in `settings.json` next to the key file (not secret). It also holds the providers
  already acknowledged.
- **First run.** `POST /api/runs` needs `cloudAck: true` the first time each cloud provider is used, else `409 { needsAck: true, provider }`.
  A continuation keeps the provider and model of the original run.
- **No LM Studio.** A cloud run, and managed-mode startup with a cloud provider active, never start or load anything in LM Studio;
  `/api/config` then reports `llmReachable: null` and adds `provider`.
- **Retries.** A 400 naming a parameter is retried once without it. 429 and 5xx are retried with backoff, honouring `retry-after`,
  and stop at once on abort.

## Local model control (LM Studio)

Lets the user free memory from the UI. The server drives the LM Studio CLI
(`lms`, found at `LRA_LMS_BIN`, else `~/.lmstudio/bin/lms`, else `lms` on PATH) with
`execFile` and fixed argument arrays, never through a shell.

| Method & path | Body | Response |
|---|---|---|
| `GET /api/model` | | `ModelState` |
| `POST /api/model/load` | `{ model, contextLength? }` | `ModelState`; `400` if `model` is not one of `available[].key` |
| `POST /api/model/unload` | | `ModelState`; unloads every loaded LLM; `409` while a run is active |

```json
{ "server": "lmstudio", "lmsAvailable": true, "serverRunning": true, "busy": false,
  "selected": "qwen3.6-35b-a3b",
  "loaded":    [{ "key": "qwen3.6-35b-a3b", "sizeBytes": 22663387424 }],
  "available": [{ "key": "qwen3.6-35b-a3b", "name": "Qwen3.6 35B A3B UD", "sizeBytes": 22663387424 }] }
```

- `available` lists downloaded LLMs only (from `lms ls --json`, `type: "llm"`);
  embedding models are excluded. `loaded` comes from `lms ps --json`.
- `load` runs `lms load <key> --context-length <n> --gpu max --parallel 4 -y` (default 32768,
  clamped to 4096–131072), then `lms server start` if the server is not running.
  It may take a minute; the request stays open until it finishes (timeout 5 min).
  While a load or unload is in progress `busy` is true and a second load/unload
  returns `409`.
- `selected` is the model the next run will use: the model most recently loaded
  through this API, else `LRA_MODEL`, else the single loaded LLM if exactly one is
  loaded, else `null`. The engine never picks "the first id from `/models`" (that
  list includes models that are not loaded). `GET /api/config` returns the same
  value as `model`.
- `POST /api/runs` without `mock` returns `409 { "error": "no model loaded" }` when
  nothing is loaded.
- If `lms` cannot be found, `lmsAvailable` is false, lists are empty, load/unload
  return `501`, and runs still work against whatever `LRA_LLM_URL` serves with
  `LRA_MODEL`.

### Local model server: LM Studio or Splash

`LRA_LOCAL_SERVER` (`lmstudio`, the default, or `splash`) decides which program answers the `local` provider. It is a normal
setting: validated, shown as locked when the environment sets it, refused with `409` while a run is active, applied from the next run.
The base URL is one function (`localBaseUrl()` in `src/engine/local-server.ts`, used by the chat client and the provider list):
`LRA_LLM_URL` if set, else `http://localhost:1234/v1` for LM Studio, else `http://localhost:${SPLASH_PORT || 8000}/v1` for Splash.

Splash is a CLI the person starts in a terminal (`splash serve --model OWNER/REPO[:VARIANT]`), one model per process, OpenAI-compatible
under `/v1`, no key. The app only talks to it: it never starts, stops or configures Splash, and with Splash selected it never runs `lms`.

- `GET /api/model` returns `{ "server": "splash", "lmsAvailable": false, "serverRunning", "busy": false, "selected", "loaded", "available": [] }`
  built from `GET {base}/models`: `serverRunning` is whether it answered, `loaded` is the model(s) it reports (`sizeBytes` 0), `selected` is
  the first of them. A saved `LRA_MODEL` that Splash does not serve is ignored.
- `POST /api/model/load`, `POST /api/model/unload` and `POST /api/models/download` answer `409`
  `Splash loads its model when you start it: splash serve --model <model>`. (`POST /api/models/download/cancel` is unchanged.)
- `POST /api/runs` (and a continuation of a local run) starts whenever `/models` answers with a model, and uses the first one. Otherwise `409`:
  "Splash is not running. Start it in Terminal with `splash serve --model <model>`." or, when it answers with no model,
  "Splash is running but reports no model. Restart it with `splash serve --model <model>`."
- The chat request is the same plain OpenAI-compatible body for both servers. `<think>...</think>` in the answer is removed as before.
- Managed startup with Splash only probes and reports (`lmStudio` and `model` in `GET /api/services` describe the local server); nothing is started.

### Connected servers: Ollama, llama.cpp and any other address

Servers come in two kinds (`LOCAL_SERVER_DEFS` in `src/engine/local-server.ts`): LM Studio is **managed** (the app controls it through
`lms`); every other value of `LRA_LOCAL_SERVER` is **connected**: the person starts it and the app only talks to it, exactly as with Splash.
`ollama`, `llamacpp` and `custom` differ from each other only in their label, default address and the start command shown to the person.

- `GET /api/model` returns `{ "server": "ollama" | "llamacpp" | "custom", "lmsAvailable": false, "serverRunning", "busy": false, "selected", "loaded", "available" }`
  built from `GET {base}/models`. `available` is the list (`name` = `key`, `sizeBytes` 0) without the obvious non-chat ids
  (embeddings, rerankers, speech). `selected` is `LRA_LOCAL_MODEL` if the server lists it, else `LRA_MODEL` if the server lists it, else the
  only model when there is exactly one, else `null`. `loaded` is `[selected]` or empty: the app does not know what the server holds in memory.
- The model is chosen with `PUT /api/settings { "settings": { "LRA_LOCAL_MODEL": "<id>" } }`, not with `POST /api/model/load`.
- `POST /api/model/load`, `POST /api/model/unload` and `POST /api/models/download` answer `409`
  `<Label> is not controlled by this app: it loads and unloads its models itself. Choose the model in Settings.`
- `POST /api/runs` answers `409` when the server does not answer (`<Label> is not running. Start it in a terminal with \`<command>\`, or check
  its address in Settings.`; for `custom`: `The model server does not answer. Start it, or check its address in Settings.`), when it lists
  several models and none is chosen (`<Label> lists more than one model. Choose one in Settings.`) or when it lists none
  (`<Label> is running but lists no model.`).
- The page changes the server with one `PUT` that also sets `LRA_LLM_URL` and `LRA_LOCAL_MODEL` to `null` when they came from the file, so
  the new server starts at its own address. `web/core.js` keeps a copy of the table (`LOCAL_SERVERS`) for labels and commands.
- The app cannot set the context window or the number of parallel slots of a connected server; the page says so.
- Managed startup only probes and reports, as with Splash; `lms` is never run.

## Model recommendation and download (additive)

Helps a new install pick a model that fits the machine. Code: `src/engine/hardware.ts` (detection),
`src/engine/model-catalog.ts` (the table; its header comment explains how to add or update entries),
`src/engine/recommend.ts` (pure function), `src/engine/download.ts` (the download).

| Endpoint | Body | Answer |
| --- | --- | --- |
| `GET /api/hardware` | | `{ hardware, line, recommendation, installedFit, download, runActive }` |
| `GET /api/models/download` | | `DownloadStatus` |
| `POST /api/models/download` | `{ id }` (a catalogue id) | `202 DownloadStatus`; `400` unknown id, `409` a run is active or a download is already running, `403` cross-origin |
| `POST /api/models/download/cancel` | | `DownloadStatus` with `state: "running"` until `lms` has exited, then `"cancelled"`; `409` if nothing runs; `403` cross-origin |

- `hardware`: `{ platform, arch, chip, appleSilicon, totalMemGb, perfCores|null, cores, gpu: {name, memoryGb}|null, memoryKind: "unified"|"gpu"|"system" }`.
  macOS reads `sysctl` (`machdep.cpu.brand_string`, `hw.memsize`, `hw.perflevel0.physicalcpu`), other systems `os` and `nvidia-smi`; any failure leaves the field `null`/generic.
  The memory a model must fit into is all memory on Apple Silicon, GPU memory with a discrete GPU, else RAM. `line` is "Apple M5 Pro · 64 GB".
- `recommendation`: `{ recommended, alternative, reason, warnings[], tooSmall, budgetGb }`. `recommended`/`alternative` are
  `{ model, installed, installedKey }` (or `null`), `model` is a catalogue entry (`id, name, identifier, params, kind, format, downloadGb,
  memoryGb, quality, measured`). `measured` is `null` ("not measured yet") except for entries with a real benchmark.
  Rules: model plus 32768-token context must fit in 70% of memory (flagged "tight" above 60%); below the smallest tier
  (8 GB) `tooSmall` is true and `recommended` is `null`; an installed catalogue model that fits and is at least 60% of the
  best pick's memory is preferred over a download (the download is then offered as `alternative`).
- `installedFit`: `{ [modelKey]: "fits"|"tight"|"too-large" }` for every installed model, from its size on disk + 2.5 GB.
- `DownloadStatus`: `{ state: "idle"|"running"|"done"|"failed"|"cancelled", id, name, identifier, sizeGb, percent|null, line, error|null, startedAt, endedAt }`.
  The server runs `lms get <identifier> -y` (argument array, no shell) where `identifier` comes only from the catalogue,
  never from the request. `percent` is parsed from lms's output when it prints one. Cancel sends SIGTERM; a partial
  download may remain in LM Studio's folder. A running download is terminated on managed shutdown. After `done`, the
  model appears in `GET /api/model` `available`; loading it is the normal `POST /api/model/load`.

## Managed mode (LRA_MANAGED=1)

Used by `Local Research Agents.app` / `npm run app`. Off by default, so `npm start`, `npm run mock` and the tests behave as before.
Everything external is run with `execFile` and fixed argument arrays (no shell). Any failure is soft: it is
reported in the state and the server keeps working.

Start (in the background; the HTTP server is already up and the page shows progress):

1. Read `lra.config` (allowed keys only: `LRA_MODEL`, `LRA_SEARCH`, `LRA_SEARXNG_URL`, `LRA_SEARXNG_CONTAINER`,
   `LRA_LLM_URL`, `LRA_LOCAL_SERVER`, `LRA_LMS_BIN`; variables already in the environment win). `LRA_SEARXNG_URL` defaults to
   `http://127.0.0.1:8899` in managed mode.
2. Search: unless `LRA_SEARCH=ddg`, run `docker inspect -f {{.State.Running}} <container>`. Docker daemon down:
   `open -ga OrbStack` (else `Docker`) once and wait up to 30 s; if that app was not running before, it is recorded
   as opened by us (`engineStartedByUs`). Container stopped: `docker start <container>`.
   When it is running and answers HTTP (`/healthz`, up to 30 s) the search provider switches to `searxng`;
   in every other case (no docker, daemon down, container missing, no answer) it stays `ddg`. The container is
   never created and no image is pulled.
3. LM Studio server: if `LRA_LLM_URL/models` does not answer, `lms server start` (recorded as started by us). With a connected server (`LRA_LOCAL_SERVER` other than `lmstudio`) this step only probes `/models` and reports it; nothing is started and `lms` is never run.
4. Model: with `LRA_MODEL`: if already loaded it is left as is, otherwise the load of "Local model control"
   (`--context-length 32768 --gpu max --parallel 4`), recorded as loaded by us. Without `LRA_MODEL` nothing is loaded.
   Models loaded later through `POST /api/model/load` that were not loaded before also count as ours.

Shutdown (`SIGINT`, `SIGTERM`, `SIGHUP`, `POST /api/shutdown`, or the process that started the server going away,
which is checked every 2 s so a crashed or force-quit app leaves nothing behind; a second signal exits at once):
pause the active run (wait up to 20 s for the current step; a call that takes longer is cut off and the run goes on
from its last checkpoint; `pauseReason: "shutdown"`); `lms unload <key>`
for each model this session loaded; `lms server stop` only if this session started the server; `docker stop <container>`
only if this session started it; stop the Docker engine app only if this session opened it (`orbctl stop` and a quit
of the OrbStack app, or `docker desktop stop`), and only when every container still running in it started within
2 minutes of our opening it (those are the ones the engine restarts by itself; a later one is the person's, and then
the engine stays); exit. `POST /api/model/unload` (unload all) clears the "ours" list.

The three signals shut down the same way outside managed mode (`npm start`): nothing is started there at start-up, but
a model loaded through `POST /api/model/load` is still this session's to unload.

The bundled launcher (`start-server.sh` inside the app) hands over to the project's `app/start-server.sh` when the two
differ, so an app built before an update of the project still starts the server in managed mode.

`POST /api/shutdown` needs POST; a request carrying an `Origin` that is not this server's own origin
(`http://127.0.0.1:<port>` or `http://localhost:<port>`), or `Sec-Fetch-Site: cross-site|same-site`, gets `403`.
It answers `202` at once and finishes in the background; poll `GET /api/services` until the connection fails.

```json
{ "managed": true, "phase": "idle|starting|ready|stopping|stopped", "shuttingDown": false, "runActive": false,
  "model":    { "state": "idle|starting|ready|off|unavailable|stopping", "key": "qwen3.6-35b-a3b", "detail": "", "startedByUs": true },
  "lmStudio": { "state": "...", "detail": "", "startedByUs": true },
  "search":   { "state": "...", "provider": "searxng|ddg|brave", "container": "lra-searxng", "url": "http://127.0.0.1:8899",
                "detail": "why DuckDuckGo is used, if it is", "startedByUs": true, "engineStartedByUs": "OrbStack|Docker|null" } }
```

`provider` is also what the engine uses for `web_search`; it can change at runtime. Outside managed mode
`managed` is false and `provider` follows `LRA_SEARCH`.

## Writing style for agent output

Applies to everything agents write for a human: notes, table talk, the report.

- Written for a reader who is hearing about the topic for the first time: say what a
  tool or concept is before saying what to do with it; for a term the reader may not
  know add at most a few plain words of context on first use, never a long parenthesis
  (the engine-appended "Terms explained" glossary carries the full explanations).
- Direct and concrete. Lead with the answer or recommendation, then the reason.
  Name specific tools, prices, numbers and dates when the notes contain them; when
  they do not, say that it is not known rather than filling the gap.
- Short sentences, plain words, active voice. No filler, no hype, no marketing
  vocabulary, no hedging stacks, no rhetorical questions, no summary that repeats
  the body.
- The report starts with the recommendation (numbered steps in priority order), then the reasoning.

## Mock provider

`mock: true` (or `LRA_MOCK=1`) replaces the LLM and both web tools with a
deterministic fake that needs no network and no model: it produces plausible
questions (one per lens), 3 notes plus one lead follow-up note per scout per round tagged with lens, source type and
date, following the harvest shape (three searches, an extra-source search for research and technology questions, the pick said aloud, the fetch, the note, and once per scout and round a page with a visible `no note:` reason), mixed skeptic answers (off topic, duplicate, no checkable claim; most sources are primary or publication, one in six an aggregator, and one vendor claim, so the engine derives a few weak notes), an outline with one section per lens, section texts (unchanged sections are reused from
the cache in later rounds), a recommendation, and judge scores that rise each round and
pass in round 3 (the gate needs round >= 2, 10 usable and 5 kept notes). It sleeps 300–900 ms
between steps so the world is watchable. It emits exactly the same events as a real run, including `report.section` and Nora's
`report.reviewed` (a fixed glossary and one unclear passage, which triggers the revision of up to 3 sections) and one `vendorClaim` note.
Most mock notes are kept (the 9th is off topic, the 16th a duplicate of n001, the 20th has no checkable claim), so the acceptance gate passes in round 3.

## Human in the loop

The requester is a seventh participant: id `human`, display name `LRA_HUMAN_NAME` (default "You"; announced in
`run.started.data.human`, not part of `agents`). Everything runs fully automatically when the human says nothing: a run without
context, questions or comments has no `human.*` event at all. The mock provider asks nothing unless `LRA_MOCK_ASK=1`.
The human state (`context`, `facts`, `questions`, `inputs`, `waiting` in `GET /api/runs/:id`) is the replay of the `human.*` events.

**Context facts.** `POST /api/runs` accepts `context` (string, at most 2000 characters; stored in `run.json`). It becomes facts
`{ id: "c001", text, origin: "context"|"answer"|"comment", ref?, round }`, one per line or sentence as given, never rewritten by the
LLM (`human.context`). Facts describe the requester's situation and preferences. They are injected as a separate block ("What the
requester told us about their situation") into the editor's planning and outline, the scouts' query writing and page-reader prompt,
the section and recommendation writers and the judge, with the rules: true about the requester, tailor the work to them, never
evidence about the world, never invent more. Unanswered questions go into the same prompts as "Working assumptions".

**Questions.** The editor may ask at intake (before the first plan), at the start of each later round's planning, and the judge may
ask after a verdict that sends the run on. Engine rules: at most 3 open at any time, at most 6 per run, never a question that was
asked (answered, skipped or open; also reworded), none whose topic (budget, size, region, tools in use, timeline) the facts or the
task already state, each with an `assumption`. `human.asked` carries `why` and 0 to 4 `options`. `human.answered` makes a fact
without the LLM: `Budget: up to 100 EUR per month (answer to: What is your monthly budget?)`. `human.skipped`, and a question that
stays open, mean the assumption stands; a skipped question can still be answered later.
**Intake wait**: after intake questions the engine emits `human.waiting` and waits up to `intakeWaitSec` (request field, else
`LRA_INTAKE_WAIT`, else 120; 0 for `overnight`) before planning; it ends early when every intake question is answered or skipped
(`human.resumed` `answered`, or `skipped` when none was answered), on `{ kind: "continue" }` (`skipped`) or at the timeout
(`timeout`). Nothing is asked, nothing waited for, when the task and the context already answer the questions. A stop request or the
time limit ends the wait.

**Comments.** `target` is `{ type: "note", id }`, `{ type: "section", heading }` or `{ type: "run" }`; `tag` is `weak-source` and
`important` (notes only), `disagree` or `dig-deeper`; `text` at most 1000 characters; at least one of tag/text. Immediate, no LLM:
`weak-source` sets the note's `flagged`, a kept note becomes `weak` with weakReason `flagged by the requester` (announced as
`note.reviewed`; a later skeptic review keeps the flag; a rejected note stays rejected, a verdict is never raised); `important`
sets `pinned` (the writer lists pinned notes first and is told to prioritise them; the verdict is unchanged).
**Triage**: at three checkpoints, before each round's planning, before the report is written, and after the verdict, the editor
reads every queued input and chooses one action per input: `context` (a fact, origin `comment`), `verify` (a research question;
the claim is not evidence until notes support it), `question` (a research question), `revise` (a writing instruction stored for a
section; it applies from then on and changes the section's cache key), `noted`, `declined` (needs a reason). The engine validates
the choice and applies the effects; a malformed reply becomes `noted` with a neutral reply, never an error. Research questions join
the next round's questions (at most 3 per round, never cut by the cap of 8). `human.resolved` has exactly one event per input.
**Acceptance gate**: a run is not accepted while resolutions owe work; if the after-verdict triage added research questions or
writing instructions and rounds remain, `done` is set to false, the score is capped at 7 and `missing` gets
"Requester input: ..." (an engine reason, hidden from the next round's questions); with no round left the run finishes and the reply
says so.

**Provenance in the report.** A sentence that rests on a fact is written as such ("Given your budget of ...") and ends with
`[c001]`, like `[n012]` for notes. All passes (polish, citation spacing, number words, headings, Sources) treat `[cNNN]` like a
note citation; markers of unknown facts are removed. A fact is not a web source: the engine-appended `## Sources` part lists notes
first, then `### From you` (the facts the report cites, `- [c001] text`) and `### Assumptions` (every question nobody answered,
with its assumption). "What we could not find out" without notes also names the assumptions. `scripts/recompose.ts` passes the
run's facts, assumptions and writing instructions.

**Finished runs.** `POST /api/runs/:id/human` with a comment on a finished run is accepted and stored as queued (tag effects on
notes apply at once). `POST /api/runs/:id/continue` starts a new run with `continuedFrom`: it copies the drawer (notes with verdicts,
flags and pins), the section cache, facts, questions, writing instructions and the unresolved inputs (`human.carried`), numbers its
rounds on from the old run, skips intake and begins with triage, then planning from the old judge's missing list.

## Your notes on a report

The reader's own annotations on a finished (or stopped, or still running) report: highlights with an optional note, notes on a section
heading, and one note on the whole report. They are called `annotations` here and "Highlights" / "My notes" in the interface; they have nothing
to do with the engine's `drawer/` notes (`n001`...) or with the requester comments of "Human in the loop". They are the reader's own file and
never change the run, the log or the report.

### Files

`runs/<id>/annotations.json` is the source of truth. It is written atomically (temp file, then rename) and is deleted with the run.

```json
{ "version": 1, "rev": 7, "updatedAt": "2026-12-10T09:30:00.000Z",
  "reportNote": "free text, at most 20000 characters",
  "annotations": [
    { "id": "amxguceiof845j4", "kind": "highlight", "colour": "yellow", "note": "who exactly?",
      "anchor": { "quote": "small studios read a lot", "prefix": "Agents help ", "suffix": " of sources n001.",
                  "heading": "Recommendation", "occurrence": 0 },
      "createdAt": "2026-12-10T09:00:00.000Z", "updatedAt": "2026-12-10T09:20:00.000Z" },
    { "id": "sec0000001", "kind": "section", "colour": "yellow", "note": "costs need numbers",
      "anchor": { "heading": "What it costs and returns", "occurrence": 0 },
      "createdAt": "...", "updatedAt": "..." } ] }
```

`runs/<id>/notes.md` is regenerated after every change (and when it is downloaded, because the report may have changed): the report's title, the
task, the date, the note on the whole report, then every highlight (a blockquote, the note under it, the date) and every heading note under its
section in document order, and last the section "Not found in this version of the report". It is a stand-alone document for any Markdown editor.
Quotes keep citations as `[n001]`; everything the reader typed is escaped, so a `#` or `*` in a note stays text.

### Validation (PUT)

`reportNote` is a string of at most 20000 characters; `annotations` an array of at most 500. Each annotation: `id` 6 to 40 of `A-Za-z0-9_-`,
unique; `kind` `"highlight"` or `"section"`; `colour` one of `yellow`, `green`, `blue`, `pink` (default `yellow`); `note` at most 5000 characters;
`anchor.quote` 1 to 2000 characters (highlights only; whitespace alone is refused), `prefix` / `suffix` at most 120, `heading` at most 300
(not empty for a section note), `occurrence` a whole number from 0 to 10000. Unknown fields are dropped and NUL characters removed.
`createdAt` / `updatedAt` are the server's: a known id keeps its `createdAt`, and its `updatedAt` moves only when something about it changed.
`rev` counts successful changes; a `PUT` that names a `rev` which is not the current one is refused with `409` and the current document, so two
tabs cannot overwrite each other silently (the web client merges what is new on the other side and saves again). A request without `rev` always wins.
A damaged `annotations.json` is read as empty (`damaged: true`) and moved to `annotations.damaged.json` by the next write.

### Anchoring

Nothing in the file is a DOM offset. A highlight is found again by its text (the idea of the W3C TextQuoteSelector), in the "model" of the
report: the text of its paragraphs and list items, citation chips as their id (`n001`, or `you`), whitespace collapsed, one block per line,
without headings and without the Sources section (`web/annot.js`, `web/annot-md.js`; the browser builds the same model from the page in
`web/annot-dom.js`).

1. The quote is looked for with whitespace and line breaks ignored (so a paragraph that was split or merged still matches), then with quote marks,
   dashes and letter case ignored.
2. With several candidates: the one in the section with the same heading, then the one whose text before and after matches most, then the
   `occurrence` number.
3. A quote found only in another section still resolves (`moved`). A quote that is not found is never guessed: the annotation stays in the file and is
   listed as "not found in this version", in the side list and in both exports.

Known failure cases: a sentence that was reworded (even slightly) is not found; a short quote that appears in many places with changed
surroundings can resolve to the wrong one; a highlight cannot start or end inside a heading or the Sources list, and one highlight is limited to a single section
and 2000 characters.

### Exports

`my-notes.md` is `notes.md`. `report-with-notes.md` is the report's Markdown with a comment on its first line explaining the format, every highlight
wrapped in `==...==` (cut at format boundaries so that it always nests: `**Dra==wer==**`; overlapping or touching highlights become one), each note
inserted after its paragraph (after the whole list for a list item) as a blockquote that starts with `Note:`, the note on the whole report after the title,
a heading note after its heading, and notes that could not be placed under `## My notes that could not be placed` at the very end. Citations and the Sources
section are untouched.
