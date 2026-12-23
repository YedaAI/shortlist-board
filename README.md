# Shortlist Board

Paste a shortlist of your own options — listing text, notes, chat messages or a table. The AI extracts typed attributes for each option. You filter in plain words ("under $200 a night, 2 bedrooms") and get editable filter chips. You compare options side by side and on a map, and your group votes by share link.

Free, open-source demo. No accounts. Apache-2.0.

[Try the hosted demo](https://shortlist-board-delta.vercel.app) · [CI checks](https://github.com/YedaAI/shortlist-board/actions/workflows/verify.yml)

## How it works

```text
paste ──► table? ──yes──► parse in the browser (no model call)
            │no
            ▼
        catalog call (≤ 12 attributes + one verbatim anchor per option)
            │  split the paste at the anchors
            ▼
        one option call per segment (5 in parallel, rows stream in)
            │  zod re-parse + provenance check: every value needs a verbatim
            │  quote from the paste, or it becomes null with a "check it" flag
            ▼
        board ──► filters run in the browser (≤ 200 ms) ──► table · compare · map · votes
```

- **Model:** `claude-haiku-5-5`, effort `low` (ADR-0006). Measured on 30 labelled options and 50 filter requests: extraction 98.9%, filters 98.0%, 10 options in 9.2 s (p95), about $0.006 a board.
- **Two AI modes:** the free demo (server key, $20/month hard cap, per-IP and daily sub-caps), or your own key in the browser (sent only to `api.anthropic.com`, never to our server).
- **Privacy:** a board is private. The owner link and the group link are random 128-bit tokens in the URL fragment. The database keeps only their hashes. A board is deleted 30 days after the last edit (votes extend it, up to 90 days).

## Run it locally

Node 22 or later.

```sh
npm ci --ignore-scripts
npm run dev:api        # API on :3000, in-process Postgres (PGlite) in .local-db/
npm run dev            # the app on :5173 (proxies /api)
```

Set `ANTHROPIC_API_KEY` before `npm run dev:api` to turn on the demo AI. Without it, you can paste a table, enter options by hand, or use your own key in the browser.

## Test

```sh
npm test               # the gate: tsc, dependency rules, eslint, vitest with ≥ 98% coverage
npm run e2e            # Playwright at 360 px on the production build and CSP (no AI key, no paid call)
E2E_BASE_URL=https://<host> npm run e2e   # browser checks against a deployed site
npm run eval -- --suite all --model claude-haiku-5-5 --trials 3 --budget-usd 0.5   # paid, about $0.07
```

The gate runs the UI against the real server handler and a real (in-process) Postgres. It also checks the state models row by row, the security review items (IDOR, ticket limits, spend ledger, origin checks, XSS, log content), and that `evals/results/latest.json` matches the current prompts and model pin.

## Layout

```text
src/core     pure TypeScript: board model, filters, table parser, AI steps, state models
src/server   Node only: HTTP handlers, tokens, store (Postgres), guard (rate + spend), geocoder
src/web      React SPA: create, board, filters, compare, map (Leaflet), share, BYOK
api/         the Vercel entry (one router)
evals/       labelled sets, runner, freshness fingerprint
docs/        architecture, ADRs, state models, execution plan
```

Import rules are enforced by dependency-cruiser: `core` imports only `zod`; `web` and `server` never import each other; only `web/map` imports Leaflet; only `server/store` imports a database driver.

## Deploy

See `docs/architecture/EXECUTION_PLAN.md`, pre-launch tasks L1–L8. In short: a Postgres database (Neon), the variables in `.env.example`, a spend limit on the demo key's workspace, then `vercel --prod`. The build refuses to run while `public/privacy.html` or `public/terms.html` holds an `[OWNER: …]` placeholder: fill in your own operator details first.

The map uses the public OpenStreetMap tile server and Nominatim. Follow their usage policies: set `GEOCODER_USER_AGENT` to name your deployment, and keep the tile `Referer` and the attribution link. For more traffic, point `TILE_URL` and `GEOCODER_URL` at another provider.

## License

Apache-2.0. See `LICENSE`.
