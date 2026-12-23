import { describe, expect, it, vi } from "vitest";
import {
  AiStepError, catalogSchema, checkCell, checkProvenance, costUsd, escapeTag, extractBoard,
  fallbackTitle, filtersSchema, filtersUser, findAnchor, fold, fromWire, httpLlmClient, LlmHttpError, LlmTransportError,
  localSteps, MODEL_PIN, numberCandidates, optionSchema, PRICES, priceOf, rawOf, runCatalog, runFilters, runOption,
  segmentText, StepOutputError, toValue, unescapeTag, unionCount, verifyCells, worstCaseUsd,
  type AiSteps, type ExtractEvent, type FetchFn, type StepConfig,
} from "../../src/core/ai";
import { ATTR_TYPES, type Attribute, type Value } from "../../src/core/board";
import { CATALOG, option } from "../helpers/fixtures";
import { none, scriptedLlm, segmentOf, wire } from "../helpers/llm";

const cfg = (llm: StepConfig["llm"]): StepConfig => ({ llm, model: MODEL_PIN, effort: "low", today: "2026-11-20" });

// ---------------- HTTP client ----------------

function fakeFetch(responses: ({ status: number; body?: unknown } | Error)[]) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fn: FetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const r = responses.shift()!;
    if (r instanceof Error) throw r;
    return { status: r.status, json: async () => r.body };
  };
  return { fn, calls };
}
const okMsg = (text: string, stop = "end_turn") => ({
  status: 200,
  body: { content: [{ type: "thinking" }, { type: "text", text }], stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: null } },
});
const req = { model: MODEL_PIN, effort: "low" as const, system: "s", user: "u", schema: { type: "object" }, maxTokens: 100 };

describe("httpLlmClient", () => {
  it("sends the structured-output request with the key in x-api-key only", async () => {
    const f = fakeFetch([okMsg('{"a":1}')]);
    const out = await httpLlmClient({ apiKey: "sk-test", fetch: f.fn }).complete(req);
    expect(out).toEqual({ json: { a: 1 }, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } });
    expect(f.calls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(f.calls[0]!.headers["x-api-key"]).toBe("sk-test");
    expect(f.calls[0]!.headers["anthropic-dangerous-direct-browser-access"]).toBeUndefined();
    const body = JSON.parse(f.calls[0]!.body);
    expect(body.output_config).toEqual({ effort: "low", format: { type: "json_schema", schema: { type: "object" } } });
    expect(body).not.toHaveProperty("tool_choice");
    expect(body).not.toHaveProperty("temperature");
  });

  it("adds the browser header for BYOK", async () => {
    const f = fakeFetch([okMsg("{}")]);
    await httpLlmClient({ apiKey: "k", fetch: f.fn, browser: true, baseUrl: "https://x.test" }).complete(req);
    expect(f.calls[0]!.headers["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(f.calls[0]!.url).toBe("https://x.test/v1/messages");
  });

  it("retries 429/5xx, then succeeds", async () => {
    const sleep = vi.fn(async () => {});
    const f = fakeFetch([{ status: 529 }, { status: 429 }, okMsg("{}")]);
    await httpLlmClient({ apiKey: "k", fetch: f.fn, sleep }).complete(req);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it("throws LlmHttpError without retry on 400 and after the last retry on 503", async () => {
    await expect(httpLlmClient({ apiKey: "k", fetch: fakeFetch([{ status: 400 }]).fn }).complete(req)).rejects.toEqual(new LlmHttpError(400));
    const f = fakeFetch([{ status: 503 }, { status: 503 }]);
    await expect(httpLlmClient({ apiKey: "k", fetch: f.fn, retries: 1, sleep: async () => {} }).complete(req)).rejects.toMatchObject({ status: 503 });
  });

  it("throws StepOutputError with usage on refusal, max_tokens and bad JSON", async () => {
    for (const r of [okMsg("{}", "refusal"), okMsg("{}", "max_tokens"), okMsg("not json")]) {
      const e = await httpLlmClient({ apiKey: "k", fetch: fakeFetch([r]).fn }).complete(req).catch((x) => x);
      expect(e).toBeInstanceOf(StepOutputError);
      expect(e.usage.inputTokens).toBe(10);
    }
  });

  it("joins text blocks and treats a text block without text as empty", async () => {
    const f = fakeFetch([{ status: 200, body: { content: [{ type: "text", text: '{"a":' }, { type: "text" }, { type: "text", text: "1}" }], stop_reason: "end_turn" } }]);
    expect((await httpLlmClient({ apiKey: "k", fetch: f.fn }).complete(req)).json).toEqual({ a: 1 });
  });

  it("handles a message with no content or usage", async () => {
    const f = fakeFetch([{ status: 200, body: { stop_reason: "end_turn" } }]);
    const e = await httpLlmClient({ apiKey: "k", fetch: f.fn }).complete(req).catch((x) => x);
    expect(e).toBeInstanceOf(StepOutputError);
    expect(e.usage).toEqual({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  });

  it("maps a network failure and a timeout to LlmTransportError", async () => {
    await expect(httpLlmClient({ apiKey: "k", fetch: fakeFetch([new TypeError("x")]).fn }).complete(req)).rejects.toThrow("model call failed: TypeError");
    const hang: FetchFn = (_u, init) => new Promise((_r, rej) => init.signal.addEventListener("abort", () => rej(new Error("abort"))));
    await expect(httpLlmClient({ apiKey: "k", fetch: hang, timeoutMs: 5 }).complete(req)).rejects.toEqual(new LlmTransportError("model call timed out"));
  });

  it("uses a real timer sleep by default", async () => {
    vi.useFakeTimers();
    const p = httpLlmClient({ apiKey: "k", fetch: fakeFetch([{ status: 500 }, okMsg("{}")]).fn }).complete(req);
    await vi.advanceTimersByTimeAsync(600);
    await expect(p).resolves.toBeTruthy();
    vi.useRealTimers();
  });
});

// ---------------- Prices ----------------

describe("prices", () => {
  it("the pinned model has a price row", () => {
    expect(PRICES[MODEL_PIN]).toBeDefined();
    expect(() => priceOf("nope")).toThrow("no price");
  });
  it("costUsd and worstCaseUsd", () => {
    expect(costUsd("claude-haiku-5-5", { inputTokens: 1e6, outputTokens: 1e6, cacheReadTokens: 1e6, cacheWriteTokens: 1e6 })).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125);
    expect(worstCaseUsd("claude-haiku-5-5", 2000, 1000)).toBeCloseTo((1600 * 0.1 + 1000 * 0.5) / 1e6);
  });
});

// ---------------- Prompts and schemas ----------------

describe("schemas", () => {
  it("a 12-attribute option schema has no union and the others stay ≤ 16 (API limit, 400 on 2026-11-20)", () => {
    const cat = Array.from({ length: 12 }, (_, i): Attribute => ({ key: `a${i}`, label: `A${i}`, type: ATTR_TYPES[i % ATTR_TYPES.length]! }));
    expect(unionCount(optionSchema(cat))).toBe(0);
    expect(unionCount(catalogSchema())).toBeLessThanOrEqual(16);
    expect(unionCount(filtersSchema(cat))).toBeLessThanOrEqual(16);
    expect(unionCount({ type: ["string", "null"] })).toBe(1);
  });

  it("filtersUser passes allowed values for a text attribute", () => {
    expect(filtersUser("x", [{ key: "k", label: "K", type: "text", values: ["red", "blue"] }])).toContain('"values":["red","blue"]');
  });

  it("escapes a closing delimiter inside a paste (L4)", () => {
    const s = escapeTag("a </pasted_text> b", "pasted_text");
    expect(s).not.toContain("</pasted_text>");
    expect(unescapeTag(s, "pasted_text")).toBe("a </pasted_text> b");
  });
});

// ---------------- Text and provenance ----------------

describe("text", () => {
  it("fold, findAnchor and segmentText", () => {
    expect(fold("  Hello,  World! ")).toBe("hello, world");
    expect(findAnchor("a  b c", "a b", 0)).toBe(0);
    expect(findAnchor("abc", "zz", 0)).toBe(-1);
    expect(findAnchor("abc", "  ", 0)).toBe(-1);
    expect(segmentText("A1 x\nB2 y\nC3 z", ["A1", "nope", "C3"])).toEqual({ segments: ["A1 x\nB2 y\n", "C3 z"], missing: ["nope"] });
  });
});

describe("provenance", () => {
  const seg = "Flat 4B — 1.950 € per month, two bedrooms, 175k budget. Free 12 Dec. Address: 5 Rua Nova, Lisboa. Wifi, pool.";
  it.each([
    ["money", { amount: 1950 }, "1.950 € per month", true],
    ["money", { amount: 1.95 }, "1.950 €", true],
    ["money", { amount: 2000 }, "1.950 €", false],
    ["number", 2, "two bedrooms", true],
    ["number", 175000, "175k budget", true],
    ["number", 0, "0 pets", false], // span not in segment
    ["number", 0, "Flat 4B", false],
    ["date_range", { from: "2027-03-30", to: "2026-12-12" }, "Free 12 Dec", true],
    ["text", "Rua Nova", "5 Rua Nova", true],
    ["text", "Rua Velha", "5 Rua Nova", false],
    ["location", "5 Rua Nova, Lisboa", "5 Rua Nova, Lisboa", true],
    ["bool", true, "Wifi", true],
    ["date", "2026-12-12", "Free 12 Dec", true],
    ["date", "2027-03-30", "Free 12 Dec", false],
    ["date", "2026-12-30", "Dec.", true],
    ["date_range", { from: "2026-12-12", to: "2026-12-20" }, "Free 12 Dec", true],
    ["list", ["wifi", "pool"], "Wifi, pool", true],
    ["list", ["sauna"], "Wifi, pool", false],
  ] as const)("%s %j in %j → %s", (type, value, span, ok) => {
    expect(checkProvenance(type, value, span, seg)).toBe(ok);
  });

  it("a zero matches only a zero", () => {
    expect(checkProvenance("number", 0, "0 pets", "We allow 0 pets")).toBe(true);
  });

  it("rejects an empty span and accepts collapsed whitespace", () => {
    expect(checkProvenance("bool", true, null, seg)).toBe(false);
    expect(checkProvenance("bool", true, " ", seg)).toBe(false);
    expect(checkProvenance("text", "pool", "Wifi,\n pool", "Wifi,\n\n pool")).toBe(true);
  });

  it("numberCandidates reads decimals, groups and words", () => {
    expect(numberCandidates("6,50 and twelve")).toEqual(expect.arrayContaining([650, 6.5, 6, 50, 12]));
  });
});

// ---------------- Steps ----------------

describe("runCatalog / cleanCatalog", () => {
  it("cleans caps, drops bad and duplicate entries, cuts anchors", async () => {
    const attrs = [
      { key: "price", label: "P".repeat(60), type: "money", unit: "night", better: "lower" },
      { key: "price", label: "dup", type: "money", unit: null, better: null },
      { key: "Bad Key", label: "x", type: "text", unit: null, better: null },
      "junk",
      { key: "nolabel", label: 5, type: "text", unit: null, better: null },
      { key: "beds", label: "Beds", type: "number", unit: "", better: "sideways" },
      ...Array.from({ length: 14 }, (_, i) => ({ key: `k${i}`, label: "k", type: "text", unit: null, better: null })),
    ];
    const llm = scriptedLlm(() => ({ attributes: attrs, anchors: ["A".repeat(300), ...Array(40).fill("x")] }));
    const out = await runCatalog(cfg(llm), "paste");
    expect(out.catalog).toHaveLength(12);
    expect(out.catalog[0]).toEqual({ key: "price", label: "P".repeat(40), type: "money", unit: "night", better: "lower" });
    expect(out.catalog[1]).toEqual({ key: "beds", label: "Beds", type: "number" });
    expect(out.anchors).toHaveLength(30);
    expect(out.anchors[0]).toHaveLength(200);
  });

  it("fails on a bad shape or an empty catalog", async () => {
    await expect(runCatalog(cfg(scriptedLlm(() => ({ nope: 1 }))), "p")).rejects.toBeInstanceOf(AiStepError);
    await expect(runCatalog(cfg(scriptedLlm(() => ({ attributes: [], anchors: [] }))), "p")).rejects.toThrow("no valid attribute");
  });
});

describe("runOption", () => {
  const cat: Attribute[] = [
    { key: "price", label: "Price", type: "money" },
    { key: "beds", label: "Beds", type: "number" },
    { key: "pool", label: "Pool", type: "bool" },
    { key: "invented", label: "Invented", type: "text" },
    { key: "bad", label: "Bad", type: "date" },
  ];
  const seg = "Casa Azul: $120 per night, 3 bedrooms, pool.\nmore";

  it("keeps verified cells, nulls invented ones with check, and caps pros/cons", async () => {
    const llm = scriptedLlm(() => ({
      title: wire("Casa Azul", "Casa Azul"),
      cells: {
        price: wire({ amount: 120, currency: "usd", per: "night" }, "$120 per night"),
        beds: wire(3, "3 bedrooms"),
        pool: none,
        invented: wire("Sea view", "sea view"),
        bad: wire("tomorrow", "x"),
      },
      pros: ["a", "b", "c", "d", "e", "f", 3, "p".repeat(100)],
      cons: "nope",
    }));
    const o = await runOption(cfg(llm), seg, cat);
    expect(o.title).toBe("Casa Azul");
    expect(o.cells.price).toEqual({ value: { t: "money", amount: 120, currency: "USD", per: "night" }, by: "ai", span: "$120 per night" });
    expect(o.cells.beds!.value).toEqual({ t: "number", n: 3 });
    expect(o.cells.pool).toEqual({ value: null, by: "ai" });
    expect(o.cells.invented).toEqual({ value: null, by: "ai", check: true, span: "sea view" });
    expect(o.cells.bad).toEqual({ value: null, by: "ai" });
    expect(o.pros).toEqual(["a", "b", "c", "d", "e"]);
    expect(o.cons).toEqual([]);
    expect(o.sourceText).toBe(seg);
  });

  it("falls back to the first line as title and handles missing cells", async () => {
    const o = await runOption(cfg(scriptedLlm(() => ({ title: none }))), seg, cat);
    expect(o.title).toBe("Casa Azul: $120 per night, 3 bedrooms, pool.");
    expect(o.cells.price).toEqual({ value: null, by: "ai" });
    expect(fallbackTitle("   ")).toBe("Untitled");
  });

  it("rejects a non-object output", async () => {
    await expect(runOption(cfg(scriptedLlm(() => [1])), seg, cat)).rejects.toThrow("not an object");
  });

  it("fromWire, toValue and rawOf cover every type", () => {
    expect(fromWire("x")).toBeNull();
    expect(fromWire({ found: true, value: { amount: 1, currency: "EUR", per: "none" }, span: "" })).toEqual({ value: { amount: 1, currency: "EUR", per: null }, span: null });
    const raws: [Attribute["type"], unknown][] = [
      ["number", 1], ["money", { amount: 1, currency: "eur", per: null }], ["text", "t"], ["bool", false], ["date", "2026-01-02"],
      ["date_range", { from: "2026-01-02", to: "2026-01-03" }], ["location", "1 Main"], ["list", ["a"]],
    ];
    for (const [t, v] of raws) {
      const val = toValue(t, v);
      expect(val.t).toBe(t);
      expect(rawOf(val)).toBeDefined();
    }
    expect(toValue("money", { amount: 1, currency: "eur", per: null })).toEqual({ t: "money", amount: 1, currency: "EUR" });
    expect(checkCell("number", null, "x")).toEqual({ value: null, by: "ai" });
    expect(checkCell("number", { value: 3, span: null }, "x")).toEqual({ value: null, by: "ai", check: true });
  });
});

describe("verifyCells (L3)", () => {
  it("keeps user cells and verified ai/table cells, nulls a forged ai label", () => {
    const o = option("a", { sourceText: "Home a: $150 a night, 2 bedrooms" });
    o.cells.price = { value: { t: "money", amount: 150, currency: "USD" }, by: "ai", span: "$150 a night" };
    o.cells.beds = { value: { t: "number", n: 9 }, by: "ai", span: "2 bedrooms" };
    o.cells.notes = { value: { t: "text", s: "x" }, by: "table" };
    o.cells.ghost = { value: { t: "number", n: 1 }, by: "ai", span: "x" };
    const v = verifyCells(CATALOG, o);
    expect(v.cells.price!.value).not.toBeNull();
    expect(v.cells.beds).toEqual({ value: null, by: "ai", check: true });
    expect(v.cells.notes).toEqual({ value: null, by: "table", check: true });
    expect(v.cells.address!.by).toBe("user");
    expect(v.cells.ghost!.value).not.toBeNull(); // unknown key: validateBoard rejects it elsewhere
  });
});

describe("runFilters", () => {
  it("keeps valid filters, drops invalid ones, caps unmapped", async () => {
    const llm = scriptedLlm(() => ({
      filters: [
        { attr: "price", op: "lt", value: 200, phrase: "under $200" },
        { attr: "price", op: "contains", value: "x", phrase: "bad op" },
        { attr: "ghost", op: "eq", value: 1, phrase: "x" },
        { nope: 1 },
        { attr: "pets", op: "eq", value: true, phrase: "" },
      ],
      unmapped: Array.from({ length: 12 }, () => "near the beach"),
    }));
    const p = await runFilters(cfg(llm), "under $200, pets, near the beach", CATALOG);
    expect(p.filters.map((f) => [f.attr, f.op, f.value, f.by, f.phrase])).toEqual([["price", "lt", 200, "ai", "under $200"], ["pets", "eq", true, "ai", undefined]]);
    expect(p.unmapped).toHaveLength(10);
  });

  it("rejects a long request and a bad shape", async () => {
    await expect(runFilters(cfg(scriptedLlm(() => ({}))), "x".repeat(301), CATALOG)).rejects.toThrow("300");
    await expect(runFilters(cfg(scriptedLlm(() => ({}))), "x", CATALOG)).rejects.toThrow("re-parse");
  });
});

// ---------------- extractBoard ----------------

async function collect(it: AsyncIterable<ExtractEvent>): Promise<ExtractEvent[]> {
  const out: ExtractEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

const PASTE = "Casa A: $100 per night, 2 bedrooms.\nCasa B: $150 per night, 3 bedrooms.\nCasa C: $90 per night, 1 bedroom.";
function homeLlm(failOn?: string, err: Error = new AiStepError("failed", "boom")) {
  return scriptedLlm((r, step) => {
    if (step === "catalog") return { attributes: [{ key: "price", label: "Price", type: "money", unit: null, better: "lower" }], anchors: ["Casa A", "Casa B", "Casa Z", "Casa C"] };
    const seg = segmentOf(r);
    if (failOn && seg.startsWith(failOn)) throw err;
    const m = /\$(\d+)/.exec(seg)!;
    return { title: wire(seg.slice(0, 6), seg.slice(0, 6)), cells: { price: wire({ amount: Number(m[1]), currency: "USD", per: "night" }, `$${m[1]} per night`) }, pros: [], cons: [] };
  });
}

describe("extractBoard", () => {
  it("streams catalog, then options, then done; reports missing anchors", async () => {
    const ev = await collect(extractBoard(PASTE, localSteps(cfg(homeLlm())), { concurrency: 2 }));
    expect(ev[0]).toMatchObject({ type: "catalog", count: 3, missing: 1 });
    expect(ev.filter((e) => e.type === "option")).toHaveLength(3);
    expect(ev.at(-1)).toEqual({ type: "done" });
  });

  it("a failed option yields option_failed and the rest continue", async () => {
    const ev = await collect(extractBoard(PASTE, localSteps(cfg(homeLlm("Casa B"))), { concurrency: 1 }));
    expect(ev.filter((e) => e.type === "option")).toHaveLength(2);
    expect(ev.find((e) => e.type === "option_failed")).toMatchObject({ index: 1, segment: "Casa B: $150 per night, 3 bedrooms.\n", error: "boom" });
    expect(ev.at(-1)).toEqual({ type: "done" });
  });

  it("localSteps.filters runs the filters step", async () => {
    const p = await localSteps(cfg(scriptedLlm(() => ({ filters: [], unmapped: ["x"] })))).filters("x", CATALOG);
    expect(p).toEqual({ filters: [], unmapped: ["x"] });
  });

  it("a plain Error from a step counts as failed for that option", async () => {
    const ev = await collect(extractBoard(PASTE, localSteps(cfg(homeLlm("Casa B", new Error("plain")))), { concurrency: 3 }));
    expect(ev.find((e) => e.type === "option_failed")).toMatchObject({ error: "plain" });
  });

  it("cap_reached stops new calls and ends with failed", async () => {
    const ev = await collect(extractBoard(PASTE, localSteps(cfg(homeLlm("Casa A", new AiStepError("cap_reached")))), { concurrency: 1 }));
    expect(ev.filter((e) => e.type === "option")).toHaveLength(0);
    expect(ev.at(-1)).toEqual({ type: "failed", code: "cap_reached", error: "cap_reached" });
  });

  it("a catalog failure, no anchors, or an oversize paste fail early", async () => {
    const steps = (c: AiSteps["catalog"]): AiSteps => ({ catalog: c, option: vi.fn(), filters: vi.fn() });
    expect(await collect(extractBoard("x", steps(async () => { throw "str"; }), { concurrency: 1 }))).toEqual([{ type: "failed", code: "failed", error: "str" }]);
    expect((await collect(extractBoard("x", steps(async () => ({ catalog: CATALOG, anchors: ["zz"] })), { concurrency: 1 })))[0]).toMatchObject({ error: "no option start was found in the paste" });
    expect((await collect(extractBoard("x".repeat(40_001), steps(vi.fn()), { concurrency: 1 })))[0]).toMatchObject({ error: "paste is over 40,000 characters" });
  });

  it("a table skips the model", async () => {
    const steps: AiSteps = { catalog: vi.fn(), option: vi.fn(), filters: vi.fn() };
    const ev = await collect(extractBoard("name,price,beds\nA,$100,2\nB,$200,3", steps, { concurrency: 1 }));
    expect(ev[0]).toMatchObject({ type: "table" });
    expect(ev[1]).toEqual({ type: "done" });
    expect(steps.catalog).not.toHaveBeenCalled();
  });

  it("an over-limit table is not a table: it goes to the catalog step, and unavailable stops it", async () => {
    const ev = await collect(extractBoard(`name,price,beds\n${Array.from({ length: 31 }, (_, i) => `R${i},$1,2`).join("\n")}`, { catalog: async () => { throw new AiStepError("unavailable"); }, option: vi.fn(), filters: vi.fn() }, { concurrency: 1 }));
    expect(ev[0]).toMatchObject({ type: "failed", code: "unavailable" });
  });
});

it("value types stay in sync with the fixtures", () => {
  const v: Value = { t: "number", n: 1 };
  expect(v.t).toBe("number");
});
