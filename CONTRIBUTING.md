# Contributing

Thanks for looking. This is an early project with one maintainer, and help is welcome, including
help that is not code.

## Where help is needed most

- **Run it on your machine and say what happened.** It has only been run on one Apple-silicon Mac.
  Reports from Linux, Windows, Intel Macs and Macs with less memory are valuable even when
  everything works.
- **Try other models.** Only two local models have been measured. If you run another one, open an
  issue with the model, your hardware, how long a run took and how good the report was.
- **Search.** Web search is the weakest part: public engines block busy research. Ideas and code
  for steadier search are welcome.
- **Report quality.** If a report is wrong, thin or badly written, open an issue with the task and
  what was wrong. `npm run eval` scores a run; see [docs/EVAL.md](docs/EVAL.md).
- **The office.** The pixel-art view has rough edges. Original art only, nothing taken from
  existing games.
- **Documentation.** If something here confused you on first read, that is a bug.

## How to contribute

- **A bug or an idea:** open an [issue](https://github.com/michalchovanak/local-research-agents/issues).
  For a bug, say what you did, what you expected and what happened, plus your system, Node version
  and model.
- **A small fix:** open a pull request directly.
- **A larger change:** open an issue first so we can agree on the approach before you spend time
  on it.

Do not paste API keys, private research tasks or anything else you would not publish into an issue.

## Working on the code

```bash
git clone https://github.com/michalchovanak/local-research-agents.git
```

```bash
cd local-research-agents
```

Run it without a model or a network. Mock mode fakes both:

```bash
npm run mock
```

Run the tests:

```bash
npm test
```

There is nothing to install and nothing to build: Node 24 runs the TypeScript in `src/` directly,
and `web/` is plain HTML, CSS and JavaScript served from disk.

Project layout:

- `src/`: the server and the research engine
- `web/`: the interface and the office
- `app/`: the macOS shell (Swift); rebuild with `npm run build:app`
- `test/`: tests, run by `node --test`
- `docs/PROTOCOL.md`: the event log and the HTTP contract; the interface is only a client of that log
- `scripts/`: building the app, re-writing a report from saved notes, evaluation
- `runs/`: one folder per run (not in the repository)

## Ground rules for changes

- **No dependencies.** The project has none, and that is on purpose.
- **Tests pass.** Add a test for behaviour you add or fix.
- **Changes to the engine need a restart** of the server or the app; changes in `web/` only need a
  page reload.
- **Text from the web is untrusted.** The client never renders it as HTML (no `innerHTML`), and the
  agents get no tools beyond `web_search`, `fetch_page` and `save_note`.
- **Keep the event log the contract.** If you add or change an event or an endpoint, update
  `docs/PROTOCOL.md` in the same pull request.
- **Plain language in the interface**, in English.

By contributing you agree that your work is released under the [MIT license](LICENSE).
