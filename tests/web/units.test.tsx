// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { editText, filterText, formatValue, parseFilterValue, parseInput } from "../../src/web/format";
import {
  displayName, forgetBoard, manualOptions, parseRoute, randomToken, rememberBoard, savedBoards, setDisplayName, voterId,
} from "../../src/web/board";
import { ApiError, createApi, remoteSteps, toAiError } from "../../src/web/api";
import { byokSteps, getKey, KeyPanel, setKey } from "../../src/web/byok";
import { AiStepError, type FetchFn } from "../../src/core/ai";
import type { Attribute } from "../../src/core/board";
import { CATALOG } from "../helpers/fixtures";

const A = (type: Attribute["type"]): Attribute => ({ key: "k", label: "K", type });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setKey("", false);
});

describe("format", () => {
  it("formats every value type", () => {
    expect(formatValue(null)).toBe("—");
    expect(formatValue({ t: "number", n: 1234.5 })).toBe("1,234.5");
    expect(formatValue({ t: "money", amount: 1200, currency: "USD", per: "user_month" })).toBe("1,200 USD / user month");
    expect(formatValue({ t: "money", amount: 5, currency: "EUR" })).toBe("5 EUR");
    expect(formatValue({ t: "text", s: "x" })).toBe("x");
    expect(formatValue({ t: "bool", b: true })).toBe("Yes");
    expect(formatValue({ t: "bool", b: false })).toBe("No");
    expect(formatValue({ t: "date", iso: "2026-12-01" })).toBe("2026-12-01");
    expect(formatValue({ t: "date_range", from: "2026-12-01", to: "2026-12-05" })).toBe("2026-12-01 → 2026-12-05");
    expect(formatValue({ t: "location", address: "1 Main" })).toBe("1 Main");
    expect(formatValue({ t: "list", items: ["a", "b"] })).toBe("a, b");
  });

  it("editText gives the raw editable form", () => {
    expect(editText(null)).toBe("");
    expect(editText({ t: "money", amount: 5, currency: "EUR" })).toBe("5");
    expect(editText({ t: "number", n: 3 })).toBe("3");
    expect(editText({ t: "date_range", from: "2026-12-01", to: "2026-12-05" })).toBe("2026-12-01 2026-12-05");
    expect(editText({ t: "text", s: "x" })).toBe("x");
  });

  it("parseInput reads each type and rejects bad text", () => {
    expect(parseInput(A("number"), " ", null)).toBeNull();
    expect(parseInput(A("number"), "1,200", null)).toEqual({ t: "number", n: 1200 });
    expect(parseInput(A("number"), "abc", null)).toBeUndefined();
    const prev = { t: "money" as const, amount: 1, currency: "EUR", per: "night" as const };
    expect(parseInput(A("money"), "$90", prev)).toEqual({ t: "money", amount: 90, currency: "USD", per: "night" });
    expect(parseInput(A("money"), "90", prev)).toEqual({ t: "money", amount: 90, currency: "EUR", per: "night" });
    expect(parseInput(A("money"), "$90", null)).toEqual({ t: "money", amount: 90, currency: "USD" });
    expect(parseInput(A("money"), "90", null)).toEqual({ t: "money", amount: 90, currency: "USD" });
    expect(parseInput(A("money"), "lots", null)).toBeUndefined();
    expect(parseInput(A("bool"), "yes", null)).toEqual({ t: "bool", b: true });
    expect(parseInput(A("bool"), "No", null)).toEqual({ t: "bool", b: false });
    expect(parseInput(A("bool"), "maybe", null)).toBeUndefined();
    expect(parseInput(A("date"), "2026-12-01", null)).toEqual({ t: "date", iso: "2026-12-01" });
    expect(parseInput(A("date"), "tomorrow", null)).toBeUndefined();
    expect(parseInput(A("date_range"), "2026-12-01 → 2026-12-05", null)).toEqual({ t: "date_range", from: "2026-12-01", to: "2026-12-05" });
    expect(parseInput(A("date_range"), "2026-12-01", null)).toBeUndefined();
    expect(parseInput(A("location"), "1 Main", null)).toEqual({ t: "location", address: "1 Main" });
    expect(parseInput(A("list"), "a, ,b", null)).toEqual({ t: "list", items: ["a", "b"] });
    expect(parseInput(A("text"), "hi", null)).toEqual({ t: "text", s: "hi" });
  });

  it("filterText and parseFilterValue", () => {
    expect(filterText({ id: "1", attr: "price", op: "between", value: [1, 2], by: "ai" }, CATALOG)).toBe("Price between 1–2");
    expect(filterText({ id: "1", attr: "pets", op: "eq", value: true, by: "ai" }, CATALOG)).toBe("Pets allowed = yes");
    expect(filterText({ id: "1", attr: "pets", op: "eq", value: false, by: "ai" }, CATALOG)).toBe("Pets allowed = no");
    expect(filterText({ id: "1", attr: "gone", op: "lt", value: 3, by: "ai" }, CATALOG)).toBe("gone < 3");
    expect(parseFilterValue(A("money"), "between", "100-200")).toEqual([100, 200]);
    expect(parseFilterValue(A("money"), "between", "100")).toBeUndefined();
    expect(parseFilterValue(A("number"), "lt", "$1,000")).toBe(1000);
    expect(parseFilterValue(A("number"), "lt", "")).toBeUndefined();
    expect(parseFilterValue(A("bool"), "eq", "yes")).toBe(true);
    expect(parseFilterValue(A("bool"), "eq", "no")).toBe(false);
    expect(parseFilterValue(A("bool"), "eq", "?")).toBeUndefined();
    expect(parseFilterValue(A("text"), "contains", " ")).toBeUndefined();
    expect(parseFilterValue(A("text"), "contains", "sea")).toBe("sea");
  });
});

describe("storage", () => {
  it("remembers, de-duplicates and forgets boards", () => {
    rememberBoard({ title: "A", ownerToken: "t1", at: "x" });
    rememberBoard({ title: "B", ownerToken: "t2", at: "x" });
    rememberBoard({ title: "A2", ownerToken: "t1", at: "x" });
    expect(savedBoards().map((b) => b.title)).toEqual(["A2", "B"]);
    forgetBoard("t1");
    expect(savedBoards().map((b) => b.title)).toEqual(["B"]);
  });

  it("survives junk and blocked storage", () => {
    localStorage.setItem("sb.boards", "{bad");
    expect(savedBoards()).toEqual([]);
    localStorage.setItem("sb.boards", '{"a":1}');
    expect(savedBoards()).toEqual([]);
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => rememberBoard({ title: "A", ownerToken: "t", at: "x" })).not.toThrow();
    spy.mockRestore();
    const get = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    expect(savedBoards()).toEqual([]);
    get.mockRestore();
  });

  it("keeps one voter id and the display name", () => {
    const id = voterId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(voterId()).toBe(id);
    expect(randomToken()).not.toBe(randomToken());
    expect(displayName()).toBe("");
    setDisplayName("Ann");
    expect(displayName()).toBe("Ann");
  });

  it("manualOptions splits by paragraph, else by line", () => {
    expect(manualOptions("A one\nmore\n\nB two").map((o) => o.title)).toEqual(["A one", "B two"]);
    expect(manualOptions("A\nB\n\n").map((o) => o.title)).toEqual(["A", "B"]);
  });
});

describe("routing", () => {
  it("parses /b#token and everything else as create", () => {
    expect(parseRoute({ pathname: "/b", hash: `#${"a".repeat(22)}` })).toEqual({ page: "board", token: "a".repeat(22) });
    expect(parseRoute({ pathname: "/b", hash: "#short" }).page).toBe("create");
    expect(parseRoute({ pathname: "/", hash: "" }).page).toBe("create");
  });
});

describe("api client", () => {
  const res = (status: number, body?: unknown) => new Response(body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body), { status });

  it("sends the token in Authorization and never in the URL", async () => {
    const calls: [string, RequestInit][] = [];
    const api = createApi(async (u, i) => { calls.push([u, i]); return res(200, { ok: true }); });
    await api.vote("T".repeat(22), "o", "v".repeat(22), "Ann", 1);
    expect(calls[0]![0]).toBe("/api/board/votes");
    expect((calls[0]![1].headers as Record<string, string>).authorization).toBe(`Bearer ${"T".repeat(22)}`);
    expect(calls[0]![0]).not.toContain("T".repeat(22));
  });

  it("maps errors to ApiError, also without a JSON body; 204 is null", async () => {
    const api = createApi(async () => res(404, { error: "not_found", message: "gone" }));
    await expect(api.config()).rejects.toEqual(new ApiError(404, "not_found", "gone"));
    const api2 = createApi(async () => res(500, "oops"));
    await expect(api2.config()).rejects.toMatchObject({ status: 500, code: "error", message: "request failed (500)" });
    expect(await createApi(async () => res(204)).remove("t")).toBeNull();
  });

  it("toAiError maps statuses to step codes", () => {
    expect(toAiError(new ApiError(402, "cap_reached", "m")).code).toBe("cap_reached");
    expect(toAiError(new ApiError(503, "unavailable", "m")).code).toBe("unavailable");
    expect(toAiError(new ApiError(503, "model_error", "m")).code).toBe("failed");
    expect(toAiError(new ApiError(429, "rate_limited", "m")).code).toBe("rate_limited");
    expect(toAiError(new Error("x")).message).toBe("x");
    expect(toAiError("str").message).toBe("request failed");
  });

  it("remoteSteps.filters needs a board token", async () => {
    const steps = remoteSteps(createApi(async () => res(200, {})));
    await expect(steps.filters("x", CATALOG)).rejects.toBeInstanceOf(AiStepError);
  });

  it("the default fetch is the global fetch", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(res(200, { demoAi: false }));
    expect(await createApi().config()).toEqual({ demoAi: false });
    spy.mockRestore();
  });
});

describe("byok", () => {
  it("keeps the key in memory; sessionStorage only on opt-in; never localStorage", () => {
    setKey(" sk-1 ", false);
    expect(getKey()).toBe("sk-1");
    expect(sessionStorage.getItem("sb.byok")).toBeNull();
    setKey("sk-2", true);
    expect(sessionStorage.getItem("sb.byok")).toBe("sk-2");
    setKey("", false);
    expect(sessionStorage.getItem("sb.byok")).toBeNull();
    sessionStorage.setItem("sb.byok", "sk-3");
    expect(getKey()).toBe("sk-3");
    expect(JSON.stringify({ ...localStorage })).not.toContain("sk-");
  });

  it("works when sessionStorage is blocked", () => {
    const get = vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("blocked"); });
    setKey("sk-x", true);
    expect(getKey()).toBe("sk-x");
    setKey("", false);
    expect(getKey()).toBe("");
    get.mockRestore();
  });

  it("byokSteps calls the provider directly with the browser header", async () => {
    const seen: Record<string, string>[] = [];
    const f: FetchFn = async (_u, init) => {
      seen.push(init.headers);
      return { status: 200, json: async () => ({ content: [{ type: "text", text: '{"filters":[],"unmapped":[]}' }], stop_reason: "end_turn", usage: {} }) };
    };
    await byokSteps("sk-k", f, "2026-11-20").filters("x", CATALOG);
    expect(seen[0]!["anthropic-dangerous-direct-browser-access"]).toBe("true");
    expect(seen[0]!["x-api-key"]).toBe("sk-k");
    await byokSteps("sk-k", f).filters("x", CATALOG);
  });

  it("KeyPanel saves, remembers and forgets the key, with a warning", async () => {
    const onChange = vi.fn();
    render(<KeyPanel onChange={onChange} />);
    expect(screen.getByRole("note").textContent).toContain("Any script that runs on this page could read it");
    await userEvent.type(screen.getByLabelText("API key"), "sk-abc");
    await userEvent.click(screen.getByLabelText(/Keep it for this tab/));
    await userEvent.click(screen.getByRole("button", { name: "Use this key" }));
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(sessionStorage.getItem("sb.byok")).toBe("sk-abc");
    await userEvent.click(screen.getByRole("button", { name: "Forget key" }));
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(getKey()).toBe("");
  });
});
