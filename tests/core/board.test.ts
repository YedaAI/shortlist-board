import { describe, expect, it } from "vitest";
import { applyEdit, cellOf, EditError, newId, validateBoard, valueFits } from "../../src/core/board";
import { board, option } from "../helpers/fixtures";

describe("validateBoard", () => {
  it("accepts a valid board", () => {
    const v = validateBoard(board());
    expect(v.ok).toBe(true);
  });

  it("rejects shape errors with a path", () => {
    const v = validateBoard({ ...board(), title: "x".repeat(121) });
    expect(v).toEqual({ ok: false, errors: [expect.stringContaining("title")] });
  });

  it("rejects a NUL or control character in any string (L7)", () => {
    const v = validateBoard(board({ options: [option("a", { title: "bad\u0000name" })] }));
    expect(v.ok).toBe(false);
  });

  it("rejects non-finite numbers (L7)", () => {
    const o = option("a");
    o.cells.beds = { value: { t: "number", n: Infinity }, by: "user" };
    expect(validateBoard(board({ options: [o] })).ok).toBe(false);
  });

  it("rejects duplicate keys, duplicate ids, unknown cells, wrong cell types and unknown filter attributes", () => {
    const o = option("a");
    o.cells.ghost = { value: null, by: "user" };
    o.cells.beds = { value: { t: "text", s: "two" }, by: "user" };
    const v = validateBoard(
      board({
        catalog: [...board().catalog, { key: "price", label: "Again", type: "number" }],
        options: [o, option("a")],
        filters: [{ id: "f1", attr: "nope", op: "eq", value: 1, by: "user" }],
      }),
    );
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.errors).toEqual(
        expect.arrayContaining([
          "catalog: duplicate key price",
          "options: duplicate id a",
          "option a: unknown attribute ghost",
          "option a: beds is not number",
          "filters: unknown attribute nope",
        ]),
      );
    }
  });

  it("caps options at 30", () => {
    const options = Array.from({ length: 31 }, (_, i) => option(`o${i}`));
    expect(validateBoard(board({ options })).ok).toBe(false);
  });
});

describe("applyEdit", () => {
  it("set_cell writes a user cell", () => {
    const b = applyEdit(board(), { kind: "set_cell", option: "a", attr: "beds", value: { t: "number", n: 3 } });
    expect(b.options[0]!.cells.beds).toEqual({ value: { t: "number", n: 3 }, by: "user" });
    expect(b.options[1]!.cells.beds!.value).toEqual({ t: "number", n: 2 });
  });

  it("set_cell with a wrong type throws and keeps the board", () => {
    const before = board();
    expect(() => applyEdit(before, { kind: "set_cell", option: "a", attr: "beds", value: { t: "bool", b: true } })).toThrow(EditError);
    expect(before.options[0]!.cells.beds!.value).toEqual({ t: "number", n: 2 });
  });

  it("set_cell on an unknown option throws", () => {
    expect(() => applyEdit(board(), { kind: "set_cell", option: "zz", attr: "beds", value: null })).toThrow("no option zz");
  });

  it("set_title, rename, add, remove and set_filters", () => {
    let b = applyEdit(board(), { kind: "set_title", option: "b", title: "Blue house" });
    b = applyEdit(b, { kind: "rename", title: "Trip" });
    b = applyEdit(b, { kind: "add_options", options: [option("d")] });
    b = applyEdit(b, { kind: "remove_option", option: "a" });
    b = applyEdit(b, { kind: "set_filters", filters: [{ id: "f", attr: "beds", op: "gte", value: 2, by: "user" }] });
    expect(b.title).toBe("Trip");
    expect(b.options.map((o) => o.id)).toEqual(["b", "c", "d"]);
    expect(b.options[0]!.title).toBe("Blue house");
    expect(b.filters).toHaveLength(1);
  });

  it("set_catalog drops cells and filters of removed attributes", () => {
    const start = applyEdit(board(), { kind: "set_filters", filters: [{ id: "f", attr: "pets", op: "eq", value: true, by: "user" }] });
    const b = applyEdit(start, { kind: "set_catalog", catalog: start.catalog.filter((a) => a.key !== "pets") });
    expect(Object.keys(b.options[0]!.cells)).not.toContain("pets");
    expect(b.filters).toEqual([]);
  });
});

describe("helpers", () => {
  it("valueFits matches the tag to the type", () => {
    expect(valueFits("number", { t: "number", n: 1 })).toBe(true);
    expect(valueFits("money", { t: "number", n: 1 })).toBe(false);
  });

  it("cellOf ignores Object prototype keys (L2)", () => {
    const o = option("a");
    expect(cellOf(o, "constructor")).toBeUndefined();
    expect(cellOf(o, "beds")?.value).toEqual({ t: "number", n: 2 });
  });

  it("newId gives unique ids", () => {
    expect(newId()).not.toBe(newId());
  });
});
