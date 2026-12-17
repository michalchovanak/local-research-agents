# Setup

Everything beyond the [quick start](../README.md#quick-start): requirements, choosing a model, the macOS app,
search, cloud models and the configuration file.

- [Requirements](#requirements)
- [Which model?](#which-model)
- [Local model server: LM Studio, Ollama, llama.cpp or any other](#local-model-server)
- [The macOS app](#the-macos-app)
- [Search with SearXNG](#search-with-searxng-optional)
- [Cloud models and API keys](#cloud-models-and-api-keys)
- [Configuration file](#configuration-file)

## Requirements

- **Node 24 or newer.** No dependencies and no build step.
- **A local model server** with one model: [LM Studio](https://lmstudio.ai) (the default), Ollama,
  llama.cpp, Splash or any other server with an OpenAI-compatible API. See
  [Local model server](#local-model-server).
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

Under **Settings > Model > This computer**, choose the program that runs the model. There are two
kinds.

**Managed: LM Studio (the default).** The app starts LM Studio's server and can load, unload and
download models for you. It loads a model with a 32,768 token context window.

**Connected: everything else.** You start the server yourself and leave it running. The app only
talks to it: it never starts, stops or configures it, and has no load, unload or download buttons
for it.

| Choice | Usual address | How you start it |
|---|---|---|
| Ollama | `http://localhost:11434/v1` | `ollama serve` (or the Ollama app) |
| llama.cpp | `http://localhost:8080/v1` | `llama-server -m <model.gguf> -c 32768` |
| Splash | `http://localhost:8000/v1` (or the port in `SPLASH_PORT`) | `splash serve --model <model>` |
| Other server | the address you type | vLLM, Jan, KoboldCpp, LocalAI, a machine on your network |

For a connected server the Settings page shows:

- **Address.** Empty means the usual address above. You can type `localhost:11434`; the page adds
  `http://` and `/v1`. Only plain `http` and `https` addresses are accepted.
- **Model.** The models the server lists at `/v1/models`. If it lists one, that one is used. If
  it lists several, you choose one and the team uses it. Splash serves one model per process, so
  there is nothing to choose.

What a connected server needs:

- **An OpenAI-compatible API** with `GET /v1/models` and `POST /v1/chat/completions`.
- **Tool calling.** The scouts work through three tools, so the model and the server must support
  function calls in the OpenAI format.
- **About 32,000 tokens of context.** The app cannot set this on a connected server; set it where
  you start the server (for Ollama the context length setting, for llama.cpp `-c`). With a smaller
  window long pages and notes are cut short and the report gets worse.
- **Parallel requests.** The team sends up to `LRA_PARALLEL` requests at once (2 by default). If
  your server handles one request at a time, it still works, only slower. Some servers divide the
  context window among parallel slots; if yours does, raise the window or turn off parallel
  requests under **Settings > Research steps**.
- **No API key.** A local server that asks for a key is not supported yet.

If the address is not this computer, your task, the pages the team reads and its notes are sent to
that machine. The page tells you when that is the case.

The choices are saved in `lra.config` as `LRA_LOCAL_SERVER` (`lmstudio`, `ollama`, `llamacpp`,
`splash` or `custom`), `LRA_LLM_URL` (the address) and `LRA_LOCAL_MODEL` (the model on a connected
server), and apply from the next run. `LRA_LLM_URL`, when set, wins over every usual address.

Status: LM Studio and Splash have been used for full research runs. Ollama, llama.cpp and other
servers share Splash's code path and are tested against a stand-in server, but nobody has reported
a full run on them yet. If you try one, please open an issue with what you saw.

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

- The app starts the server, LM Studio's server, the search container and, when it is not running,
  Docker (OrbStack or Docker Desktop). On quit it shuts down what it started itself and nothing
  else: the model it loaded is unloaded, and Docker is stopped unless you started containers of
  your own in it in the meantime. The same happens when the app crashes or is force quit.
  A research run that is active at that moment is paused, not lost: resume it from the library.
- A model server you started yourself (Ollama, llama.cpp, Splash) and a model you loaded in LM
  Studio yourself keep running.
- With `npm start`, Ctrl+C or closing the Terminal window unloads the model you loaded from the
  Settings page.
- After you update the project, rebuild the app with `npm run build:app`.
- If the server is already running (for example from `npm start`), the app attaches to it and
  leaves it running when you quit.
- Closing the window does not quit. Use Cmd-Q or the **Quit** button in the sidebar.
- When the team has a question for you, the app plays a sound, shows a notification and puts a
  badge on its Dock icon.
- The build is ad-hoc signed, so the first launch needs right-click, Open, Open.
- Log: `~/Library/Logs/local-research-agents.log`.

## Search with SearXNG (optional)

There are two ways to search, and the first needs nothing:

| | Set-up | When to use it |
|---|---|---|
| **DuckDuckGo** (the default) | none | To try the tool, and for occasional research. It limits how fast you can search. |
| **SearXNG** | Docker or OrbStack, and one command | For regular or long research. It asks several search engines at once from a container on your own computer, so one blocked engine does not stop the run. |
| **Brave Search** | your own API key | An official search API: it does not block you, it bills or limits you by your plan. Paste the key under Settings, Search. It is kept where the cloud model keys are kept (the macOS Keychain or a private file outside the project); `BRAVE_API_KEY` in the environment works too. Your search words go to Brave. |

**When an engine fails.** A search that the chosen engine cannot answer (blocked, rate-limited,
down) goes to the next engine you have set up: Brave Search if it has a key, SearXNG if it is
there, and DuckDuckGo last. The feed says when that happens, and the engine that failed is passed
over for three minutes. This works the same in the app and with `npm start`. Turn it off under
Settings, Search (`LRA_SEARCH_FALLBACK=0`) to ask only the chosen engine.

To set up SearXNG, with Docker or OrbStack running:

```bash
npm run searxng
```

The command writes `searxng/settings.yml` with a fresh secret key, creates a container named
`lra-searxng` on `http://127.0.0.1:8899`, waits until it answers a search and notes the address in
`lra.config`. Running it again is safe: it starts the container if it is stopped and never
overwrites your settings file. `npm run searxng -- remove` removes the container and keeps the
settings.

Then:

- **In the macOS app** nothing more is needed. From its next start the app uses SearXNG, starts
  and stops the container for you, and falls back to DuckDuckGo when Docker is not running.
- **From a terminal**, start the tool with the search engine named, as the command prints at the end:

  ```bash
  LRA_SEARCH=searxng LRA_SEARXNG_URL=http://127.0.0.1:8899 npm start
  ```

  Started this way the container has to be running already (`docker start lra-searxng`).

The settings file turns on more web engines than SearXNG's default. With only one or two, a busy
day of research gets them blocked and every search comes back empty; the team then stops the run
and says so. You can edit `searxng/settings.yml`; restart the container afterwards.

If port 8899 is taken, choose another: `LRA_SEARXNG_URL=http://127.0.0.1:8898 npm run searxng`.

The app starts and stops this container but never creates it; `npm run searxng` is the one place
that does.

## Cloud models and API keys

Cloud models are optional. If you want a faster or stronger model you can pick OpenAI, Gemini or
Claude in **Settings > Model** and paste your own API key. Nothing changes until you do.

With a cloud provider, your task, your context, the pages the team reads and its notes are sent to
that provider with each request, and usage is billed to your key. The app asks you once per
provider before the first run. Search and page requests go to the web as before.

Keys are read from `OPENAI_API_KEY`, `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) and `ANTHROPIC_API_KEY`
if set. Keys you paste into the page are kept in the macOS Keychain, or in a private file
(`~/.config/local-research-agents/keys.json`, readable only by you) on other systems. A key is
never shown again, and never written to a report, note, log or `lra.config`. The app shows token
counts for each run but no prices.

## Configuration file

The Settings page saves its changes to `lra.config` in the project folder (git-ignored; comments
and other lines in it are kept). Without a `lra.config` the page creates one the first time you
change something. To start from a template, copy `lra.config.example`.

Most settings apply to the next run with no restart; the search engine applies after you restart
the app, and the page says so. A setting that is also set as an environment variable outside the
file is shown as locked, because the environment wins.

Some variables are only in the file or the environment, not on the page: `PORT`,
`LRA_LMS_BIN`, `LRA_MODEL`, `LRA_SEARXNG_URL`, `LRA_SEARXNG_CONTAINER`, `LRA_PROVIDER` and the
other `LRA_` tuning variables. The most useful ones:

| Variable | Default | Meaning | On the Settings page |
|---|---|---|---|
| `PORT` | `4317` | port of the local server | no |
| `LRA_LOCAL_SERVER` | `lmstudio` | `lmstudio`, `ollama`, `llamacpp`, `splash` or `custom`: the local model server | Model (next run) |
| `LRA_LLM_URL` | the usual address of the chosen server | address of the OpenAI-compatible server; wins over every usual address | Model, for a connected server (next run) |
| `LRA_LOCAL_MODEL` | none | the model to use on a connected server that lists several | Model (next run) |
| `LRA_MODEL` | none | model to load at startup | no (the Model section loads one now) |
| `LRA_TEMPERATURE` | none | one temperature for every model call, 0 to 2; unset = the team's own (0.2 to 0.4 by the kind of work) | Model (next run) |
| `LRA_MAX_REPLY` | none | the most tokens the model may write in one reply, 256 to 200000; unset = no limit of your own | Model (next run) |
| `LRA_SEARCH` | `ddg` | `ddg`, `searxng` or `brave` | Search (after a restart) |
| `LRA_SEARCH_FALLBACK` | `1` | `0` asks only the chosen engine | Search |
| `LRA_EXTRA_SOURCES` | `arxiv,openalex,hn` | extra search sources, `none` = off | Search |
| `LRA_FIRST_LOOK` | `1` | `0` plans from the task alone, without searching it first | — |
| `LRA_PARALLEL` | `2` | requests sent to the model at once, 1 to 4 | Research steps (on or off) |
| `LRA_FOLLOWUPS` | `2` | follow-up questions per scout and round, 0 to 2 (0 = off) | Research steps |
| `LRA_MODERATOR` | `1` | `0` stops the skeptic from looking for unused notes before the report is read | Research steps |
| `LRA_INTAKE_WAIT` | `120` | seconds the team waits for your first answers, 0 to 600 | Team |
| `LRA_HUMAN_NAME` | `You` | the name shown on your desk | Team |
| `LRA_AGENT_NAMES` | Ada, Bruno, Sol, Edith, Nora, Jude | rename the team, for example `scout-a=Ada,judge=Jude` | Team |

The full list is in [PROTOCOL.md](PROTOCOL.md#configuration-environment). `LRA_` stands for
Local Research Agents.
