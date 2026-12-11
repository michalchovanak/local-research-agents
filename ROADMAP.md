# Roadmap

What is planned and what is known to be missing. Nothing here has a date. If something on this list matters to you, open an issue and say so.

## Later

These come from reading what people ask for in a larger project of the same kind,
[local-deep-research](https://github.com/LearningCircuit/local-deep-research): its most upvoted issues and its
discussions. They are in rough order of how much they matter for runs that take an hour.

### A public accuracy number

The evaluation harness ([docs/EVAL.md](docs/EVAL.md)) measures citations and coverage, not whether the answer is right.

Planned: run a known question set such as SimpleQA and publish the result per model, so people can see which local
models work before downloading one.

## Not verified yet

- **Ollama and llama.cpp on a real machine.** The connected-server path was tested against LM Studio and one other OpenAI-compatible server. Ollama and llama.cpp use the same API but nobody has run them with this app yet.
- **Comments and questions during a run, on a real model.** The human-in-the-loop flow was exercised mainly with the mock provider.
