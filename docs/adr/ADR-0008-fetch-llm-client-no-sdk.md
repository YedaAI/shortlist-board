# ADR-0008: One fetch-based model client for the server and the browser, no SDK

- **Status:** Accepted 2026-11-20
- **Date:** 2026-11-20
- **Deciders:** Yeda AI

## Context
ADR-0006 named the official `@anthropic-ai/sdk`. The design needs two model paths: the server with the demo key, and the browser with the user's own key (ADR-0007). On 2026-11-20 a direct check showed that `api.anthropic.com/v1/messages` answers a CORS preflight with `access-control-allow-origin: *` and allows the `anthropic-dangerous-direct-browser-access` header. The request we send is small: one Messages call with `output_config.format` and `effort`.

## Decision
We use one small client, `httpLlmClient()` in `src/core/ai/llm.ts`. It takes an injected `fetch`, so `core` still does no I/O of its own. The server adapter (`src/server/anthropic`) passes the demo key. The BYOK adapter (`src/web/byok`) passes the user's key and the browser header. The SDK is not a dependency.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Official SDK on both sides | Typed, maintained | One more package to review, ships to the browser, two adapters to keep in step | Supply-chain cost for one endpoint |
| SDK on the server, fetch in the browser | SDK where the key is secret | Two code paths for the same call; the evals would test only one | Drift between demo and BYOK |

## Consequences
- **Positive:** one code path for demo, BYOK and evals; no SDK in the bundle; error classes match the spend model (400/401/429 not billed; timeout and 5xx billed at worst case).
- **Negative:** we track API changes ourselves. A breaking change shows up in the eval runner and the smoke test.
- **Reversal cost:** low. Replace the body of `httpLlmClient()`; the `LlmClient` seam stays.
