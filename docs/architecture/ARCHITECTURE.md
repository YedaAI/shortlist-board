# Shortlist Board — Architecture

How Shortlist Board fits together, as built (v1, 2026-11-21). Decisions and their reasons live in the ADRs (`docs/adr/`). Behaviour with three or more states lives in checked state models (`docs/state-models/`). Tasks live in `docs/architecture/EXECUTION_PLAN.md`. Where this text and the code differ, the code wins.

## Context

Shortlist Board is a free open-source web demo. A user pastes a shortlist of their own options. The AI extracts typed attributes. A plain-words request sets editable filter chips. The board shows a table, a side-by-side compare and a map, and a group votes by share link.

Constraints:
- No accounts.
- A hard demo model cap of $20/month. A user can lift it for themselves with their own key (BYOK).
- Free tools first.
- English only, usable at 360 px width.

## Quality attributes

| Attribute | Target | How the design meets it | Measured |
|---|---|---|---|
| Latency | Extract 10 options in ≤ 20 s. A filter change in ≤ 200 ms | Parallel option calls (concurrency 5), rows stream in. `evaluate()` runs in the browser | 10-option p95 9.2 s (eval runner). 1,000-option filter benchmark < 200 ms (unit test) |
| Scale | About 100 boards a month, ≤ 30 options a board | Postgres free tier. Per-board byte cap and a storage guard | — |
| Security | Private boards, secret demo key, untrusted paste | Capability tokens (ADR-0005), schema-only model output, strict CSP, rate limits | Security tests in the gate. Design security review (below) |
| Privacy | Possible personal data. Delete 30 days after the last edit | Expiry on read plus a daily purge. Allowlist logger | Retention and log-content tests |
| Cost | Demo spend ≤ $20/month | Reserve-then-settle ledger with month, day and IP-day caps, kill switch (ADR-0007) | Ledger tests. About $0.006 a board on the pinned model |
| Model accuracy | Extraction ≥ 90% on 30 options. Request-to-filter ≥ 90% on 50 requests | Structured outputs + zod + provenance check (ADR-0006) | Extraction 98.9%, filters 98.0% (`evals/results/latest.json`) |
| Accessibility | WCAG 2.2 AA, 360 px | Keyboard-reachable table, chips and pins. A list alternative to the map | axe in component tests. Playwright at 360 px |

## System shape

The demo path goes through our server, so the demo key stays there. The BYOK path goes from the browser straight to the provider, so the user's key never reaches our server.

```mermaid
flowchart LR
  subgraph Browser["Browser (React SPA)"]
    UI["web/* (table, chips, compare, map, votes)"]
    CORE["core: extractBoard(), evaluate()"]
    BYOK["web/byok: user key in memory"]
  end
  subgraph Fn["Vercel function (api/index.ts)"]
    HTTP["server/http (one router)"]
    GUARD["server/guard: rate limits + spend reserve/settle"]
    ANTA["server/anthropic: demo key"]
    STORE["server/store"]
    GEO["server/geocode: global 1 req/s gate"]
  end
  PG[("Postgres")]
  ANT["Anthropic API"]
  NOM["Nominatim (OSMF)"]
  OSM["OSM tile server"]
  UI --> CORE
  CORE -- "demo: task endpoints only" --> HTTP
  HTTP --> GUARD --> ANTA --> ANT
  CORE -- "BYOK: direct HTTPS" --> BYOK --> ANT
  UI -- "writes, votes; token in Authorization header" --> HTTP --> STORE --> PG
  GUARD --> PG
  HTTP --> GEO --> NOM
  UI -- "tiles, browser only" --> OSM
```

**Extraction flow.** `extractBoard()` in `core/ai` runs these steps:
1. **Table check.** `core/table` tests whether the paste is CSV or TSV. If it is, code parses it and no model call runs.
2. **Catalog step.** One call returns an attribute catalog (12 attributes or fewer) and one verbatim start anchor per option. Code finds each anchor in the text and splits the text there.
3. **Option step.** One call per segment, 5 in parallel. Each cell carries a verbatim `span`. The provenance check confirms that the span is a substring of the segment and that the value comes from the span. A failed check gives `value: null, check: true`.
4. **Events.** Rows stream to the table as they finish.

**Where the model call runs:**
- **Demo mode.** The browser calls three task endpoints: `POST /api/ai/catalog`, `/api/ai/option` and `/api/ai/filters`. The server builds every prompt and schema. The endpoints accept only text, catalog and request fields, so they are not a general model proxy. The catalog call issues a short-lived signed ticket that binds the paste and the catalog. An option call must carry the ticket and a segment of the ticketed paste. The zod parse and the provenance check run inside each endpoint. The demo key lives only in the `ANTHROPIC_API_KEY` server variable.
- **BYOK mode** (ADR-0007). `web/byok` holds the user's key in memory, with an opt-in to keep it in `sessionStorage` for the tab, never `localStorage`. The same `httpLlmClient()` (ADR-0008) calls the Anthropic API from the browser, and `extractBoard()` runs there with the same core code. The key never goes to our origin.

The save endpoint validates every write with `validateBoard()` in both modes. AI output is untrusted in both modes, just like a manual edit.

**Saving and access:**
- Edits go to the server as a list of `Edit` items with the board `version`. A stale version returns 409.
- **Owner access.** The owner holds an edit token. The browser keeps it in `localStorage`, and the UI shows it once as a private edit link.
- **Group access.** The group gets a share token for view and vote.
- Both tokens travel in the URL fragment (`/b#<token>`). The browser sends the token in an `Authorization` header, so tokens never appear in access logs or in `Referer` headers (ADR-0005).

**Map flow.** The owner's browser asks `POST /api/geocode` for each address without a point. The server paces every call through one global 1 req/s gate. The point is saved on the option, so a board never asks twice for the same address. The model never supplies coordinates. The owner can also place a pin by hand. Tiles load from the browser straight to the tile server. Each tile image sets `referrerPolicy="strict-origin"`, so the tile server gets the app origin as the `Referer` (OSM tile policy), while the page keeps `Referrer-Policy: no-referrer` for everything else.

**Spend flow** (ADR-0007). Every demo call runs inside `withDemoBudget()`:
1. It reserves the worst-case cost in the month, day and IP-day buckets, in one transaction, all or none.
2. It runs the call.
3. It settles to the actual cost from the response `usage`.
4. It releases the reservation only when the provider surely did not bill (no request sent, or a 400, 401 or 429). Every other failure, and every stale reservation in the daily cron, settles at the worst case.

A spend limit on the demo key's Anthropic workspace is the second line of defense.

## Module boundaries

| Module | Owns | Public interface (its `index.ts`) |
|---|---|---|
| `core/board` | Board types, edit rules, limits (≤ 30 options, string caps) | `applyEdit`, `validateBoard`, types, `LIMITS` |
| `core/filters` | Filter evaluation, "unknown" marking, best per row | `evaluate`, `compare` |
| `core/table` | RFC 4180 CSV/TSV parse, type inference | `parseTable`, `tableToOptions` |
| `core/ai` | Prompts, schemas, segmentation, provenance, price table, the model client | `extractBoard`, `httpLlmClient`, `MODEL_PIN`, `costUsd` |
| `core/state` | The state models as transition tables | `spendTransition` and the other tables |
| `server/http` | Routing, size caps, origin checks, status codes | `createHandler`, `vercelHandler` |
| `server/access` | Token mint and hash, signed extraction tickets, HMAC keys | `mintToken`, `hashToken`, `sign`, `verify`, `hmacHex` |
| `server/store` | SQL, migrations, token lookup, retention clock, purge | `BoardStore` (`authorize`, `create`, `load`, `rotate`, `purgeExpired`, …) |
| `server/guard` | Client identity, rate windows, spend ledger, kill switch | `rateLimit`, `withDemoBudget` |
| `server/anthropic` | The demo-key model client | an `LlmClient` |
| `server/geocode` | Nominatim adapter, global pacing | `geocode` |
| `server/log` | The field allowlist | `log` |
| `web/*` | UI, view state, the BYOK key, the remote AI steps | React components |
| `evals` | Labelled sets, runner, scorer, freshness fingerprint | CLI (`npm run eval`) |

**Seams.** `LlmClient` (server, browser, test fake), `AiSteps` (local and remote) and `SqlExecutor` (`pg` and PGlite). `extractBoard` is the deep module: one call hides the table check, segmentation, parallelism, provenance and merging.

**Why the top level splits by runtime.** The browser/server boundary is a secret boundary: server code holds the demo key and must never enter the browser bundle. Each runtime splits by feature inside.

**Dependency rules** (enforced by `.dependency-cruiser.cjs` in the gate):
1. `src/core` imports only `zod`, and no `node:*` builtin.
2. `src/web` never imports `src/server`, and `src/server` never imports `src/web`.
3. Only `src/server/store` imports a database driver (`pg`, PGlite).
4. Only `src/web/map` imports `leaflet`.
5. `api/` imports only `src/server/http/index.ts`.
6. No deep imports past a folder's `index.ts`.
7. Nothing in `src/` imports `evals/`. No circular imports anywhere.

## Data model

```sql
boards  (id uuid pk, owner_token_hash bytea unique, share_token_hash bytea unique,
         title text (≤ 120), catalog jsonb, filters jsonb, version int, bytes int,
         counted_ge3 bool, created_at, last_owner_edit_at, expires_at)
options (board_id → boards on delete cascade, id text, position, title, cells jsonb,
         pros jsonb, cons jsonb, source_text text (≤ 4000), updated_at,
         primary key (board_id, id))
votes   (board_id, option_id, voter_hash bytea, display_name text (1–40), value ±1, at,
         primary key (board_id, option_id, voter_hash),
         foreign key (board_id, option_id) → options on delete cascade)
spend_bucket (bucket text pk, cap_usd, reserved_usd, spent_usd)   -- m:YYYY-MM, d:YYYY-MM-DD, ip:<hmac>:YYYY-MM-DD
spend_call   (id, buckets text[], kind, model, reserved_usd, actual_usd,
              input_tokens, output_tokens, status, at)              -- no content
rate_window  (key, window_start, count)
geocode_gate (id = 1, next_slot)
board_stats  (day pk, boards_created, boards_ge3)                   -- daily counts only
settings     (key pk, value)                                        -- demo_ai kill switch
```

- The catalog and the saved filters are per-board dynamic shapes, and evaluation runs in the browser, so they are JSONB. The relational parts stay as columns.
- The board stores only SHA-256 hashes of the owner token and the share token. Rotation replaces a hash, so old links stop working.
- `voter_hash` is the SHA-256 of a 128-bit voter id that the voter's browser keeps. One vote per voter and option, written as an upsert.

**Retention** (`docs/state-models/board-lifecycle.md`):
- Each owner edit sets `expires_at = now + 30 days`.
- A vote extends expiry by 30 days, but never past 90 days after the owner's last edit.
- `authorize()` treats an expired board as gone on every route.
- A daily Vercel Cron call (`/api/cron/purge`, guarded by `CRON_SECRET`) deletes expired boards. Options and votes go with them by cascade.
- The same cron call deletes rate-limit windows after 2 days (`RATE_KEEP_DAYS`). It then runs `SpendLedger.purgeOld()`: day and IP-day buckets and the IP-day key in closed call rows go after 2 days (`LEDGER_KEY_DAYS`), and closed call rows go after 400 days (`LEDGER_KEEP_DAYS`). Monthly totals and `board_stats` hold no identifiers and stay.
- `tests/legal.test.ts` ties each retention time on the privacy page to these constants.

## Security surface

**Prompt injection from pasted text:**
- The model gets no tools and no links. It returns only schema JSON.
- Code re-parses the output with zod. Unknown attribute keys and ops are dropped. Filter values are type-checked against the attribute type.
- The provenance check nulls any value whose span is not a verbatim quote of the paste.
- The prompt wraps the paste in `<pasted_text>`, escapes a closing tag inside it, and treats it as data. This is a quality layer only. The code layers are the guarantee.
- Impact if an injection succeeds: wrong cells on the attacker's own board. Cost is bounded by `max_tokens` and the caps.

**Tokens:**
- 128 bits from `crypto.getRandomValues`, written as 22 base64url characters. Owner and share tokens are separate.
- In the URL fragment and the `Authorization` header, never in the path or the query.
- Failed lookups: 30 per client per 10 minutes.
- The owner can rotate the share link and the owner link.
- Accepted risk: anyone who has the share link can view and vote.

**Client identity and rate limits** (`RULES` in `server/guard`). Keys are HMAC(`RATE_SECRET`, IP), so no raw IP is stored. The client IP comes from one named header (`CLIENT_IP_HEADER`, default `x-real-ip`), and a request without it fails closed. IPv6 is keyed on its /64.
- Demo extraction: 5 per client per hour, 20 per day.
- Board creation: 10 per client per hour.
- Filter calls: 30 per board per hour.
- Votes: 120 per client per hour.
- Geocoding: 60 per client per hour, on top of the global 1 req/s gate.
- A global cap of 600 requests per hour.
- Writes need `Content-Type: application/json` and a same-origin `Origin` or `Sec-Fetch-Site`.
- A request body is ≤ 512 KB. A paste holds ≤ 30 options.

**Cost cap** (ADR-0007): month, day ($1.50) and IP-day ($0.50) caps; the kill switch is `DEMO_AI=off`, the `demo_ai` settings row, or a cap of 0. The price table in `core/ai` carries its source date, and a test fails when `MODEL_PIN` has no price row.

**XSS from model output and pastes:**
- React escapes all text. ESLint `react/no-danger` is an error. The app has no markdown renderer.
- URLs in cells render as text, not links.
- Leaflet popups get DOM nodes built with `textContent`. The attribution is built as DOM and serialized, so its text is escaped and only an https URL becomes a link. Tests plant `<img onerror>` in option titles, cell quotes, map popups and the attribution.
- CSP: `default-src 'self'; script-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self' https://api.anthropic.com; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`. Zod runs `jitless` in the browser, so no `unsafe-eval` is needed. A Playwright test on the production build asserts no CSP violation.

**CSV parsing:** an in-house RFC 4180 parser. Limits: ≤ 31 rows, ≤ 40 columns, ≤ 2,000 characters per cell, ≤ 200 KB per file. A NUL byte is rejected. No formula is evaluated. fast-check runs a property test. v1 has no CSV export.

**BYOK key:** in memory, with a `sessionStorage` opt-in. Sent only to `api.anthropic.com`. CSP `connect-src` does not stop an XSS from sending the key elsewhere through our own origin, so the XSS controls and the dependency review are its real protection. The UI says so at the key field.

**Logs:** `server/log` writes only allowlisted fields (event, hashed board id, counts, latency, model, tokens, cost). It never writes the paste, a cell, a token, a key or a raw IP. One catch per handler logs only the error class and code and returns a generic 500. There is no third-party error tracker.

**Legal pages:** `public/privacy.html` and `public/terms.html` are static pages under the same CSP (no script, no inline style, `public/legal.css`). The app footer links them. The Vercel build runs `scripts/check-legal.sh` first and fails while an `[OWNER: …]` placeholder remains, so a draft cannot go live.

**Secrets in CI:** no secrets in the gate workflow. Actions are pinned by SHA. A gate test forbids a `VITE_` secret and any env read in browser code. The paid eval runs only by hand.

**Supply chain:** exact versions and a lockfile with integrity hashes. `npm ci --ignore-scripts` in CI and on Vercel. `npm audit` and `npm audit signatures` run in CI. The production tree is 19 packages.

## Design security review (2026-11-16)

A design-time review returned 2 High, 8 Medium and 7 Low findings. The design changes below are built, and each has tests in the gate.

| ID | Severity | Finding | Design change |
|---|---|---|---|
| H1 | High | The demo AI endpoints could work as a free-text model proxy, and the provenance check ran only in the browser | Parse and provenance check inside each endpoint. Caps on free-text fields. Signed extraction tickets bind the paste and the catalog, ≤ 30 option calls each. Option calls accept only segments of the ticketed paste. Filter calls need a board token |
| H2 | High | Releasing a reservation on failure undercounts billed calls | Release only when the provider surely did not bill. Otherwise settle at the worst case, also for stale rows in cron |
| M1 | Medium | Edits and votes not bound to the token's board (IDOR) | `Access.boardId` from `authorize()` only. Every write scoped by board. Composite FK from votes to options. Geocode needs the owner token |
| M2 | Medium | Weak rate-limit identity | Named client-IP header, fail closed. IPv6 /64. JSON content type and same-origin checks on writes. A global hourly cap |
| M3 | Medium | Personal data in platform logs through error paths | One generic catch per handler. `validateBoard` rejects input before database constraints fire |
| M4 | Medium | BYOK key protection partly advisory | State the real protection (XSS controls, dependency review). Warning at the key field |
| M5 | Medium | No limit on board creation and storage | Per-client create limit, per-board byte cap, global storage guard |
| M6 | Medium | Sub-cap atomicity not enforced | Three conditional updates in one transaction. Input tokens bounded by the server-capped length |
| M7 | Medium | CI and deploy secrets in a public repo | No secrets in the gate. Demo key in Production only. Actions pinned by SHA. No secret with a `VITE_` prefix |
| M8 | Medium | Retention clock could be bypassed | Expiry checked in `authorize()` on every route. Votes extend expiry up to the 90-day ceiling |
| L1 | Low | Leaflet has HTML sinks besides popups | DOM nodes only. XSS test on every string field |
| L2 | Low | Attribute keys that clash with Object properties | `Object.hasOwn` for cells |
| L3 | Low | The client sets the provenance label on save | The server checks the span against the stored source text |
| L4 | Low | A paste can close the `<pasted_text>` delimiter | Escape the closing tag. Strip bidi and control characters from voter names |
| L5 | Low | No owner-token rotation | Owner-token rotation |
| L6 | Low | The kill switch needs a redeploy | Settings row, or a cap of 0 |
| L7 | Low | CSV and JSON edge cases | Size check before the read. Reject NUL in every string and non-finite numbers |

## Model accuracy evaluation

- **Extraction set:** 30 pasted options in `evals/extraction/cases/` (homes, stays, caterers, job offers, SaaS; listing copy, notes, chat messages and CSV). Hand labels per field, including expected nulls, so an invented value counts as wrong. Score: correct fields ÷ labelled fields. Money matches within 0.5%.
- **Filter set:** 50 requests in `evals/filters/cases.jsonl` against 5 board fixtures, including should-not-map and injection-style requests. An equivalence table settles ambiguous wording ("under 200" accepts `lt` or `lte`). Score: exact set match per request, in any order.
- **Pass rule:** 3 trials per suite, ≥ 90% mean, no trial under 85%.
- **Command:** `npm run eval -- --suite extraction|filters|all --model <id> --trials 3 --budget-usd <n>`. The runner preflights every fixture, aborts before a call that could pass the budget, and writes `evals/results/<date>-<model>.json`.
- **In the gate (free):** the scorer and plumbing give 100% on the gold answers, and an **eval-freshness test** fails when the prompts, schemas or `MODEL_PIN` differ from `evals/results/latest.json`. So any prompt or model change forces a new paid run.
- **Latest result (2026-11-20, `claude-haiku-5-5`, effort low):** extraction 98.9% (min 98.7%), filters 98.0% (min 98.0%), 10-option p95 9.2 s, $0.068 for 3 trials of both suites.

## State models

Checked transition tables, each with a one-test-per-transition checklist that `tests/core/state.test.ts` covers row by row:
- `docs/state-models/board-lifecycle.md`
- `docs/state-models/demo-spend-reservation.md`
- `docs/state-models/option-location.md`

## Outside services

| Service | Purpose | Terms we follow | Exit path |
|---|---|---|---|
| Anthropic API | Extraction and filter steps | Demo key in a workspace with a spend limit. Data terms check before launch (EXECUTION_PLAN L5) | One `LlmClient` |
| Vercel | Static SPA, one function, daily cron | Plan terms check before the first deploy (L1) | Web-standard handlers port to other hosts |
| Postgres (Neon) | Boards, votes, ledger, limits | Free tier | Plain SQL, dump and restore |
| Nominatim (OSMF) | Geocoding | ≤ 1 request per second (global gate), an identifying `User-Agent` (`GEOCODER_USER_AGENT`, with the repo URL), results kept on the option, no autocomplete, no bulk or periodic queries | `GEOCODER_URL` + one adapter. Manual pin |
| OSM tile server | Map tiles | A `Referer` with the app origin on every tile, attribution "© OpenStreetMap contributors" linked to the copyright page, no prefetch, no offline use | `TILE_URL`, `TILE_ATTRIBUTION`, `TILE_ATTRIBUTION_URL`. The list view always works |

## Test command

`npm test` runs `scripts/run-tests.sh`: `tsc`, dependency-cruiser, ESLint, Vitest with ≥ 98% coverage on lines, branches, functions and statements, and a Node ESM import check of the API entry (as Vercel runs it). The UI tests run against the real server handler and a real in-process Postgres (PGlite).

`npm run e2e` runs Playwright at 360 px on the production build with the production headers: no CSP violation, no console error, no horizontal page scroll, the core journeys, and the tile `Referer`.

## ADR index

| ADR | Decision | Status |
|---|---|---|
| ADR-0001 | Own git repository; private until launch | Accepted 2026-11-16 |
| ADR-0002 | License Apache-2.0 | Accepted 2026-11-16 |
| ADR-0003 | TypeScript, Vite + React SPA, Web-standard functions on Vercel | Accepted 2026-11-16 |
| ADR-0004 | Postgres store, PGlite in tests, 30-day retention clock | Accepted 2026-11-16 |
| ADR-0005 | Capability tokens in the URL fragment, no accounts | Accepted 2026-11-16 |
| ADR-0006 | Structured outputs + provenance check; model pin `claude-haiku-5-5`, effort `low` | Accepted 2026-11-16; pin set 2026-11-20 |
| ADR-0007 | Demo cost cap ledger + bring-your-own-key in the browser | Accepted 2026-11-16 |
| ADR-0008 | One fetch-based model client for server and browser, no SDK | Accepted 2026-11-20 |
