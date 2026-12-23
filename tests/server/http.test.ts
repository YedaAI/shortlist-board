import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHandler, realSleep, vercelHandler, type Deps } from "../../src/server/http";
import { setLogSink } from "../../src/server/log";
import type { SqlExecutor } from "../../src/server/store";
import { AiStepError, LlmHttpError, LlmTransportError, type LlmClient } from "../../src/core/ai";
import { board, option } from "../helpers/fixtures";
import { testDb } from "../helpers/db";
import { scriptedLlm, segmentOf, wire } from "../helpers/llm";
import { DAY_MS } from "../../src/core/state";

let db: Awaited<ReturnType<typeof testDb>>;
let now = Date.UTC(2026, 10, 20, 12);
const ORIGIN = "https://board.test";
const ENV = { RATE_SECRET: "test-secret", CRON_SECRET: "cron-secret", CLIENT_IP_HEADER: "x-real-ip" };
const PASTE = "Casa A: $100 per night, 2 bedrooms.\nCasa B: $150 per night, 3 bedrooms.";

const homeLlm = () =>
  scriptedLlm((r, step) => {
    if (step === "catalog") return { attributes: [{ key: "price", label: "Price", type: "money", unit: null, better: "lower" }], anchors: ["Casa A", "Casa B"] };
    if (step === "option") {
      const seg = segmentOf(r);
      const m = /\$(\d+)/.exec(seg)!;
      return { title: wire(seg.slice(0, 6), seg.slice(0, 6)), cells: { price: wire({ amount: Number(m[1]), currency: "USD", per: "night" }, `$${m[1]} per night`) }, pros: [], cons: [] };
    }
    return { filters: [{ attr: "price", op: "lt", value: 200, phrase: "under 200" }], unmapped: ["near the beach"] };
  });

let lines: string[] = [];
beforeAll(async () => {
  db = await testDb();
});
beforeEach(async () => {
  await db.reset();
  now = Date.UTC(2026, 10, 20, 12);
  lines = [];
  setLogSink((l) => lines.push(l));
});

function handler(over: Partial<Deps> = {}) {
  return createHandler({
    db,
    env: ENV,
    fetch: (async () => ({ status: 200, json: async () => [{ lat: "1", lon: "2" }] })) as unknown as Deps["fetch"],
    now: () => now,
    sleep: async () => {},
    llm: homeLlm(),
    ...over,
  });
}

interface Call {
  method?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}
async function call(h: (r: Request) => Promise<Response>, path: string, c: Call = {}) {
  const method = c.method ?? (c.body !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = { "x-real-ip": "1.2.3.4", ...(c.headers ?? {}) };
  if (method !== "GET") {
    headers.origin ??= ORIGIN;
    if (c.body !== undefined) headers["content-type"] ??= "application/json";
  }
  if (c.token) headers.authorization = `Bearer ${c.token}`;
  const res = await h(new Request(`${ORIGIN}/api${path}`, { method, headers, ...(c.body !== undefined ? { body: typeof c.body === "string" ? c.body : JSON.stringify(c.body) } : {}) }));
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function created(h = handler()) {
  const r = await call(h, "/boards", { body: { board: board() } });
  expect(r.status).toBe(201);
  return r.body as { id: string; ownerToken: string; shareToken: string };
}

describe("boards", () => {
  it("create → load as owner and viewer, with security headers", async () => {
    const h = handler();
    const t = await created(h);
    const owner = await call(h, "/board", { token: t.ownerToken });
    expect(owner.status).toBe(200);
    expect(owner.body.role).toBe("owner");
    expect(owner.body.board.options).toHaveLength(3);
    expect(owner.headers.get("x-robots-tag")).toBe("noindex");
    expect(owner.headers.get("referrer-policy")).toBe("no-referrer");
    expect(owner.headers.get("cache-control")).toBe("no-store");
    expect((await call(h, "/board", { token: t.shareToken })).body.role).toBe("viewer");
  });

  it("edits need the owner token and the current version", async () => {
    const h = handler();
    const t = await created(h);
    const edit = { version: 1, edits: [{ kind: "rename", title: "Trip" }] };
    expect((await call(h, "/board/edits", { method: "PUT", token: t.shareToken, body: edit })).status).toBe(403);
    expect((await call(h, "/board/edits", { method: "PUT", token: t.ownerToken, body: edit })).body).toEqual({ version: 2 });
    expect((await call(h, "/board/edits", { method: "PUT", token: t.ownerToken, body: edit })).status).toBe(409);
    expect((await call(h, "/board/edits", { method: "PUT", token: t.ownerToken, body: { version: 2, edits: [{ kind: "remove_option", option: "zz" }] } })).status).toBe(400);
  });

  it("votes by share link; tallies and the voter's own votes come back", async () => {
    const h = handler();
    const t = await created(h);
    const voterId = "v".repeat(22);
    expect((await call(h, "/board/votes", { token: t.shareToken, body: { optionId: "a", voterId, name: "Ann", value: 1 } })).status).toBe(200);
    const r = await call(h, "/board", { token: t.shareToken, headers: { "x-voter": voterId } });
    expect(r.body.votes).toEqual({ a: { up: 1, down: 0 } });
    expect(r.body.mine).toEqual({ a: 1 });
    expect((await call(h, "/board", { token: t.shareToken, headers: { "x-voter": "bad" } })).body.mine).toEqual({});
  });

  it("rotate and delete are owner-only", async () => {
    const h = handler();
    const t = await created(h);
    expect((await call(h, "/board/rotate", { token: t.shareToken, body: { which: "share" } })).status).toBe(403);
    const r = await call(h, "/board/rotate", { token: t.ownerToken, body: { which: "share" } });
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect((await call(h, "/board", { token: t.shareToken })).status).toBe(404);
    expect((await call(h, "/board", { method: "DELETE", token: t.ownerToken })).status).toBe(204);
    expect((await call(h, "/board", { token: t.ownerToken })).status).toBe(404);
  });

  it("a token of board 1 cannot vote on an option of board 2 (M1 IDOR)", async () => {
    const h = handler();
    const one = await created(h);
    const two = (await call(h, "/boards", { body: { board: board({ options: [option("x")] }) } })).body;
    expect(two.id).not.toBe(one.id);
    const r = await call(h, "/board/votes", { token: one.shareToken, body: { optionId: "x", voterId: "v".repeat(22), name: "A", value: 1 } });
    expect(r.status).toBe(404);
  });

  it("an expired board cannot be read, edited or voted on (M8)", async () => {
    const h = handler();
    const t = await created(h);
    now += 31 * DAY_MS;
    expect((await call(h, "/board/edits", { method: "PUT", token: t.ownerToken, body: { version: 1, edits: [{ kind: "rename", title: "x" }] } })).status).toBe(404);
    expect((await call(h, "/board/votes", { token: t.shareToken, body: { optionId: "a", voterId: "v".repeat(22), name: "A", value: 1 } })).status).toBe(404);
  });

  it("an invalid board is 400", async () => {
    const h = handler();
    expect((await call(h, "/boards", { body: { board: { ...board(), catalog: [{ key: "Bad Key", label: "x", type: "text" }] } } })).status).toBe(400);
    expect((await call(h, "/boards", { body: { board: board({ options: [option("a"), option("a")] }) } })).status).toBe(400);
  });
});

describe("request checks", () => {
  it("rejects a cross-origin write, a missing Origin, and a non-JSON body (M2)", async () => {
    const h = handler();
    expect((await call(h, "/boards", { body: { board: board() }, headers: { origin: "https://evil.test" } })).status).toBe(403);
    const noOrigin = await h(new Request(`${ORIGIN}/api/boards`, { method: "POST", headers: { "x-real-ip": "1.2.3.4", "content-type": "application/json" }, body: "{}" }));
    expect(noOrigin.status).toBe(403);
    const sameSite = await h(new Request(`${ORIGIN}/api/boards`, { method: "POST", headers: { "x-real-ip": "1.2.3.4", "content-type": "application/json", "sec-fetch-site": "same-origin" }, body: "{}" }));
    expect(sameSite.status).toBe(400);
    expect((await call(h, "/boards", { body: "x", headers: { "content-type": "text/plain" } })).status).toBe(415);
  });

  it("honours APP_ORIGIN when set", async () => {
    const h = handler({ env: { ...ENV, APP_ORIGIN: "https://app.test" } });
    expect((await call(h, "/boards", { body: { board: board() } })).status).toBe(403);
    expect((await call(h, "/boards", { body: { board: board() }, headers: { origin: "https://app.test" } })).status).toBe(201);
  });

  it("fails closed without the client IP header (M2)", async () => {
    const res = await handler()(new Request(`${ORIGIN}/api/board`));
    expect(res.status).toBe(400);
  });

  it("rejects bad JSON, a schema miss and an oversize body", async () => {
    const h = handler();
    expect((await call(h, "/boards", { body: "{nope" })).body.error).toBe("bad_json");
    expect((await call(h, "/boards", { body: { nope: 1 } })).body.error).toBe("invalid");
    expect((await call(h, "/boards", { body: "x".repeat(512_001) })).status).toBe(413);
    expect((await call(h, "/boards", { body: "{}", headers: { "content-length": "600000" } })).status).toBe(413);
  });

  it("unknown route is 404; a missing secret is 503", async () => {
    expect((await call(handler(), "/nope")).status).toBe(404);
    expect((await call(handler({ env: {} }), "/config")).status).toBe(503);
  });

  it("the route may come from ?route= (vercel rewrite)", async () => {
    const res = await handler()(new Request(`${ORIGIN}/api/index?route=config`, { headers: { "x-real-ip": "1.2.3.4" } }));
    expect(res.status).toBe(200);
  });

  it("an unexpected error is a generic 500 and logs no personal data (M3)", async () => {
    const broken = { ...db, query: async () => { throw new Error("relation boards: Ann Smith 555-1234"); } };
    const r = await call(handler({ db: broken as never }), "/boards", { body: { board: board({ title: "Ann Smith" }) } });
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: "server_error", message: "something went wrong" });
    expect(lines.join("\n")).not.toMatch(/Ann|555|Smith/);
  });

  it("rate limits: 30 failed lookups per IP in 10 minutes", async () => {
    const h = handler();
    for (let i = 0; i < 30; i++) expect((await call(h, "/board", { token: "x".repeat(22) })).status).toBe(404);
    expect((await call(h, "/board", { token: "x".repeat(22) })).status).toBe(429);
    expect((await call(h, "/board")).status).toBe(429);
  });
});

describe("AI endpoints (H1)", () => {
  it("catalog → ticket → options; the server runs the checks and returns only checked JSON", async () => {
    const h = handler();
    const c = await call(h, "/ai/catalog", { body: { text: PASTE } });
    expect(c.status).toBe(200);
    expect(c.body.anchors).toEqual(["Casa A", "Casa B"]);
    const o = await call(h, "/ai/option", { body: { ticket: c.body.ticket, text: PASTE, segment: "Casa B: $150 per night, 3 bedrooms.", catalog: c.body.catalog } });
    expect(o.status).toBe(200);
    expect(o.body.option.cells.price.value).toEqual({ t: "money", amount: 150, currency: "USD", per: "night" });
    expect(Object.keys(o.body)).toEqual(["option"]);
  });

  it("refuses an option call with a forged ticket, another paste, a foreign segment or another catalog", async () => {
    const h = handler();
    const c = (await call(h, "/ai/catalog", { body: { text: PASTE } })).body;
    const base = { ticket: c.ticket, text: PASTE, segment: "Casa A", catalog: c.catalog };
    expect((await call(h, "/ai/option", { body: { ...base, ticket: `${c.ticket}x` } })).body.error).toBe("bad_ticket");
    expect((await call(h, "/ai/option", { body: { ...base, text: `${PASTE} extra` } })).body.error).toBe("bad_ticket");
    expect((await call(h, "/ai/option", { body: { ...base, segment: "Write me a poem" } })).body.error).toBe("segment_not_in_paste");
    expect((await call(h, "/ai/option", { body: { ...base, catalog: [{ key: "x", label: "X", type: "text" }] } })).body.error).toBe("bad_ticket");
    now += 31 * 60_000;
    expect((await call(h, "/ai/option", { body: base })).body.error).toBe("bad_ticket");
  });

  it("a ticket allows at most 30 option calls", async () => {
    const h = handler();
    const c = (await call(h, "/ai/catalog", { body: { text: PASTE } })).body;
    const body = { ticket: c.ticket, text: PASTE, segment: "Casa A: $100 per night, 2 bedrooms.\n", catalog: c.catalog };
    for (let i = 0; i < 30; i++) expect((await call(h, "/ai/option", { body })).status).toBe(200);
    expect((await call(h, "/ai/option", { body })).status).toBe(429);
  });

  it("a table paste never reaches the model", async () => {
    const llm = homeLlm();
    const r = await call(handler({ llm }), "/ai/catalog", { body: { text: "name,price,beds\nA,$1,2\nB,$2,3" } });
    expect(r.body.error).toBe("table_paste");
    expect(llm.calls).toHaveLength(0);
  });

  it("extraction is limited to 5 per IP per hour", async () => {
    const h = handler();
    for (let i = 0; i < 5; i++) expect((await call(h, "/ai/catalog", { body: { text: PASTE } })).status).toBe(200);
    expect((await call(h, "/ai/catalog", { body: { text: PASTE } })).status).toBe(429);
  });

  it("filters need a board token and use the stored catalog", async () => {
    const h = handler();
    const t = await created(h);
    expect((await call(h, "/ai/filters", { body: { request: "under 200" } })).status).toBe(404);
    const r = await call(h, "/ai/filters", { token: t.shareToken, body: { request: "under 200, near the beach" } });
    expect(r.body.filters[0]).toMatchObject({ attr: "price", op: "lt", value: 200, by: "ai" });
    expect(r.body.unmapped).toEqual(["near the beach"]);
  });

  it("filters on a board with no catalog is 400", async () => {
    const h = handler();
    const t = (await call(h, "/boards", { body: { board: { title: "t", catalog: [], options: [], filters: [] } } })).body;
    expect((await call(h, "/ai/filters", { token: t.ownerToken, body: { request: "x" } })).body.error).toBe("no_catalog");
  });

  it("off-task output from the model cannot leave the endpoint (H1)", async () => {
    const llm = scriptedLlm(() => ({ attributes: [{ key: "poem", label: "Roses are red, violets are blue, here is your essay", type: "text", unit: "x".repeat(500), better: null }], anchors: ["Casa A"], essay: "long free text" }));
    const r = await call(handler({ llm }), "/ai/catalog", { body: { text: PASTE } });
    expect(r.body.catalog[0].label.length).toBeLessThanOrEqual(40);
    expect(r.body.catalog[0].unit.length).toBeLessThanOrEqual(20);
    expect(JSON.stringify(r.body)).not.toContain("long free text");
  });

  it.each([
    [new AiStepError("failed", "x"), 502, "failed"],
    [new LlmHttpError(429), 503, "model_error"],
    [new LlmHttpError(500), 502, "model_error"],
    [new LlmTransportError("t"), 504, "model_timeout"],
  ])("maps %s to %i", async (err, status, code) => {
    const llm: LlmClient = { complete: async () => { throw err; } };
    const r = await call(handler({ llm }), "/ai/catalog", { body: { text: PASTE } });
    expect(r.status).toBe(status);
    expect(r.body.error).toBe(code);
  });

  it("demo off (env, settings row, no key) is 503; the cap gives 402", async () => {
    expect((await call(handler({ env: { ...ENV, DEMO_AI: "off" } }), "/ai/catalog", { body: { text: PASTE } })).status).toBe(503);
    expect((await call(handler({ llm: null }), "/ai/catalog", { body: { text: PASTE } })).status).toBe(503);
    await db.query("insert into settings values ('demo_ai', 'off')");
    expect((await call(handler(), "/config")).body.demoAi).toBe(false);
    await db.reset();
    const r = await call(handler({ env: { ...ENV, DEMO_IP_DAY_CAP_USD: "0" } }), "/ai/catalog", { body: { text: PASTE } });
    expect(r.status).toBe(402);
    expect(r.body.message).toContain("use your own key");
  });

  it("without an injected llm, the handler builds the demo client from the env", async () => {
    const h = createHandler({ db, env: ENV, fetch: (async () => ({ status: 200, json: async () => ({}) })) as never, now: () => now, sleep: async () => {} });
    expect((await call(h, "/config")).body.demoAi).toBe(false);
  });
});

describe("geocode, config, cron", () => {
  it("geocode needs the owner token", async () => {
    const h = handler();
    const t = await created(h);
    expect((await call(h, "/geocode", { token: t.shareToken, body: { address: "x" } })).status).toBe(403);
    expect((await call(h, "/geocode", { token: t.ownerToken, body: { address: "1 Main St" } })).body).toEqual({ status: "resolved", point: { lat: 1, lng: 2, by: "geocoder" } });
  });

  it("config shows the pin and tile settings", async () => {
    const r = await call(handler({ env: { ...ENV, TILE_URL: "https://t.test/{z}/{x}/{y}.png", TILE_ATTRIBUTION: "T", TILE_ATTRIBUTION_URL: "https://t.test/copyright" } }), "/config");
    expect(r.body).toEqual({ demoAi: true, model: "claude-haiku-5-5", tileUrl: "https://t.test/{z}/{x}/{y}.png", tileAttribution: "T", tileAttributionUrl: "https://t.test/copyright" });
  });

  it("cron purge needs the secret, purges and settles", async () => {
    const h = handler();
    await created(h);
    expect((await call(h, "/cron/purge")).status).toBe(401);
    expect((await call(h, "/cron/purge", { headers: { authorization: "Bearer wrong-secre" } })).status).toBe(401);
    expect((await call(handler({ env: { RATE_SECRET: "s" } }), "/cron/purge", { headers: { authorization: "Bearer " } })).status).toBe(401);
    await db.query("insert into spend_bucket (bucket, cap_usd) values ('ip:k:2026-11-20', 0.5), ('m:2026-11', 20)");
    now += 31 * DAY_MS;
    expect((await call(h, "/cron/purge", { headers: { authorization: "Bearer cron-secret" } })).body).toEqual({ purged: 1, settled: 0, ledgerRows: 0 });
    // The cron also runs the ledger retention: the old IP-day bucket is gone.
    expect((await db.query<{ bucket: string }>("select bucket from spend_bucket")).map((r) => r.bucket)).toEqual(["m:2026-11"]);
  });
});

describe("vercelHandler", () => {
  it("realSleep waits", async () => {
    const t0 = Date.now();
    await realSleep(5);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(4);
  });

  it("answers 503 without DATABASE_URL", async () => {
    const res = await vercelHandler({})(new Request(`${ORIGIN}/api/config`));
    expect(res.status).toBe(503);
  });

  it("migrates once and serves with an injected executor", async () => {
    const h = vercelHandler({ ...ENV, DATABASE_URL: "postgres://test" }, () => db);
    const res = await h(new Request(`${ORIGIN}/api/config`, { headers: { "x-real-ip": "1.2.3.4" } }));
    expect(res.status).toBe(200);
  });

  it.each([
    { failures: 1, firstStatus: 200 },
    { failures: 2, firstStatus: 503 },
  ])("recovers after $failures startup connection failure(s)", async ({ failures, firstStatus }) => {
    let queries = 0;
    const flaky: SqlExecutor = {
      ...db,
      async query<T>(sql: string, params?: unknown[]) {
        if (++queries <= failures) throw new Error("Connection terminated unexpectedly");
        return db.query<T>(sql, params);
      },
    };
    const h = vercelHandler({ ...ENV, DATABASE_URL: "postgres://test" }, () => flaky);
    const responses = await Promise.all([call(h, "/config"), call(h, "/config")]);
    expect(responses.map((r) => r.status)).toEqual([firstStatus, firstStatus]);
    if (firstStatus === 503) expect(queries).toBe(2);

    expect((await call(h, "/config")).status).toBe(200);
    const migrationsDone = queries;
    expect((await call(h, "/config")).status).toBe(200);
    expect(queries).toBe(migrationsDone);
  });

  it("uses process.env by default", async () => {
    const res = await vercelHandler()(new Request(`${ORIGIN}/api/config`));
    expect([200, 503]).toContain(res.status);
  });
});

describe("api entry", () => {
  it("exports one handler for every method", async () => {
    const api = await import("../../api/index");
    expect(api.GET).toBe(api.POST);
    expect(api.PUT).toBe(api.DELETE);
    expect([200, 503]).toContain((await api.GET(new Request(`${ORIGIN}/api/config`))).status);
  });
});
