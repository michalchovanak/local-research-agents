# Local Research Agents

**A research team that runs on your own computer and keeps you in the process.**

You give it a question. Six agents, all played by one local model, search the web, save notes
with sources and write a cited report in the language you asked in. Along the way they ask you
what they cannot know, and you can check and correct their work while it happens.

By default it is free and needs no API key. The model, your task and your notes stay on your
machine; only search queries and page requests go to the web.

![The office during a run: six agents at work, the team panel and the feed](docs/screenshot-live.png)

> **Status:** early prototype, built and tested on one Apple-silicon Mac.
>
> **Looking for contributors.** If you can run it on other hardware, try other models, or want to
> work on search, report quality or the interface, you are welcome. See [Contributing](#contributing).

## Why

Most AI tools try to take the person out of the process. But the tool does not know your budget,
your constraints or what you have already tried, so it confidently answers a question you did not
quite ask. This one involves you more instead:

- **Before the run** you add your context. The team treats it as fact and marks it in the report.
  You can also point it at a folder of your own PDFs and notes; it quotes them like any source.
- **At the start** the team searches for your task as you wrote it and shows you the first
  results. Then the editor asks a few questions whose answers would change the result, for
  example which of two people with the same name you mean.
- **During the run** you can mark any note as wrong, important or worth following up.
- **Any time** you can pause a run and resume it later from the same step. A run cut off by a crash
  or by closing the app is paused, not lost.
- **Afterwards** every sentence points to a note and every note to its source, so you can check
  the team instead of trusting it.
- **On the finished report** you keep working: highlight passages and write your own comments on
  a sentence, a section or the whole report. They are saved as you type in a plain Markdown file
  next to the report, and you can download the report with your comments in it as one Markdown
  file. So what you send to colleagues is the research together with what you think of it.

If you are away, nothing waits for long: the team writes down the assumption it made and lists it
in the report.

## Quick start

You need [Node 24](https://nodejs.org) or newer and a local model server. The quick start uses
[LM Studio](https://lmstudio.ai), which the tool can start and load for you. Ollama, llama.cpp and
any other server with an OpenAI-compatible API work too: see
[Other model servers](#other-model-servers). There is nothing else to install and nothing to build.

1. Get the project:

   ```bash
   git clone https://github.com/michalchovanak/local-research-agents.git
   ```

   ```bash
   cd local-research-agents
   ```

2. Start LM Studio's local server.
3. Start the tool:

   ```bash
   npm start
   ```

4. Open http://localhost:4317. Under **Settings > Model**, pick a model. On a fresh install the
   tool suggests one that fits your Mac's memory and can download it for you.
5. Go to **New research**, type your task, add your context and press **Start**.

You choose the depth (2, 4 or 8 rounds) and the result: a full report, a one-page summary or a
comparison table. A thorough run takes from 40 to 90 minutes on an M5 Pro with 64 GB. Start it,
answer its questions and do something else. Tasks you add while one is running wait in a queue
and start by themselves.

Search works out of the box through DuckDuckGo. For regular or long research, a local SearXNG
container is steadier; with Docker or OrbStack running it is one command, `npm run searxng`
([details](docs/SETUP.md#search-with-searxng-optional)). Brave Search works with your own API
key, and when one engine is blocked the search goes to the next one you have set up. Cloud
models with your own key are in [docs/SETUP.md](docs/SETUP.md).

### Other model servers

LM Studio is the default, not a requirement. Under **Settings > Model > Local model server** you
can choose:

| Server | What the tool does |
|---|---|
| **LM Studio** | Starts its server and loads, unloads and downloads models for you. |
| **Ollama**, **llama.cpp**, **Splash** | You start the server. The tool talks to it at its usual address and lets you pick one of the models it lists. |
| **Other server** | The same, at any address you type: vLLM, Jan, KoboldCpp, LocalAI or a machine on your network. |

The model needs tool calling and a context window of about 32,000 tokens, which you set where you
start the server. Details are in [docs/SETUP.md](docs/SETUP.md#local-model-server).

## The macOS app

On a Mac you can run it as a normal app in its own window instead of a browser tab. The app starts
the server, LM Studio's server and the search container for you, and notifies you with a sound and
a Dock badge when the team has a question.

There is no download yet; you build it once from the source (macOS 13 or newer and the Xcode
Command Line Tools):

```bash
npm run build:app
```

```bash
npm run app
```

This creates `Local Research Agents.app` in the project folder. Keep it there. The build is ad-hoc
signed, so the first launch needs right-click, Open, Open. More in
[docs/SETUP.md](docs/SETUP.md#the-macos-app).

## What you get

- **A cited report**, with a section on what the team could not find out. Its headings follow
  the language of your task (English, Slovak, Czech and German; other languages keep a few fixed
  words in English).
- **A short answer to a short question.** "Who is ...?" or "What is ...?" is treated as a lookup:
  a few questions about that one subject, plain searches for its name, and people with the same
  name listed apart.
- **The drawer**: every note the scouts saved, with its source, a quote and the skeptic's verdict.
- **A work log**: who searched for what, which pages were read, what was kept and why.
- **The office**: a live pixel-art view of the team at work. Any finished run can be replayed.
- **Your desk**: the team's questions, your answers and the assumptions it made.
- **Your own comments on the report**: highlights and notes on any passage, section or the report
  as a whole, kept in `notes.md` next to the report. Download just your notes, or the report with
  your notes in place, as Markdown to share. More in
  [docs/USING.md](docs/USING.md#your-notes-on-a-report).

## How it works

One model plays six roles in turn: two **scouts** search and save notes, a **skeptic** checks
every note, an **editor** writes the report from the notes, a **reader** flags terms that need
explaining and a **judge** scores the result. Below 8 out of 10, the team goes another round after
the gaps.

A run starts with a first look: the task goes to the search engine as you wrote it, and the plan
is made from those results, not from what the model remembers. Open research is then split into
questions across six angles: what others do, studies, new technology, forecasts, costs and risks.
Each question is searched plainly first and more narrowly after that, and a search that finds
nothing is asked again in simpler words.

More in [docs/USING.md](docs/USING.md#how-a-run-works).

## Limits

- **A local model is not a frontier model.** Large cloud models are faster and reason better on
  their own. This tool makes up ground differently: it is free, it stays on your machine, you can
  check every claim, and it uses what you know.
- **Treat the report as a draft.** A local model can misread a page or be misled by it. The notes
  and sources are there so you can check.
- **Search can be blocked.** Public search engines limit busy research. The search then goes to
  the next engine you have set up; when every one is blocked, the run stops and says so.
- **Finding a private person is hard.** The team sees only what public search engines return.
  For someone with a common name, tell it where they work or in which town.
- **Still early.** It has been run on macOS with two models, through LM Studio and Splash. Ollama,
  llama.cpp and other OpenAI-compatible servers use the same code path and are covered by
  automated tests against a stand-in server, but have not been run for a full research yet.
  Linux, Windows and other models are untested. The newest parts (the first look, lookups, the
  language of the report, the queue, pause and resume) have automated tests and few real runs
  behind them; [ROADMAP.md](ROADMAP.md) lists what is not verified. Reports from your setup are
  welcome.

## Privacy and safety

- The server listens on 127.0.0.1 only.
- With a local model, only search queries and page requests leave your machine. If you point the
  tool at a model server on another machine, your task and notes go to that machine, and the
  Settings page says so.
- With a cloud model, your task, your context, the pages the team reads and its notes are sent to
  that provider. The app asks you once per provider before the first run.
- The scouts have three tools: `web_search`, `fetch_page` and `save_note`. They cannot read your
  files or reach private network addresses.
- Text from the web is passed to the model as untrusted data and is never rendered as HTML.

## Documentation

- [Setup](docs/SETUP.md): requirements, choosing a model, the macOS app, search, cloud models, configuration
- [Using the app](docs/USING.md): starting a run, working with the team, settings, your notes
- [Protocol](docs/PROTOCOL.md): the event log, the HTTP contract and every configuration variable
- [Evaluation](docs/EVAL.md): how runs are scored and compared, and accuracy on questions with known answers
- [Roadmap](ROADMAP.md): what is planned and what is not verified yet

## Contributing

This is a one-person project and it needs more people. The most useful things right now:

- **Run it and report back**, especially on Linux, Windows or a Mac with less memory.
- **Try another model** and tell us how long a run took and how good the report was.
- **Help with search**, the weakest part today.
- **Improve the interface, the office or these docs.**

Open an [issue](https://github.com/michalchovanak/local-research-agents/issues) to say what you
tried or what you would like to work on. [CONTRIBUTING.md](CONTRIBUTING.md) has the details and
the ground rules.

## License

[MIT](LICENSE)
