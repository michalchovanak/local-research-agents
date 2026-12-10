# Setup

Everything beyond the [quick start](../README.md#try-it-in-a-minute): requirements, choosing a model, the macOS app,
search, cloud models and the configuration file.

- [Requirements](#requirements)
- [Which model?](#which-model)
- [Local model server: LM Studio or Splash](#local-model-server)
- [The macOS app](#the-macos-app)
- [Search with SearXNG](#search-with-searxng-optional)
- [Cloud models and API keys](#cloud-models-and-api-keys)
- [Configuration file](#configuration-file)

## Requirements

- **Node 24 or newer.** No dependencies and no build step.
- **[LM Studio](https://lmstudio.ai)** with one model, or any other OpenAI-compatible server.
- **Optional: Docker or OrbStack** for a local SearXNG search container. Without it the scouts
  search through DuckDuckGo.
- **Optional: macOS 13 or newer** and the Xcode Command Line Tools, for the native app.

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

## Local model server

Under **Settings > Model > This computer**, choose **LM Studio** (the default) or **Splash**.

With LM Studio the app can load, unload and download models for you.

With Splash you start it yourself in Terminal, for example
`splash serve --model unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_M`, and leave that window open. The app only
talks to it (`http://localhost:8000/v1`, or the port in `SPLASH_PORT`): it never starts, stops or
configures Splash, never calls `lms`, and has no load, unload or download buttons for it. Splash
serves one model; a run uses the model Splash reports.

The choice is saved as `WOA_LOCAL_SERVER=splash` in `woa.config` and applies from the next run.
`WOA_LLM_URL`, when set, wins over both default addresses.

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
- When the team has a question for you, the app plays a sound, shows a notification and puts a
  badge on its Dock icon.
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

The `engines` block turns on more web engines than the default. With only one or two, a busy day
of research gets them blocked and every search comes back empty; the team then stops the run and
says so.

Create the container once:

```bash
docker run -d --name woa-searxng -p 127.0.0.1:8899:8080 -v "$PWD/searxng:/etc/searxng" searxng/searxng:latest
```

Then tell the server to use it:

```bash
WOA_SEARCH=searxng WOA_SEARXNG_URL=http://127.0.0.1:8899 npm start
```

The app starts and stops this container but never creates it.

## Cloud models and API keys

Cloud models are optional. If you want a faster or stronger model you can pick OpenAI, Gemini or
Claude in **Settings > Model** and paste your own API key. Nothing changes until you do.

With a cloud provider, your task, your context, the pages the team reads and its notes are sent to
that provider with each request, and usage is billed to your key. The app asks you once per
provider before the first run. Search and page requests go to the web as before.

Keys are read from `OPENAI_API_KEY`, `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) and `ANTHROPIC_API_KEY`
if set. Keys you paste into the page are kept in the macOS Keychain, or in a private file
(`~/.config/local-research-agents/keys.json`, readable only by you) on other systems. A key is
never shown again, and never written to a report, note, log or `woa.config`. The app shows token
counts for each run but no prices.

## Configuration file

The Settings page saves its changes to `woa.config` in the project folder (git-ignored; comments
and other lines in it are kept). Without a `woa.config` the page creates one the first time you
change something. To start from a template, copy `woa.config.example`.

Most settings apply to the next run with no restart; the search engine applies after you restart
the app, and the page says so. A setting that is also set as an environment variable outside the
file is shown as locked, because the environment wins.

Some variables are only in the file or the environment, not on the page: `PORT`, `WOA_LLM_URL`,
`WOA_LMS_BIN`, `WOA_MODEL`, `WOA_SEARXNG_URL`, `WOA_SEARXNG_CONTAINER`, `WOA_PROVIDER` and the
other `WOA_` tuning variables. The most useful ones:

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

The full list is in [PROTOCOL.md](PROTOCOL.md#configuration-environment). The `WOA_` prefix is the
project's working name, "world of agents".
