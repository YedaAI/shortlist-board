# ADR-0002: License — Apache-2.0

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
The repo needs a license before it goes public. Apache-2.0 is the Yeda AI standard for open-source repos.

## Decision
We will license the code under Apache-2.0, because it matches the org standard and gives enterprise readers a patent grant.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| MIT | Shortest | No patent grant. Differs from the org | Breaks consistency |
| AGPL-3.0 | Stops closed hosted clones | Puts off enterprise readers | v1 earns no money, so a clone costs nothing |

## Consequences
- **Positive:** the same license as the other public Yeda AI repos.
- **Reversal cost / exit path:** hard after outside contributions, because each contributor must agree.
- **Follow-ups:** add `LICENSE` and `NOTICE`, and record the dependency license check in the supply-chain review.
