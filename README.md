# Local Research Agents

**Research agents that keep you in the process.**

Most AI tools try to take the person out of the process, and it keeps not working. The tool does
not know your budget, your constraints or what you have already tried, so it confidently answers
a question you did not quite ask. So why not build tools that involve the person more?

This one does. It is a research team that runs on your own computer, and you have a desk in its
office. You tell the team what it cannot know, it asks you when the answer would change the
result, and you can check and steer its work while it happens.

One local model plays six roles: two scouts, a skeptic, an editor, a plain-language reader and a
judge. They search the web, file notes with sources into a shared drawer and rewrite a cited
report round after round until the judge accepts it or a limit is hit.

By default it is free, it needs no API key, and the model and your notes never leave your machine.
Searching and reading pages does go out to the web.

Cloud models are optional. If you want a faster or stronger model you can pick OpenAI, Gemini or
Claude in Settings > Model and paste your own API key. Nothing changes until you
do. What leaves your machine depends on the mode:

- **On this computer (default):** the model, your task and your notes stay here. Only search
  queries and page requests go to the web.
- **A cloud provider:** your task, your context, the pages the team reads and its notes are sent
  to that provider with each request, and usage is billed to your key. The app asks you once per
  provider before the first run. Search and page requests still go to the web as before.

Keys are read from `OPENAI_API_KEY`, `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) and `ANTHROPIC_API_KEY`
if set. Keys you paste into the page are kept in the macOS Keychain, or in a private file
(`~/.config/local-research-agents/keys.json`, readable only by you) on other systems. A key is
never shown again, and never written to a report, note or log. The app shows token counts for each
run but no prices.

## You are part of the team

- **Before the run:** add your context, such as budget, region, team size or the tools you
  already use. The team treats it as fact and marks it in the report as coming from you.
- **At the start:** the editor may ask a few questions whose answers would change the result,
  each with the reason it matters and suggested answers you can pick with one click.
- **If you are away:** nothing waits for you for long. The team writes down the assumption it
  made instead, and the report lists every assumption so you can see what to correct.
- **During the run:** open any note and mark it as wrong, important or worth following up.
  The editor decides what that changes, and it can send the team into another round.
- **After the run:** continue a finished report with new instructions instead of starting over.
- **Always:** every sentence in the report points to a note, and every note to its source, so
  you can check the team instead of trusting it.

Status: early prototype, built and tested on one Apple-silicon Mac. See [Limits](#limits).

## What you get

- **A cited report.** Every claim points to a numbered source, and a "What we could not find out"
  section says where the team came up empty.
- **The drawer.** Every note the scouts saved, with its source, a quote and the skeptic's verdict
  (keep, weak or reject). You can check any sentence of the report against the note behind it.
- **A work log.** Round by round: who searched for what, which pages were read, what was kept and why.
- **The office.** A live pixel-art view of the team. Agents walk to the drawer, wait for each other,
  and get bored when they have nothing to do. Any finished run can be replayed.
- **Your own notes.** Select text in a finished report to highlight it or to write a note on it. They
  are kept next to the report and can be exported as Markdown.
- **Your desk.** One place for the team's questions, your answers, the assumptions it made and
  everything you told it.

## How a run works

1. The editor splits your task into questions across six angles: practice, research, technology,
   forecast, economics and risks.
2. The scouts search, read pages and save notes. Each note needs a source and a quote.
   After its questions each scout may ask up to two follow-up questions about something one of its
   own notes revealed, and researches them in the same round.
3. The skeptic checks every note: is it on topic, is it a duplicate, can the claim be checked?
4. The editor outlines and writes the report section by section, citing only notes from the drawer.
   Sentences that repeat an earlier section are removed. Then the skeptic looks for good notes the
   draft left out (a new fact, a contradiction) and the editor works up to three of them in.
5. The reader lists terms a newcomer would not understand; they are explained at the end.
6. The judge scores the report from 0 to 10 and lists what is missing. Below 8, the next round
   goes after the gaps.

All roles take turns on one model, so a single local model is enough. The details are in
[docs/PROTOCOL.md](docs/PROTOCOL.md).

## Requirements

- **Node 24 or newer.** No dependencies and no build step.
- **[LM Studio](https://lmstudio.ai)** with one model, or any other OpenAI-compatible server.
- **Optional: Docker or OrbStack** for a local SearXNG search container. Without it the scouts
  search through DuckDuckGo.
- **Optional: macOS 13 or newer** and the Xcode Command Line Tools, for the native app.

## Quick start

Try it without a model first. Mock mode fakes the model and the web, so it needs neither:

```bash
git clone https://github.com/michalchovanak/local-research-agents.git
```

```bash
cd local-research-agents
```

```bash
npm run mock
```

Open http://localhost:4317, type a task and press Start.

With a real model, start LM Studio's server (port 1234 by default) or [Splash](#local-model-server), then:

```bash
npm start
```

Pick a model under **Settings > Model** (the sidebar shows its state) and start a run.

## Which model?

On a fresh install, **New research** shows a "Recommended for this Mac" card when LM Studio has no
model yet. It reads your chip and memory and suggests one model that fits in about 70% of memory,
so the computer stays usable. **Download** asks for confirmation (name, size, source) and then
fetches it through LM Studio.

| Memory | Suggested model |
|---|---|
| 8 GB | `qwen/qwen3.5-2b` |
| 12 GB | `qwen/qwen3.5-4b` |
| 16 GB | `qwen/qwen3.5-9b` |
| 24 GB | `google/gemma-4-12b` |
| 32 GB | `google/gemma-4-26b-a4b` |
| 48 GB and more | `qwen/qwen3.6-35b-a3b` |

Only `qwen3.6-35b-a3b` has been measured (about 70 tokens per second on an M5 Pro with 64 GB).
The smaller entries are estimates from model size, and their report quality is untested. The table
lives in `src/engine/model-catalog.ts`; its header explains how to add or correct an entry.

## The macOS app

`Local Research Agents.app` is a small native shell (Swift, AppKit and WKWebView) around the same
server. It is built from `app/`, so the bundle is not in the repository.

```bash
npm run build:app
```

```bash
npm run app
```

Keep the app inside the project folder; it finds the project from its own location.

- The app starts the server, LM Studio's server and the search container, and on quit shuts down
  only what it started itself.
- If the server is already running (for example from `npm start`), the app attaches to it and
  leaves it running when you quit.
- Closing the window does not quit. Use Cmd-Q or the **Quit** button in the sidebar.
- The build is ad-hoc signed, so the first launch needs right-click, Open, Open.
- Log: `~/Library/Logs/local-research-agents.log`.

## Search with SearXNG (optional)

DuckDuckGo works out of the box but limits how fast you can search. A local
[SearXNG](https://docs.searxng.org) container is steadier. Create `searxng/settings.yml` in the
project folder:

```yaml
use_default_settings: true
server:
  secret_key: "replace-with-the-output-of-openssl-rand-hex-32"
  limiter: false
search:
  formats:
    - html
    - json
engines:
  - name: bing
    disabled: false
  - name: brave
    disabled: false
  - name: yahoo
    disabled: false
```

The `engines` block turns on more web engines than the default. With only one or two, a busy day of research gets them
blocked and every search comes back empty; the team then stops the run and says so.

Create the container once:

```bash
docker run -d --name woa-searxng -p 127.0.0.1:8899:8080 -v "$PWD/searxng:/etc/searxng" searxng/searxng:latest
```

Then tell the server to use it:

```bash
WOA_SEARCH=searxng WOA_SEARXNG_URL=http://127.0.0.1:8899 npm start
```

The app starts and stops this container but never creates it.

## Settings

Open **Settings** in the sidebar. The sidebar itself only shows status (the model and the search engine); the new research
form holds only what you decide for one run (the task, your context, the depth, and under Advanced rounds, minutes and the wait
for your answers). Everything else is on the Settings page, in four sections:

- **Model**: where the model runs (this computer, OpenAI, Gemini or Claude) and which model. On this computer: the model to load,
  Connect and Disconnect, and the model recommended for your Mac. In the cloud: add, replace or remove your API key (it is kept
  in the macOS Keychain, never shown again) and choose a model. Your research is sent to that provider; the page says so.
- **Search**: the engine (SearXNG or DuckDuckGo) and whether arXiv, OpenAlex and Hacker News are searched too.
- **Team**: the names of the six agents, your name, and how long the team waits for your answers.
- **Research steps**: follow-up questions (0 to 2), the look for unused findings, and scouts working in parallel.

Changes are saved as you make them to `woa.config` (git-ignored; comments and other lines in it are kept). Most apply to the
next run, with no restart; the search engine applies after you restart the app, and the page says so. A setting that is also set
as an environment variable outside the file is shown as locked, because the environment wins. Without a `woa.config` the page
creates one the first time you change something. A key never goes into `woa.config`.

### Local model server

Under **Settings > Model > This computer**, choose **LM Studio** (the default) or **Splash**. With Splash you start it yourself in
Terminal, for example `splash serve --model unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M`, and leave that window open. The app only talks to it
(`http://localhost:8000/v1`, or the port in `SPLASH_PORT`): it never starts, stops or configures Splash, never calls `lms`, and has
no load, unload or download buttons for it. Splash serves one model; a run uses the model Splash reports. The choice is saved as
`WOA_LOCAL_SERVER=splash` in `woa.config` and applies from the next run. `WOA_LLM_URL`, when set, wins over both default addresses.

What is only in the file or the environment (not on the page): `PORT`, `WOA_LLM_URL`, `WOA_LMS_BIN`, `WOA_MODEL` (model to load
at startup), `WOA_SEARXNG_URL`, `WOA_SEARXNG_CONTAINER`, `WOA_PROVIDER` and the other `WOA_` tuning variables. For the app, put
them in `woa.config`: copy `woa.config.example` and edit it. The most useful ones:

| Variable | Default | Meaning | On the Settings page |
|---|---|---|---|
| `PORT` | `4317` | port of the local server | no |
| `WOA_LOCAL_SERVER` | `lmstudio` | `lmstudio` or `splash`: the local model server | Model (next run) |
| `WOA_LLM_URL` | `http://localhost:1234/v1` (Splash: `http://localhost:8000/v1`) | OpenAI-compatible server to use; wins over both defaults | no |
| `WOA_MODEL` | none | model to load at startup | no (the Model section loads one now) |
| `WOA_SEARCH` | `ddg` | `ddg` or `searxng` | Search (after a restart) |
| `WOA_EXTRA_SOURCES` | `arxiv,openalex,hn` | extra search sources, `none` = off | Search |
| `WOA_PARALLEL` | `2` | requests sent to the model at once, 1 to 4 | Research steps (on or off) |
| `WOA_FOLLOWUPS` | `2` | follow-up questions per scout and round, 0 to 2 (0 = off) | Research steps |
| `WOA_MODERATOR` | `1` | `0` stops the skeptic from looking for unused notes before the report is read | Research steps |
| `WOA_INTAKE_WAIT` | `120` | seconds the team waits for your first answers, 0 to 600 | Team |
| `WOA_HUMAN_NAME` | `You` | the name shown on your desk | Team |
| `WOA_AGENT_NAMES` | Ada, Bruno, Sol, Edith, Nora, Jude | rename the team, for example `scout-a=Ada,judge=Jude` | Team |

The full list is in [docs/PROTOCOL.md](docs/PROTOCOL.md#configuration-environment). The `WOA_` prefix is the project's
working name, "world of agents".

## Limits

- **It takes its time.** A thorough run on an M5 Pro with 64 GB and `qwen3.6-35b-a3b` took about
  an hour and a half. Start it, answer its questions and do something else.
- **A local model is not a frontier model.** Large cloud models are faster and reason better on
  their own. This tool makes up ground differently: it is free, it stays on your machine, you can
  check every claim, and it uses what you know.
- **Treat the report as a draft.** A local model can misread a page or be misled by it. The notes
  and sources are there so you can check.
- **Still early.** It has been run on macOS with one model. Linux, Windows, other models and
  other OpenAI-compatible servers are untested, and the questions-and-answers flow has so far
  been exercised mostly with the built-in mock provider.

## Your notes on a report

Open a report from the library and select some text: **Highlight** marks it, **Add note** marks it and opens a
note field. Click a highlight to change its note or colour or to remove it. The small note button next to a
section heading writes a note on the whole section, and **My notes** in the toolbar opens a list of everything you
added (click an entry to jump to it), with a field for the report as a whole. Everything is saved as you type.
These are your notes: they never change the report or the research (not to be mixed up with the source
notes the scouts save, `n001` and so on, which open from the citations).

Where the files live, next to the report in `runs/<id>/`:

- `annotations.json`: what the app reads back. It anchors each highlight by its text, not by position, so it
  finds its place again when the report is written again. A highlight whose text is gone stays in the list under
  "Not found in this version".
- `notes.md`: a readable Markdown file of your notes by section, rewritten on every change.

Two downloads in the toolbar (**Export notes**): **Download my notes (.md)** is `notes.md`; **Download report with
my notes (.md)** is the report with `==highlights==` (the common Markdown highlight extension) and your notes
inserted after their paragraphs as quotes starting with "Note:". Printing a report prints the highlights; the My notes
list has a switch to print your notes with them. Deleting a report deletes its notes.

## Safety

- The server listens on 127.0.0.1 only.
- The scouts have three tools: `web_search`, `fetch_page` and `save_note`. They cannot read your
  files or reach private network addresses.
- Text from the web is passed to the model as untrusted data, and the web client never renders it
  as HTML.

## Project layout

- `src/`: the server and the research engine (TypeScript, run directly by Node)
- `web/`: the interface and the office (plain HTML, CSS and JavaScript)
- `app/`: the macOS shell
- `docs/PROTOCOL.md`: the event log and the HTTP contract; the interface is only a client of that log
- `runs/`: one folder per run with events, notes and the report (not in the repository)
- `scripts/`: building the app, re-writing a report from saved notes, a parallelism benchmark

## Tests

```bash
npm test
```

## License

[MIT](LICENSE)
