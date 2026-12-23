import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clientKey, guardedClient, ipPrefix, rateLimit, SpendLedger, type DemoContext } from "../../src/server/guard";
import { AiStepError, LlmHttpError, LlmTransportError, MODEL_PIN, StepOutputError, worstCaseUsd, type LlmRequest } from "../../src/core/ai";
import { setLogSink } from "../../src/server/log";
import { testDb } from "../helpers/db";
import { scriptedLlm, USAGE } from "../helpers/llm";

let db: Awaited<ReturnType<typeof testDb>>;
const T0 = Date.UTC(2026, 10, 20, 12);
const DAY = 86_400_000;
const CAPS = { monthUsd: 20, dayUsd: 1.5, ipDayUsd: 0.5 };
const REQ: LlmRequest = { model: MODEL_PIN, effort: "low", system: "s".repeat(1000), user: "u".repeat(1000), schema: {}, maxTokens: 3000 };
const EST = worstCaseUsd(MODEL_PIN, 2002, 3000);

beforeAll(async () => {
  db = await testDb();
});
beforeEach(() => db.reset());

describe("client identity (M2)", () => {
  const req = (h: Record<string, string>) => new Request("https://x.test/api", { headers: h });
  it("fails closed without the trusted header", () => {
    expect(clientKey(req({}), "x-real-ip", "s", T0)).toBeNull();
    expect(clientKey(req({ "x-real-ip": " , " }), "x-real-ip", "s", T0)).toBeNull();
  });
  it("hashes the IP with the date; a spoofed other header is ignored", () => {
    const a = clientKey(req({ "x-real-ip": "1.2.3.4", "x-forwarded-for": "9.9.9.9" }), "x-real-ip", "s", T0);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).toBe(clientKey(req({ "x-real-ip": "1.2.3.4, 5.6.7.8" }), "x-real-ip", "s", T0));
    expect(a).not.toBe(clientKey(req({ "x-real-ip": "1.2.3.4" }), "x-real-ip", "s", T0 + 86_400_000));
  });
  it("keys IPv6 on /64", () => {
    expect(ipPrefix("2001:db8:a:b:1:2:3:4")).toBe("2001:db8:a:b::/64");
    expect(ipPrefix("2001:DB8:0a::1")).toBe("2001:db8:a:0::/64");
    expect(ipPrefix("::1")).toBe("0:0:0:0::/64");
    expect(ipPrefix("10.0.0.1")).toBe("10.0.0.1");
    const h = (ip: string) => clientKey(req({ "x-real-ip": ip }), "x-real-ip", "s", T0);
    expect(h("2001:db8:a:b::1")).toBe(h("2001:db8:a:b:ffff::2"));
  });
});

describe("rateLimit", () => {
  it("counts hits per fixed window", async () => {
    const rule = { limit: 2, windowMs: 60_000 };
    expect(await rateLimit(db, "k", rule, T0)).toBe(true);
    expect(await rateLimit(db, "k", rule, T0 + 1)).toBe(true);
    expect(await rateLimit(db, "k", rule, T0 + 2)).toBe(false);
    expect(await rateLimit(db, "k", rule, T0 + 60_000)).toBe(true);
  });
});

describe("SpendLedger", () => {
  it("reserves on month, day and IP-day buckets; settles to the actual cost", async () => {
    const l = new SpendLedger(db, CAPS);
    const r = (await l.reserve("option", MODEL_PIN, 0.1, "ip1", T0))!;
    expect(r.buckets).toEqual(["m:2026-11", "d:2026-11-20", "ip:ip1:2026-11-20"]);
    expect(await l.spent("d:2026-11-20")).toEqual({ reserved: 0.1, spent: 0 });
    await l.markCalling(r);
    await l.close(r, "settled", 0.02, { input: 1, output: 2 });
    expect(await l.spent("ip:ip1:2026-11-20")).toEqual({ reserved: 0, spent: 0.02 });
    expect(await l.spent("nope")).toBeNull();
  });

  it("denies a reservation that passes any cap, and leaves no partial reservation", async () => {
    const l = new SpendLedger(db, CAPS);
    expect(await l.reserve("option", MODEL_PIN, 0.4, "ip1", T0)).not.toBeNull();
    expect(await l.reserve("option", MODEL_PIN, 0.2, "ip1", T0)).toBeNull(); // IP-day cap 0.5
    expect(await l.spent("m:2026-11")).toEqual({ reserved: 0.4, spent: 0 });
    expect(await l.reserve("option", MODEL_PIN, 0.2, "ip2", T0)).not.toBeNull();
  });

  it("20 overlapping reservations never pass the cap (PGlite serializes them; in Postgres the conditional UPDATE is the atomic guard)", async () => {
    const l = new SpendLedger(db, { monthUsd: 1, dayUsd: 1, ipDayUsd: 1 });
    const out = await Promise.all(Array.from({ length: 20 }, () => l.reserve("option", MODEL_PIN, 0.1, "ip", T0)));
    expect(out.filter(Boolean)).toHaveLength(10);
    expect((await l.spent("m:2026-11"))!.reserved).toBeCloseTo(1);
  });

  it("a database error is not a denial: it propagates", async () => {
    const broken = { ...db, transaction: async () => { throw new Error("db down"); } };
    await expect(new SpendLedger(broken as never, CAPS).reserve("x", MODEL_PIN, 0.01, "ip", T0)).rejects.toThrow("db down");
  });

  it("a cap of 0 refuses every call (L6 kill switch)", async () => {
    expect(await new SpendLedger(db, { ...CAPS, monthUsd: 0 }).reserve("x", MODEL_PIN, 0.001, "ip", T0)).toBeNull();
  });

  it("settleStale settles stale reserved and calling rows at the worst case (T6, T13)", async () => {
    const l = new SpendLedger(db, CAPS);
    const a = (await l.reserve("option", MODEL_PIN, 0.1, "ip", T0))!;
    const b = (await l.reserve("option", MODEL_PIN, 0.2, "ip", T0))!;
    await l.markCalling(b);
    await l.reserve("option", MODEL_PIN, 0.05, "ip", T0 + 20 * 60_000); // fresh: untouched
    expect(await l.settleStale(T0 + 20 * 60_000)).toBe(2);
    expect(await l.spent("m:2026-11")).toEqual({ reserved: expect.closeTo(0.05), spent: expect.closeTo(0.3) });
    const rows = await db.query<{ id: string; status: string }>("select id, status from spend_call order by reserved_usd");
    expect(rows.map((r) => r.status)).toEqual(["reserved", "settled", "settled"]);
    expect([a.id, b.id]).toContain(rows[1]!.id);
  });

  // Retention: the IP-day key is pseudonymous personal data. It goes after 2 days;
  // the content-free call rows go after 400 days; monthly totals stay.
  it("purgeOld drops old day and IP-day buckets, strips the IP key, and deletes old call rows", async () => {
    const l = new SpendLedger(db, CAPS);
    const old = (await l.reserve("option", MODEL_PIN, 0.1, "ipA", T0))!;
    await l.close(old, "settled", 0.02);
    const fresh = (await l.reserve("option", MODEL_PIN, 0.1, "ipB", T0 + 3 * DAY))!;
    await l.close(fresh, "settled", 0.03);
    const open = (await l.reserve("option", MODEL_PIN, 0.1, "ipC", T0))!; // still reserved: untouched

    expect(await l.purgeOld(T0 + 3 * DAY)).toBe(0);
    const buckets = (await db.query<{ bucket: string }>("select bucket from spend_bucket order by bucket")).map((r) => r.bucket);
    expect(buckets).toEqual(["d:2026-11-23", "ip:ipB:2026-11-23", "m:2026-11"]);
    const calls = await db.query<{ id: string; buckets: string[] }>("select id, buckets from spend_call");
    const byId = Object.fromEntries(calls.map((c) => [c.id, c.buckets]));
    expect(byId[old.id]).toEqual(["m:2026-11", "d:2026-11-20"]);
    expect(byId[fresh.id]).toEqual(fresh.buckets);
    expect(byId[open.id]).toEqual(open.buckets);
    expect(await l.spent("m:2026-11")).toEqual({ reserved: expect.closeTo(0.1), spent: expect.closeTo(0.05) });

    await l.close(open, "settled", 0.01);
    expect(await l.purgeOld(T0 + 404 * DAY)).toBe(3);
    expect(await db.query("select id from spend_call")).toEqual([]);
    expect(await l.spent("m:2026-11")).not.toBeNull();
  });
});

describe("guardedClient", () => {
  let lines: string[];
  beforeEach(() => {
    lines = [];
    setLogSink((l) => lines.push(l));
  });

  function ctx(over: Partial<DemoContext> = {}): DemoContext {
    return { ledger: new SpendLedger(db, CAPS), ipKey: "ip", kind: "option", now: () => T0, enabled: async () => true, ...over };
  }
  const call = async () => (await db.query<{ status: string; actual_usd: number }>("select status, actual_usd from spend_call"))[0]!;

  it("T1: refuses when the demo is off", async () => {
    await expect(guardedClient(scriptedLlm(() => ({})), ctx({ enabled: async () => false })).complete(REQ)).rejects.toMatchObject({ code: "unavailable" });
  });

  it("T3: refuses with cap_reached when a cap would be passed", async () => {
    const c = ctx({ ledger: new SpendLedger(db, { ...CAPS, ipDayUsd: EST / 2 }) });
    const e = await guardedClient(scriptedLlm(() => ({})), c).complete(REQ).catch((x) => x);
    expect(e).toBeInstanceOf(AiStepError);
    expect(e.code).toBe("cap_reached");
  });

  it("T7: settles the actual usage on success", async () => {
    const out = await guardedClient(scriptedLlm(() => ({ ok: 1 })), ctx()).complete(REQ);
    expect(out.json).toEqual({ ok: 1 });
    expect(await call()).toEqual({ status: "settled", actual_usd: expect.closeTo((1000 * 0.1 + 200 * 0.5) / 1e6) });
    expect(lines.some((l) => l.includes('"demo_call"'))).toBe(true);
  });

  it("T8: settles and alerts when the actual cost passes the reservation", async () => {
    const big = { complete: async () => ({ json: {}, usage: { ...USAGE, outputTokens: 10_000_000 } }) };
    await guardedClient(big, ctx()).complete(REQ);
    expect(lines.some((l) => l.includes("spend_over_reservation"))).toBe(true);
  });

  it("T9: releases on 400/401/429", async () => {
    for (const s of [400, 401, 429]) {
      await db.reset();
      await expect(guardedClient({ complete: async () => { throw new LlmHttpError(s); } }, ctx()).complete(REQ)).rejects.toBeInstanceOf(LlmHttpError);
      expect(await call()).toEqual({ status: "released", actual_usd: 0 });
    }
  });

  it("T10/T11: settles the worst case on 5xx and on a timeout (H2)", async () => {
    for (const err of [new LlmHttpError(503), new LlmTransportError("model call timed out"), "odd"]) {
      await db.reset();
      await expect(guardedClient({ complete: async () => { throw err; } }, ctx()).complete(REQ)).rejects.toBe(err);
      expect(await call()).toEqual({ status: "settled", actual_usd: expect.closeTo(EST) });
    }
  });

  it("a billed but unusable answer settles its reported usage", async () => {
    await expect(guardedClient({ complete: async () => { throw new StepOutputError("refusal", USAGE); } }, ctx()).complete(REQ)).rejects.toBeInstanceOf(StepOutputError);
    expect((await call()).status).toBe("settled");
  });
});
