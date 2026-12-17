# Roadmap

What is planned and what is known to be missing. Nothing here has a date. If something on this list matters to you, open an issue and say so.

## Later

These come from reading what people ask for in a larger project of the same kind,
[local-deep-research](https://github.com/LearningCircuit/local-deep-research): its most upvoted issues and its
discussions. They are in rough order of how much they matter for runs that take an hour.

### A public accuracy number

`npm run accuracy` runs a set of short factual questions with known answers (SimpleQA or your own) through the team and
grades the answers ([docs/EVAL.md](docs/EVAL.md), "Accuracy on known questions").

Still to do: run a sample of a few hundred SimpleQA questions for each common local model and publish the table. One
question takes minutes, so this is days of model time. If you run it on your machine, send the result row.

## Not verified yet

- **Ollama and llama.cpp on a real machine.** The connected-server path was tested against LM Studio and one other OpenAI-compatible server. Ollama and llama.cpp use the same API but nobody has run them with this app yet.
- **Continuing a finished report, on a real model.** Questions before a run, answers, skips and comments during a run were run on a local Qwen model; "continue this report" was only run with the mock provider.
- **The language of the report, on a real model.** Slovak, Czech and German headings were checked with the mock provider and a stand-in model, not in a full run on a local model.
- **Lookups.** "Who is ...?" was run once on a local Qwen model with a well-known name: the name was searched plainly, the editor asked which namesake was meant, and the report described the right person. That run ended on its time limit in the second round; a lookup should stop sooner. Private people with little public trace are not measured.
- **Large research after the first look.** Open research now also starts with a search of the task as written and follows the new query rules; no full run has been made since.
- **Pause and resume, the queue and Brave Search with a real key** have automated tests only.
