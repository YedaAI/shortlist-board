# ADR-0007: Demo cost cap and bring-your-own-key

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
The demo has a hard cap of $20/month. BYOK lifts the cap for that user. The demo key must stay secret. A user's key must stay out of our logs and storage.

## Decision
1. **Cap.** We will enforce the cap with an atomic reserve-then-settle ledger in Postgres, with daily and per-IP sub-caps, a kill switch and a provider workspace spend limit.
2. **BYOK.** The browser calls the provider directly with the user's key, held in memory. Our server never receives the key.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Alert only, no enforced cap | Simple | The bill is not bounded | A hard cap is a requirement |
| Provider spend limit only | No code | All users lose the demo at once with no clear message. No per-IP fairness | Kept as the second line only |
| BYOK through our server (key in a header) | One code path | The key passes through our logs and error paths | Higher leak risk |

## Consequences
- **Positive:** the bill is bounded per call, per day and per month. The key never reaches us.
- **Negative / cost:** BYOK needs browser CORS support from the provider. A check on 2026-11-20 confirmed it (ADR-0006), so no server fallback is built. An XSS on our origin could read the key.
- **Reversal cost / exit path:** low.
- **Follow-ups:** set the workspace spend limit and the billing alert before launch.

## Amendment — security review 2026-11-16

H2, M4 and M6 apply. A reservation is released only when the provider surely did not bill. Every other failure and every stale reservation settles at the worst case. The three caps (month, day, IP-day) update in one transaction. The BYOK fallback uses only the three task endpoints. CSP does not protect the BYOK key; XSS controls and dependency review do. See ARCHITECTURE.md, "Design security review".
