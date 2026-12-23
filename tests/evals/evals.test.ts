// Free eval checks that run in the gate. The paid suite runs outside it (npm run eval).
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODEL_PIN, PRICES } from "../../src/core/ai";
import { fingerprint } from "../../evals/fingerprint";
import { loadData, matchFilterSet, preflight, rawValue, scoreField, unmappedOk, valueMatches } from "../../evals/data";
import { main, parseArgs } from "../../evals/run";

const latest = JSON.parse(readFileSync(new URL("../../evals/results/latest.json", import.meta.url), "utf8"));
const out = join(tmpdir(), `sb-eval-${process.pid}`);
const quiet = () => {};

describe("eval freshness (ARCHITECTURE.md: a prompt, schema or pin change forces a paid run)", () => {
  it("latest.json matches the current prompts, schemas and model pin, and passed", () => {
    expect(latest.fingerprint).toBe(fingerprint());
    expect(latest.model).toBe(MODEL_PIN);
    expect(latest.fake).toBe(false);
    expect(latest.pass).toBe(true);
    expect(latest.extraction.mean).toBeGreaterThanOrEqual(0.9);
    expect(latest.filters.mean).toBeGreaterThanOrEqual(0.9);
    expect(PRICES[MODEL_PIN]).toBeDefined();
  });
});

describe("labelled sets", () => {
  it("every gold answer passes our own checks (preflight)", () => {
    const d = loadData();
    expect(preflight(d)).toEqual([]);
    expect(d.cases.reduce((n, c) => n + c.options.length, 0)).toBe(30);
    expect(d.filterCases).toHaveLength(50);
  });

  it("the plumbing and scorer give 100% on gold answers", async () => {
    expect(await main(["--fake", "--trials", "1", "--out", out], {}, quiet)).toBe(0);
  });

  it("aborts before a call that could pass the budget (exit 3)", async () => {
    expect(await main(["--fake", "--trials", "1", "--budget-usd", "0.0001", "--out", out], {}, quiet)).toBe(3);
  });

  it("needs a key for a paid run (exit 1)", async () => {
    expect(await main(["--trials", "1", "--out", out], {}, quiet)).toBe(1);
  });

  it("parses args with defaults", () => {
    expect(parseArgs([])).toMatchObject({ suite: "all", model: MODEL_PIN, trials: 3, budgetUsd: 1, fake: false });
    expect(parseArgs(["--suite", "filters", "--fake"])).toMatchObject({ suite: "filters", fake: true });
  });
});

describe("scorer", () => {
  it("money within 0.5% with the same currency and unit", () => {
    const g = { amount: 1000, currency: "EUR", per: "month" };
    expect(valueMatches("money", g, { amount: 1004, currency: "eur", per: "month" })).toBe(true);
    expect(valueMatches("money", g, { amount: 1010, currency: "EUR", per: "month" })).toBe(false);
    expect(valueMatches("money", g, { amount: 1000, currency: "USD", per: "month" })).toBe(false);
  });

  it("an invented value where the label is null is wrong; alts are accepted", () => {
    expect(scoreField("number", { v: null }, 3)).toBe(false);
    expect(scoreField("text", { v: "a", alt: ["b"] }, "B")).toBe(true);
    expect(valueMatches("list", ["a", "b"], ["B", "a"])).toBe(true);
    expect(rawValue({ t: "money", amount: 1, currency: "USD" })).toEqual({ amount: 1, currency: "USD", per: null });
  });

  it("filter sets match order-free through the equivalence table; unmapped keywords", () => {
    const eq = { "@under": ["lt", "lte"] as ("lt" | "lte")[] };
    const exp = [[{ attr: "price", op: "@under", value: 100 }, { attr: "pets", op: "eq", value: true }]];
    expect(matchFilterSet(exp, eq, [{ attr: "pets", op: "eq", value: true }, { attr: "price", op: "lte", value: 100 }])).toBe(true);
    expect(matchFilterSet(exp, eq, [{ attr: "price", op: "gt", value: 100 }, { attr: "pets", op: "eq", value: true }])).toBe(false);
    expect(unmappedOk(["beach"], false, ["near the beach"])).toBe(true);
    expect(unmappedOk(["beach"], false, ["near the beach", "quiet"])).toBe(false);
    expect(unmappedOk(["beach"], true, ["near the beach", "quiet"])).toBe(true);
  });
});
