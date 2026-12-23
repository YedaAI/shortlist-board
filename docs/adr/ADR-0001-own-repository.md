# ADR-0001: Own git repository for Shortlist Board

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
The research and design work started in a shared private workspace. The quality gate reads `.product-dev/gate.json` at the git root, so a subfolder cannot have its own gate. Developers judge the product by its public repo. The shared workspace holds private research and other products.

## Decision
We will make `shortlist-board` its own git repository before the first code commit, because the product needs its own gate and must become public alone. The repo starts private. It becomes public at launch after a secrets and history scan. The market research and the business planning stay private. The public docs link to no private file.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Subfolder of the shared workspace | No setup | No own gate. Cannot be published without a history filter | Fails the gate and the publication need |
| Subfolder now, `git subtree split` at launch | One repo during the build | Ungated build. The split can leak history | The gate is needed from task 1 |

## Consequences
- **Positive:** an own gate, CI, issues and license. A clean public history.
- **Negative / cost:** two places to look. The market research stays private, so public readers see the design without the market sources.
- **Reversal cost / exit path:** low before the repo is public. After it is public, the published history cannot be taken back.
- **Follow-ups:** run a secrets scan before the visibility change.

The public repo holds the code, ARCHITECTURE.md, the ADRs, the state models and the execution plan.
