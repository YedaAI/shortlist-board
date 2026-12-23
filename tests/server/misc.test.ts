import { createHmac } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bearer, hashToken, hmacHex, mintToken, sha256Hex, sign, verify } from "../../src/server/access";
import { log, setLogSink } from "../../src/server/log";
import { geocode, takeSlot, type GeocodeDeps } from "../../src/server/geocode";
import { demoClient } from "../../src/server/anthropic";
import { testDb } from "../helpers/db";

describe("access", () => {
  it("mints 22-char base64url tokens and hashes them", () => {
    const t = mintToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(hashToken(t)).toHaveLength(32);
    expect(sha256Hex("a")).toHaveLength(64);
    expect(hmacHex("k", "a")).toHaveLength(64);
  });

  it("reads only a well-formed Bearer token", () => {
    const r = (h?: string) => new Request("https://x.test", h ? { headers: { authorization: h } } : {});
    expect(bearer(r(`Bearer ${"a".repeat(22)}`))).toBe("a".repeat(22));
    expect(bearer(r("Bearer short"))).toBeNull();
    expect(bearer(r("Basic xyz"))).toBeNull();
    expect(bearer(r())).toBeNull();
  });

  it("sign/verify round-trips and rejects tampering", () => {
    const s = sign("k", { a: 1 });
    expect(verify("k", s)).toEqual({ a: 1 });
    expect(verify("other", s)).toBeNull();
    expect(verify("k", "nodot")).toBeNull();
    expect(verify("k", `${s}x`)).toBeNull();
    const [, mac] = s.split(".");
    const bad = `${Buffer.from("not json").toString("base64url")}`;
    expect(verify("k", `${bad}.${createHmac("sha256", "k").update(bad).digest("base64url")}`)).toBeNull();
    expect(mac).toBeTruthy();
  });
});

describe("log (M3)", () => {
  afterEach(() => setLogSink((l) => console.log(l)));
  it("writes only allowlisted fields and cuts strings", () => {
    const lines: string[] = [];
    setLogSink((l) => lines.push(l));
    log("e", { route: "r".repeat(100), paste: "secret text", token: "abc", usd: 1, ok: true, status: true, obj: {}, count: { n: 1 } });
    expect(JSON.parse(lines[0]!)).toEqual({ event: "e", route: "r".repeat(64), usd: 1, status: true });
  });
  it("the default sink is console.log", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    log("x");
    expect(spy).toHaveBeenCalledWith('{"event":"x"}');
    spy.mockRestore();
  });
});

describe("geocode", () => {
  let db: Awaited<ReturnType<typeof testDb>>;
  const T0 = Date.UTC(2026, 10, 20);
  beforeAll(async () => {
    db = await testDb();
  });
  beforeEach(() => db.reset());

  function deps(res: { status: number; body?: unknown } | Error, now = T0): GeocodeDeps & { urls: string[]; slept: number[] } {
    const urls: string[] = [];
    const slept: number[] = [];
    return {
      db, urls, slept,
      now: () => now,
      sleep: async (ms) => void slept.push(ms),
      url: "https://geo.test",
      userAgent: "shortlist-board/test",
      fetch: async (url, init) => {
        urls.push(url);
        expect(init.headers["user-agent"]).toBe("shortlist-board/test");
        if (res instanceof Error) throw res;
        return { status: res.status, json: async () => res.body };
      },
    };
  }

  it("resolves a point and paces calls through the 1 req/s gate", async () => {
    const d = deps({ status: 200, body: [{ lat: "38.7", lon: "-9.1" }] });
    expect(await geocode(d, "5 Rua Nova, Lisboa")).toEqual({ status: "resolved", point: { lat: 38.7, lng: -9.1, by: "geocoder" } });
    expect(d.urls[0]).toBe("https://geo.test/search?format=jsonv2&limit=1&q=5%20Rua%20Nova%2C%20Lisboa");
    await geocode(d, "again");
    expect(d.slept).toEqual([1000]);
  });

  it("gives rate_limited when the next slot is too far", async () => {
    for (let i = 0; i < 6; i++) await takeSlot(db, T0, 10_000);
    expect(await geocode(deps({ status: 200, body: [] }), "x")).toEqual({ status: "rate_limited" });
  });

  it.each([
    [{ status: 200, body: [] }, "not_found"],
    [{ status: 200, body: {} }, "not_found"],
    [{ status: 200, body: [{ lat: "999", lon: "0" }] }, "not_found"],
    [{ status: 429 }, "rate_limited"],
    [{ status: 500 }, "error"],
    [new Error("net"), "error"],
  ] as const)("maps %j → %s", async (res, status) => {
    expect((await geocode(deps(res as never), "x")).status).toBe(status);
  });
});

describe("demoClient", () => {
  it("is null without a key, a client with one", () => {
    expect(demoClient({}, vi.fn())).toBeNull();
    expect(demoClient({ ANTHROPIC_API_KEY: "k" }, vi.fn())).not.toBeNull();
  });
});
