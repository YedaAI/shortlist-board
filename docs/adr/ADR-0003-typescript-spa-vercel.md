# ADR-0003: TypeScript SPA with Web-standard functions on Vercel

- **Status:** Accepted 2026-11-16
- **Date:** 2026-11-16
- **Deciders:** Yeda AI

## Context
- Filter changes must update in ≤ 200 ms, so filters run in the browser.
- The same filter schema is used by the model step, the evaluator, the BYOK path and the evals.
- Boards are private and need no server rendering.
- Yeda AI already has a Vercel account.
- Other Yeda AI tools are in Python.

## Decision
We will build in TypeScript, with a Vite + React static SPA and Web-standard `Request → Response` handlers deployed as Vercel functions. The reason is one shared core across browser, server and evals, with a strict CSP.

## Alternatives considered
| Option | Pros | Cons | Why not chosen |
|---|---|---|---|
| Next.js App Router | One package, Vercel-native | Server rendering unused. A strict CSP needs nonces. Large dependency tree | Its strengths are unused here |
| SvelteKit | Small bundles | Less known to the repo's audience `[inferred]` | Audience fit |
| Python API + TS UI | Matches the other Yeda AI tools | Two languages and a duplicated filter schema | Schema drift risk |

## Consequences
- **Positive:** one language, one schema. The handlers port to other hosts.
- **Negative / cost:** a second language next to the Python tools. 98% branch coverage on React needs component tests.
- **Reversal cost / exit path:** a rewrite of the UI if the framework changes. A host move is cheap.
- **Follow-ups:** confirm that the Vercel plan permits a company demo before the first deploy.

## Amendment — security review 2026-11-16

M2, M3 and M7 apply: name and fail closed on the client-IP header, one generic catch per handler, Production-only demo key, eval key behind a reviewed GitHub environment, actions pinned by SHA, and a lint against secrets in `VITE_*` variables.
