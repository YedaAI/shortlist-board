# ADR-0006: Model step — Anthropic structured outputs with provenance, measured model pin

- **Status:** Accepted 2026-11-16. Pin set 2026-11-20: `claude-haiku-5-5`, effort `low`
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
- Accuracy bars: extraction ≥ 90% on 30 labelled options, and request-to-filter ≥ 90% on 50 labelled requests.
- Cost: the demo has a hard cap of $20/month. The cap must cover about 100 demo boards a month.
- Latency: 10 options in ≤ 20 s.
- Forced `tool_choice` returned a 400 on Opus and Sonnet 5.5 at design time.
- Opus 5.5 thinking cannot be turned off, so it adds cost and latency.

## Decision
- We will use Anthropic structured outputs (`output_config.format` with a JSON Schema), then a zod re-parse, then a verbatim-span provenance check. A value without a verbatim quote from the paste becomes null with a "check it" flag.
- Extraction runs as one catalog call plus parallel calls per option (concurrency 5).
- `MODEL_PIN` lives in one place in `src/core/ai`.
- We pick the pin from measurements: a 3-model matrix on both eval sets, 3 trials each.
- The client is a small fetch-based client, not the SDK (ADR-0008).

## Alternatives considered (design-time estimate per 10-option board with 5 filter requests)
| Option | Pros | Cons | Cost per board / boards per $20 |
|---|---|---|---|
| `claude-opus-5-5` | Likely highest accuracy | Thinking adds cost and latency | $0.41–0.89 / about 22–49 |
| `claude-sonnet-5-5` | Middle cost | Accuracy not measured at design time | $0.13–0.29 / about 69–154 |
| `claude-haiku-5-5` | Fits the cap many times over | Risk on messy text | about $0.006 / about 3,300 |
| Split: one model for extraction, another for filters | Tunes each step | Two pins, two eval tracks | Depends on the pair |
| Forced tool use | — | Returned a 400 on Opus/Sonnet 5.5 | Rejected |

## Consequences
- **Positive:** schema-bound output. Invented values become null + flag.
- **Negative / cost:** the provenance check lowers recall. The eval measures the net effect.
- **Reversal cost / exit path:** a pin change is one line plus a paid eval run, so it is cheap. The eval-freshness test in the gate fails until the run is done.

## Amendment — security review 2026-11-16

H1 and L3/L4 apply. The zod parse and the provenance check run inside each server endpoint, not only in the browser. Free-text fields get caps. `/api/ai/option` accepts only segments of a ticketed paste. See ARCHITECTURE.md, "Design security review".

## Amendment — measured result and pin, 2026-11-20

A throwaway prototype ran the 3-model matrix on 2026-11-20 (3 trials each, effort `low`, total spend $3.82). The prototype code is not in this repo. The product-path results are in `evals/results/`.

| Model | Extraction mean (min) | Filters mean (min) | 10-option p95 | Board cost | Boards per $20 |
|---|---|---|---|---|---|
| claude-haiku-5-5 | 99.0% (98.7%) | 98.0% (98.0%) | 11.7 s | $0.0055 | 3,655 |
| claude-sonnet-5-5 | 98.7% (98.7%) | 100% (100%) | 10.9 s | $0.1013 | 197 |
| claude-opus-5-5 | 98.1% (97.9%) | 100% (100%) | 15.3 s | $0.2012 | 99 (misses about 100) |

**Pin: `claude-haiku-5-5`, effort `low`.** It passes all bars, has the highest extraction score, and fits the cap 18× more boards than Sonnet. Reversal: one line plus a paid eval run.

**Schema finding.** The API rejects a structured-output schema with more than 16 union-typed parameters (HTTP 400). Nullable cells (`anyOf [T, null]`) for 12 attributes need 24 or more. The option schema therefore uses a `found` boolean per cell, a non-null `value` and `span`, and `per: "none"` for money. Code maps these back to null before the zod re-parse.

**BYOK check.** `api.anthropic.com/v1/messages` answers a CORS preflight with `access-control-allow-origin: *` and allows the `anthropic-dangerous-direct-browser-access` header (checked 2026-11-20). The ADR-0007 server fallback is not needed.
