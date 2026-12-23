# Execution plan — Shortlist Board v1

Status 2026-12-22. Shortlist Board is live and passed its production checks. This plan records the build and launch work for v1.

## Build tasks (done)

| ID | Task | Acceptance | State |
|---|---|---|---|
| B1 | Core board model: types, limits, `validateBoard`, `applyEdit` | L2, L7; tests/core/board.test.ts | done |
| B2 | Filters: `evaluate` (unknown kept and marked), `compare` (best per row) | 1,000 options < 200 ms; tests/core/filters.test.ts | done |
| B3 | Table paste: RFC 4180 parser, limits, type inference, prose guard | L7, fuzz; tests/core/table.test.ts | done |
| B4 | AI steps: prompts, union-free schemas, provenance, `extractBoard` | H1 caps; tests/core/ai.test.ts | done |
| B5 | State models as tables | every checklist row; tests/core/state.test.ts | done |
| B6 | Store + access: tokens, retention clock, votes, rotation, purge | M1, M8, T1–T20; tests/server/store.test.ts | done |
| B7 | Guard: client identity, rate windows, spend ledger | M2, M6, H2, T1–T13; tests/server/guard.test.ts | done |
| B8 | HTTP handlers + ticketed AI endpoints | H1, M2, M3; tests/server/http.test.ts | done |
| B9 | Web SPA: create, table, filters, compare, map, share, votes, BYOK | WCAG (axe), XSS, flows; tests/web/* | done |
| B10 | Evals: labelled sets, runner, freshness test | tests/evals/evals.test.ts; latest.json | done |
| B11 | Deploy config: vercel.json (CSP, headers, cron), CI gate | .github/workflows/verify.yml | done (not deployed) |
| B12 | Node ESM check of the API entry (as Vercel runs it) | scripts/check-node-esm.sh in the gate | done 2026-11-20 |
| B13 | Playwright at 360 px on the production build with the production CSP | e2e/board.spec.ts: no CSP violation, no console error, no page scroll | done 2026-11-20 |
| B14 | OSM tile policy: tile `Referer` with the app origin, attribution linked to the copyright page | e2e: every tile request has `Referer: <origin>/` under the production `Referrer-Policy: no-referrer`; component tests: link, escaping, https only | done 2026-11-21 |
| B15 | Supply-chain hardening: `npm ci --ignore-scripts` on Vercel, `npm audit signatures` in CI | vercel.json, verify.yml | done 2026-11-21 |
| B16 | `E2E_BASE_URL` runs the e2e suite against a deployed site | Checked against a separately started build: the table journey passes, the no-AI journey is skipped | done 2026-11-21 |
| B17 | Ledger retention: the daily cron deletes day and IP-day buckets and strips the IP-day key from closed call rows after 2 days, and deletes closed call rows after 400 days | tests/server/guard.test.ts `purgeOld`; tests/server/http.test.ts cron | done 2026-11-21 |
| B18 | Privacy note and demo terms as static pages, footer links, deploy check for owner placeholders | tests/legal.test.ts (retention times match the code, CSP-safe pages, check script, build command); footer test; e2e opens both pages under the production CSP | done 2026-11-21 (text is a draft for L5) |

## Pre-launch tasks

| ID | Task | State |
|---|---|---|
| L1 | Vercel plan terms | **Done 2026-12-22.** Created `shortlist-board` on the existing Vercel Pro team with Node 22 and functions in Washington, D.C. |
| L2 | Create the Neon database; set `DATABASE_URL`, `RATE_SECRET`, `CRON_SECRET`, `ANTHROPIC_API_KEY` (Production only) | **Done 2026-12-22.** Neon Postgres is connected in Washington, D.C. All four variables are configured in Production, and live Claude extraction passed. |
| L3 | Set a $20/month spend limit and a billing alert on the demo key's Anthropic workspace | **Done 2026-12-22.** The dedicated Shortlist Board workspace has a $20 monthly cap and emails its admins at $16. The app also enforces a $20 monthly cap. |
| L4 | Nominatim and OSM tile policies | **Done 2026-12-22.** The map uses the rate limit, cache and attribution documented in B14. The Production `GEOCODER_USER_AGENT` identifies the app by its public site URL. |
| L5 | Read the Anthropic data terms; sign off the lawful basis for personal data; approve the demo terms and privacy note | **Done 2026-12-22.** Updated `public/privacy.html` and `public/terms.html` with Yeda AI LLC as the operator, Vercel's settings, Anthropic's standard API terms, the actual database region, and the rights and liability language. The legal build check passed locally and on Vercel. |
| L6 | First deploy; then run `E2E_BASE_URL=https://<deployed host> npm run e2e` once | **Done 2026-12-22.** The [public Vercel deployment](https://shortlist-board-delta.vercel.app) passed both applicable Playwright tests. The manual fallback test passed locally and was skipped live because the demo AI was on. Live Claude catalog and option extraction passed. |
| L7 | Supply-chain review of the lockfile | **Done 2026-11-21.** `npm audit`: 0 vulnerabilities. `npm audit signatures`: 260 of 260 installed packages have verified registry signatures, 99 have provenance attestations. Every lockfile entry comes from registry.npmjs.org with an integrity hash. Install scripts: only `esbuild` and `fsevents` (dev only, not run: `--ignore-scripts`). Production tree: 19 packages (`leaflet`, `pg` and its 12 helpers, `react`, `react-dom`, `scheduler`, `zod`) |
| L8 | Clean the docs for the public repo; secrets scan | The source release contains one root commit. The release tree and its commit are scanned before publication. |
