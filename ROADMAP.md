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
