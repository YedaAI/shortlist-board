# Status

## Current focus

- v1 is live at [Shortlist Board](https://shortlist-board-delta.vercel.app). GitHub Actions runs the release checks for the [source repository](https://github.com/YedaAI/shortlist-board).
- Neon and the scoped Claude key are configured in Production. The Shortlist Board Claude workspace has a $20 monthly limit and a $16 email alert. The app has its own $20 monthly cap.
- Hosted verification exposed repeated client requests and a transient database disconnect during cold start. The default browser API client is now stable across renders, and database initialization retries once and can recover on later requests. The regressions failed before the fixes and passed afterward.
- `sh scripts/run-tests.sh` passed with 382 tests and 99.66% line coverage and 98.49% branch coverage. `npm run e2e` passed all three local Chromium tests. `E2E_BASE_URL=https://shortlist-board-delta.vercel.app npm run e2e` passed two tests and skipped the manual fallback because demo AI is enabled. Live Claude catalog and option extraction passed with synthetic input.
- The patched dependency tree passed `npm audit --audit-level=high` with zero vulnerabilities. `npm audit signatures` verified all 260 signatures and 100 provenance attestations.

## Research and decisions

- Released 2026-12-22.

## Previous checks

2026-11-21: v1 built. Gate green (tsc, depcruise, eslint, vitest 368 tests, coverage ≥ 98%, Node ESM check). Playwright 360 px e2e passes, now with the OSM tile Referer check. Supply-chain review, docs cleanup and secrets scan done. Not deployed.

2026-11-26: gate green again (coverage 99.44% statements), e2e 3/3. Gitleaks found no leaks in the source snapshot.

2026-12-04: gate green again (vitest coverage 99.44% statements, 98.56% branches), e2e 3/3. All build tasks were complete.

## Tasks

- B1–B18 done (B14–B18 on 2026-11-21).
- L1–L7 done.
- L8 uses a single root commit for the public source release.
