import { describe, expect, it } from "vitest";
import { compare, evaluate, matches, scalarOf, validFilter, type Filter } from "../../src/core/filters";
import { board, CATALOG, option } from "../helpers/fixtures";
import type { Value } from "../../src/core/board";

const f = (attr: string, op: Filter["op"], value: Filter["value"]): Filter => ({ id: `${attr}-${op}`, attr, op, value, by: "user" });

describe("validFilter", () => {
  it.each([
    [f("price", "lt", 200), true],
    [f("price", "between", [100, 200]), true],
    [f("price", "between", [200, 100]), false],
    [f("price", "between", 5), false],
    [f("price", "contains", "x"), false],
    [f("beds", "eq", "2"), false],
    [f("pets", "eq", true), true],
    [f("pets", "lt", true), false],
    [f("pets", "eq", "yes"), false],
    [f("available", "gte", "2026-12-01"), true],
    [f("available", "gte", "soon"), false],
    [f("available", "contains", "2026"), false],
    [f("notes", "contains", "beach"), true],
    [f("notes", "lt", "b"), false],
    [f("notes", "eq", 3), false],
    [f("ghost", "eq", 1), false],
  ])("%j → %s", (filter, ok) => {
    expect(validFilter(filter, CATALOG)).toBe(ok);
  });
});

describe("matches", () => {
  const money: Value = { t: "money", amount: 150, currency: "USD" };
  it.each([
    ["lt", 200, true], ["lt", 150, false], ["lte", 150, true], ["gt", 100, true], ["gte", 151, false],
    ["eq", 150, true], ["neq", 150, false], ["between", [100, 150], true], ["between", [151, 200], false],
  ] as const)("money %s %j → %s", (op, value, want) => {
    expect(matches(money, { op, value: value as Filter["value"] })).toBe(want);
  });

  it("text compares folded, contains is a substring", () => {
    const v: Value = { t: "text", s: "Near  the BEACH" };
    expect(matches(v, { op: "contains", value: "beach" })).toBe(true);
    expect(matches(v, { op: "eq", value: "near the beach" })).toBe(true);
    expect(matches(v, { op: "neq", value: "near the beach" })).toBe(false);
  });

  it("bool eq and neq", () => {
    expect(matches({ t: "bool", b: true }, { op: "eq", value: true })).toBe(true);
    expect(matches({ t: "bool", b: true }, { op: "neq", value: true })).toBe(false);
  });

  it("list eq, contains and neq look at the items", () => {
    const v: Value = { t: "list", items: ["Wifi", "Pool"] };
    expect(matches(v, { op: "eq", value: "pool" })).toBe(true);
    expect(matches(v, { op: "contains", value: "wi" })).toBe(true);
    expect(matches(v, { op: "neq", value: "pool" })).toBe(false);
  });

  it("dates compare as ISO strings; a range uses its start", () => {
    expect(matches({ t: "date", iso: "2026-12-01" }, { op: "lt", value: "2026-12-02" })).toBe(true);
    expect(matches({ t: "date_range", from: "2026-12-01", to: "2026-12-09" }, { op: "gte", value: "2026-12-01" })).toBe(true);
  });

  it("scalarOf covers every value type", () => {
    expect(scalarOf({ t: "number", n: 3 })).toBe(3);
    expect(scalarOf({ t: "location", address: "1 Main St" })).toBe("1 main st");
  });
});

describe("evaluate", () => {
  it("keeps an option with an unknown value visible and marks it", () => {
    const o = option("u");
    o.cells.beds = { value: null, by: "ai" };
    delete o.cells.pets;
    const b = board({ options: [option("a"), o] });
    const r = evaluate(b, [f("beds", "gte", 2), f("beds", "lte", 5), f("pets", "eq", true)]);
    expect(r.visible).toEqual(["a", "u"]);
    expect(r.unknown).toEqual({ u: ["beds", "pets"] });
  });

  it("hideUnknown hides those options", () => {
    const o = option("u");
    o.cells.beds = { value: null, by: "ai" };
    expect(evaluate(board({ options: [o] }), [f("beds", "gte", 2)], { hideUnknown: true }).visible).toEqual([]);
  });

  it("hides failing options and ignores invalid filters", () => {
    const cheap = option("cheap");
    cheap.cells.price = { value: { t: "money", amount: 90, currency: "USD" }, by: "user" };
    const r = evaluate(board({ options: [option("a"), cheap] }), [f("price", "lt", 100), f("ghost", "eq", 1)]);
    expect(r.visible).toEqual(["cheap"]);
  });

  it("evaluates 1,000 options in under 200 ms (spec performance target)", () => {
    const options = Array.from({ length: 1000 }, (_, i) => option(`o${i}`));
    const t0 = performance.now();
    evaluate(board({ options }), [f("price", "lt", 200), f("beds", "gte", 2), f("notes", "contains", "beach")]);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe("compare", () => {
  const cheap = option("cheap");
  cheap.cells.price = { value: { t: "money", amount: 90, currency: "USD" }, by: "user" };
  cheap.cells.beds = { value: { t: "number", n: 4 }, by: "user" };

  it("marks the best per row by the attribute's direction", () => {
    const r = compare(board({ options: [option("a"), cheap] }), ["a", "cheap", "missing"]);
    const row = (k: string) => r.rows.find((x) => x.attr === k)!.best;
    expect(row("price")).toEqual(["cheap"]);
    expect(row("beds")).toEqual(["cheap"]);
    expect(row("pets")).toEqual([]); // no direction
    expect(row("available")).toEqual([]); // all equal → no best
  });

  it("does not rank money across currencies or with under 2 values", () => {
    const eur = option("eur");
    eur.cells.price = { value: { t: "money", amount: 10, currency: "EUR" }, by: "user" };
    eur.cells.beds = { value: null, by: "ai" };
    const r = compare(board({ options: [option("a"), eur] }), ["a", "eur"]);
    expect(r.rows.find((x) => x.attr === "price")!.best).toEqual([]);
    expect(r.rows.find((x) => x.attr === "beds")!.best).toEqual([]);
  });
});
