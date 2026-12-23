import type { Attribute, BoardContent, Option } from "../../src/core/board";

export const CATALOG: Attribute[] = [
  { key: "price", label: "Price", type: "money", unit: "night", better: "lower" },
  { key: "beds", label: "Bedrooms", type: "number", better: "higher" },
  { key: "address", label: "Address", type: "location" },
  { key: "pets", label: "Pets allowed", type: "bool" },
  { key: "available", label: "Available from", type: "date", better: "lower" },
  { key: "notes", label: "Notes", type: "text" },
];

export function option(id: string, over: Partial<Option> = {}): Option {
  return {
    id,
    title: `Home ${id}`,
    cells: {
      price: { value: { t: "money", amount: 150, currency: "USD", per: "night" }, by: "user" },
      beds: { value: { t: "number", n: 2 }, by: "user" },
      address: { value: { t: "location", address: "1 Main St, Springfield" }, by: "user" },
      pets: { value: { t: "bool", b: true }, by: "user" },
      available: { value: { t: "date", iso: "2026-12-01" }, by: "user" },
      notes: { value: { t: "text", s: "Near the beach" }, by: "user" },
    },
    pros: ["quiet"],
    cons: [],
    sourceText: `Home ${id}: $150 a night, 2 bedrooms`,
    ...over,
  };
}

export function board(over: Partial<BoardContent> = {}): BoardContent {
  return { title: "Summer stay", catalog: CATALOG, options: [option("a"), option("b"), option("c")], filters: [], ...over };
}
