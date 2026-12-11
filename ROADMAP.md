# Roadmap

What is planned and what is known to be missing. Nothing here has a date. If something on this list matters to you, open an issue and say so.

## Next

### Inference parameters in Settings

Today the temperature is fixed in the code by the kind of work: 0.2 for replies that must be JSON (plan, skeptic, comment triage, judge), 0.3 for report sections and as the default, 0.4 in one writing step. The reply length is capped only where the engine decides it. `top_p`, the context window and other sampling options are not sent at all, so the model server's own settings apply.

Planned:

- An optional temperature in Settings. Empty keeps the values above; a number replaces them everywhere. Some models have a recommended temperature of their own.
- An optional cap on the number of tokens in a reply.
- Context window and the rest of the sampling options stay with the model server, where people already set them.

### Search: Brave Search and a fallback between engines

Today there are two engines: DuckDuckGo (no setup) and SearXNG (your own container). When the chosen engine fails, a run started with `npm start` has nothing to fall back to; only the macOS app goes back to DuckDuckGo.

Planned:

- Brave Search as a third engine, with your own API key, stored the same way as the keys for cloud models.
- A fallback order between the engines you have set up, so a run does not stop when one of them is blocked or down.

Not planned: proxies or other ways around an engine's blocking. An official API is the answer to that.

## Not verified yet

- **Ollama and llama.cpp on a real machine.** The connected-server path was tested against LM Studio and one other OpenAI-compatible server. Ollama and llama.cpp use the same API but nobody has run them with this app yet.
- **Comments and questions during a run, on a real model.** The human-in-the-loop flow was exercised mainly with the mock provider.

## Known issues

- The comment panel in the web page does not unsubscribe its listeners when it is closed. It is a slow memory leak in a long session, not a functional bug.
