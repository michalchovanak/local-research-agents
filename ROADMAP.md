# Roadmap

What is planned and what is known to be missing. Nothing here has a date. If something on this list matters to you, open an issue and say so.

## Next

### Search: Brave Search and a fallback between engines

Today there are two engines: DuckDuckGo (no setup) and SearXNG (your own container). When the chosen engine fails, a run started with `npm start` has nothing to fall back to; only the macOS app goes back to DuckDuckGo.

Planned:

- Brave Search as a third engine, with your own API key, stored the same way as the keys for cloud models.
- A fallback order between the engines you have set up, so a run does not stop when one of them is blocked or down.

Not planned: proxies or other ways around an engine's blocking. An official API is the answer to that.

## Later

These come from reading what people ask for in a larger project of the same kind,
[local-deep-research](https://github.com/LearningCircuit/local-deep-research): its most upvoted issues and its
discussions. They are in rough order of how much they matter for runs that take an hour.

### Pause and resume

Today a run can be stopped, and a finished run can be continued. A run cannot be paused, and a run that was cut off by a
crash or a restart is marked as finished; the work in progress at that moment is lost.

Planned:

- A pause that lets the current model call finish, writes the state to the run folder and frees the model, so the
  computer can be used for something else.
- Resume from that state, and the same resume for a run that was interrupted by a crash, a restart or a model server
  that went away.

### A queue of runs

Today a second run is refused while one is active.

Planned: add a task to a queue and let the runs go one after another while you are away. A queued run that reaches a
question for you records its assumption and goes on, as it does today when nobody answers.

### Output format as its own field

Today the task text is the only place to say what the result should look like.

Planned: a separate choice next to the task, for example a full report, a one-page summary or a comparison table. The
question and the wanted shape are two different things and the model follows them better apart. Whatever the format,
the report does not open with background the reader already knows or close with "future research".

### Your own documents as a source

Today the team reads only the web and what you type as context.

Planned, in a small form: point a run at a folder of PDFs and notes, and the scouts can quote from them with the same
note-and-source trail as a web page. Not planned: a library that downloads and indexes every source of every run.

### A public accuracy number

The evaluation harness ([docs/EVAL.md](docs/EVAL.md)) measures citations and coverage, not whether the answer is right.

Planned: run a known question set such as SimpleQA and publish the result per model, so people can see which local
models work before downloading one.

## Not verified yet

- **Ollama and llama.cpp on a real machine.** The connected-server path was tested against LM Studio and one other OpenAI-compatible server. Ollama and llama.cpp use the same API but nobody has run them with this app yet.
- **Comments and questions during a run, on a real model.** The human-in-the-loop flow was exercised mainly with the mock provider.

## Known issues

- The comment panel in the web page does not unsubscribe its listeners when it is closed. It is a slow memory leak in a long session, not a functional bug.
