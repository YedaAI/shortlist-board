# ADR-0004: Postgres store with a 30-day retention clock

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
The data is relational: boards, options, votes. The demo cap needs an atomic ledger. Retention is 30 days after the last edit. Free tools come first.

## Decision
We will store data in Postgres on Neon's free tier behind `SqlExecutor`, and use PGlite as the real local stand-in in tests. Per-board dynamic attributes go in JSONB. Expiry is enforced on read and by a daily purge.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Upstash Redis with TTL | TTL built in | Redis as the primary store for data that cannot be rebuilt. No relations | Wrong fit for data that cannot be rebuilt |
| Turso / SQLite | Small, cheap | A second SQL dialect for the tests | PGlite gives same-engine tests |

## Consequences
- **Positive:** one store for data, ledger and limits. Same-engine tests.
- **Negative / cost:** Neon cold starts `[inferred]`. Neon's restore window keeps deleted rows for a short time `[inferred]`.
- **Reversal cost / exit path:** plain SQL, so any Postgres works. A host move is a dump and a restore.
- **Follow-ups:** write the data map. Check the free-tier limits on Neon's own page.

## Amendment — security review 2026-11-16

M1, M5 and M8 apply. `authorize()` checks `expires_at > now()` on every route. Every write is scoped by `board_id`. `votes` has a composite FK to `options(id, board_id)`. A storage guard refuses new boards above a threshold. A vote extends retention by 30 days, but never past 90 days after the owner's last edit.
