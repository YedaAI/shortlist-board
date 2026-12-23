import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { detectDelimiter, inferType, isTable, keyOf, parseMoney, parseTable, TableError, tableToOptions } from "../../src/core/table";
import { validateBoard } from "../../src/core/board";

describe("parseTable", () => {
  it("parses quotes, escaped quotes, CRLF and embedded delimiters", () => {
    expect(parseTable('a,b,c\r\n"x, y","say ""hi""",3\n')).toEqual([["a", "b", "c"], ["x, y", 'say "hi"', "3"]]);
  });

  it("parses TSV and skips blank lines", () => {
    expect(detectDelimiter("a\tb\n1\t2")).toBe("\t");
    expect(parseTable("a\tb\n\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it.each([
    ["a\u0000b,c", "NUL"],
    [`"open,b`, "not closed"],
    [`a,${"x".repeat(2001)}`, "2,000"],
    [Array.from({ length: 41 }, () => "x").join(","), "40 columns"],
    [Array.from({ length: 33 }, () => "x,y").join("\n"), "30 data rows"],
    ["x".repeat(200_001), "200 KB"],
  ])("enforces the limit: %#", (text, msg) => {
    expect(() => parseTable(text)).toThrow(TableError);
    expect(() => parseTable(text)).toThrow(msg);
  });

  it("never throws anything but TableError on random input (fuzz)", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 400 }), (s) => {
        try {
          parseTable(s);
        } catch (e) {
          expect(e).toBeInstanceOf(TableError);
        }
      }),
    );
  });

  it("round-trips quoted cells (property)", () => {
    const cell = fc.string({ maxLength: 20 }).filter((s) => !s.includes("\u0000") && !s.includes("\r"));
    fc.assert(
      fc.property(fc.array(cell, { minLength: 2, maxLength: 5 }), (cells) => {
        const line = cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(",");
        expect(parseTable(`${line}\n`)).toEqual([cells]);
      }),
    );
  });
});

describe("isTable", () => {
  it("is true for a 3-column CSV", () => {
    expect(isTable("name,price,beds\nA,$100,2\nB,$200,3")).toBe(true);
  });
  it("is false for prose with commas (each line the same comma count)", () => {
    expect(isTable("Casa A: $100 per night, 5 Rua Nova, Lisboa.\nCasa B: $150 per night, 9 Rua Velha, Porto.\nCasa C: $90 per night, 1 Main St, Ohio.")).toBe(false);
    expect(isTable("A, b, c\n\nd, e, f")).toBe(false);
    expect(isTable("2024,2025,2026\n1,2,3")).toBe(false);
    expect(isTable("name,,beds\nA,1,2")).toBe(false);
    expect(isTable("name\tprice\tbeds\nA\t$1\t2\n")).toBe(true);
  });

  it("is false for prose, a single line, 2 columns, ragged rows or a broken quote", () => {
    expect(isTable("A nice flat near the park.\nAnother one, with a view, by the river.")).toBe(false);
    expect(isTable("a,b,c")).toBe(false);
    expect(isTable("a,b\n1,2")).toBe(false);
    expect(isTable("a,b,c,d\n1")).toBe(false);
    expect(isTable("a,b,c\n1,2,3,4")).toBe(false);
    expect(isTable('a,b,c\n"1,2,3')).toBe(false);
  });
});

describe("type inference", () => {
  it.each([
    [["1", "2,000", ""], "number"],
    [["$100", "€ 90", "120 EUR", "GBP 5"], "money"],
    [["yes", "No", "TRUE"], "bool"],
    [["2026-12-01", "2027-01-02"], "date"],
    [["blue", "2"], "text"],
    [["", " "], "text"],
  ])("%j → %s", (cells, type) => {
    expect(inferType(cells)).toBe(type);
  });

  it("parseMoney reads signs and codes, and rejects bare numbers", () => {
    expect(parseMoney("$1,200.50")).toEqual({ amount: 1200.5, currency: "USD" });
    expect(parseMoney("₪ 30")).toEqual({ amount: 30, currency: "ILS" });
    expect(parseMoney("12")).toBeNull();
    expect(parseMoney("cheap")).toBeNull();
  });

  it("keyOf slugs, prefixes non-letters and de-duplicates", () => {
    const taken = new Set<string>();
    expect(keyOf("Price / night", taken)).toBe("price_night");
    expect(keyOf("Price / night", taken)).toBe("price_night_2");
    expect(keyOf("2nd floor", taken)).toBe("col_2nd_floor");
    expect(keyOf("!!!", taken)).toBe("col");
  });
});

describe("tableToOptions", () => {
  it("builds a valid board: first column is the title, typed cells keep the raw span", () => {
    const rows = parseTable("Name,Price,Beds,Pets,From,Notes\nA,$100,2,yes,2026-12-01,quiet\n,$200,,no,2026-12-02,\nC,\"$1,200\",1,no,2027-01-01,x");
    const { catalog, options } = tableToOptions(rows);
    expect(catalog.map((a) => a.type)).toEqual(["money", "number", "bool", "date", "text"]);
    expect(options[0]!.cells.price).toEqual({ value: { t: "money", amount: 100, currency: "USD" }, by: "table", span: "$100" });
    expect(options[1]!.title).toBe("Untitled");
    expect(options[1]!.cells.beds).toEqual({ value: null, by: "table" });
    expect(validateBoard({ title: "t", catalog, options, filters: [] }).ok).toBe(true);
  });

  it("fills short rows with empty cells", () => {
    const { options } = tableToOptions([["n", "a", "b"], ["x"], []]);
    expect(options[0]!.cells.a).toEqual({ value: null, by: "table" });
    expect(options[1]!.title).toBe("Untitled");
  });

  it("names a blank header and needs a data row", () => {
    expect(tableToOptions([["n", ""], ["a", "b"]]).catalog[0]!.label).toBe("Column 2");
    expect(() => tableToOptions([["only header"]])).toThrow(TableError);
  });
});
