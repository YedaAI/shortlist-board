// Labelled eval sets (carried forward from the 2026-11-20 prototype) and the scorer.
// Extraction: correct fields ÷ labelled fields. Money within 0.5% with the same
// currency and unit; ISO dates; folded text; a value where the label is null is wrong.
// Filters: exact set match per request, ops through the equivalence table.
import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { ATTR_TYPES, OPS, type Attribute, type AttrType, type Filter, type Op, type Value } from "../src/core/board";
import { checkCell, fold, segmentText, type CatalogEntry } from "../src/core/ai";

const ROOT = new URL("./", import.meta.url);

const EvalAttr = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(ATTR_TYPES),
  unit: z.string().nullish(),
  better: z.enum(["lower", "higher"]).nullish(),
  values: z.array(z.string()).optional(),
});
const toAttr = (a: z.infer<typeof EvalAttr>): CatalogEntry => ({
  key: a.key, label: a.label, type: a.type,
  ...(a.unit ? { unit: a.unit } : {}), ...(a.better ? { better: a.better } : {}), ...(a.values ? { values: a.values } : {}),
});

const Label = z.object({ v: z.unknown(), span: z.string().optional(), alt: z.array(z.unknown()).optional(), note: z.string().optional() });
export type LabelField = z.infer<typeof Label>;

const CaseSchema = z.object({
  id: z.string(),
  domain: z.string(),
  format: z.enum(["listing", "notes", "chat", "csv"]),
  pasteLines: z.array(z.string()),
  catalog: z.array(EvalAttr).max(12),
  options: z.array(z.object({ anchor: z.string(), locator: z.string(), title: Label, fields: z.record(z.string(), Label) })).min(3).max(10),
});
export interface ExtractionCase {
  id: string;
  format: string;
  paste: string;
  catalog: Attribute[];
  options: z.infer<typeof CaseSchema>["options"];
}

const ExpectedFilter = z.object({ attr: z.string(), op: z.union([z.string(), z.array(z.enum(OPS))]), value: z.union([z.number(), z.string(), z.boolean(), z.tuple([z.number(), z.number()])]) });
export type ExpectedFilter = z.infer<typeof ExpectedFilter>;
const FilterCaseSchema = z.object({
  id: z.string(),
  board: z.string(),
  kind: z.enum(["basic", "range", "date", "partial", "should-not-map", "injection"]),
  request: z.string().max(300),
  expect: z.array(ExpectedFilter),
  alternatives: z.array(z.array(ExpectedFilter)).optional(),
  unmapped: z.array(z.string()),
  allowExtraUnmapped: z.boolean().optional(),
});
export type FilterCase = z.infer<typeof FilterCaseSchema>;
const BoardSchema = z.object({ id: z.string(), catalog: z.array(EvalAttr).max(12) });

export type Equivalence = Record<string, Op[]>;
export interface EvalData {
  cases: ExtractionCase[];
  boards: Map<string, CatalogEntry[]>;
  filterCases: FilterCase[];
  equivalence: Equivalence;
}

const json = (rel: string): unknown => JSON.parse(readFileSync(new URL(rel, ROOT), "utf8"));

export function loadData(): EvalData {
  const cases = readdirSync(new URL("extraction/cases/", ROOT)).filter((n) => n.endsWith(".json")).sort().map((n) => {
    const c = CaseSchema.parse(json(`extraction/cases/${n}`));
    return { id: c.id, format: c.format, paste: c.pasteLines.join("\n"), catalog: c.catalog.map(toAttr), options: c.options };
  });
  const boards = new Map<string, CatalogEntry[]>();
  for (const n of readdirSync(new URL("filters/boards/", ROOT)).filter((x) => x.endsWith(".json"))) {
    const b = BoardSchema.parse(json(`filters/boards/${n}`));
    boards.set(b.id, b.catalog.map(toAttr));
  }
  const filterCases = readFileSync(new URL("filters/cases.jsonl", ROOT), "utf8").split("\n").filter((l) => l.trim()).map((l) => FilterCaseSchema.parse(JSON.parse(l)));
  const equivalence: Equivalence = {};
  for (const [k, v] of Object.entries(json("filters/equivalence.json") as Record<string, unknown>)) {
    if (k.startsWith("@")) equivalence[k] = (v as { ops: Op[] }).ops;
  }
  return { cases, boards, filterCases, equivalence };
}

/** Gold segments. A CSV case is sent with its header row on each segment, as a control. */
export function goldSegments(c: ExtractionCase): string[] {
  const { segments } = segmentText(c.paste, c.options.map((o) => o.anchor));
  const header = c.format === "csv" ? c.paste.split("\n")[0]! : null;
  return segments.map((s) => (header ? `${header}\n${s}` : s));
}

// ---------------- Scoring ----------------

const near = (a: number, b: number) => (b === 0 ? a === 0 : Math.abs(a - b) <= 0.005 * Math.abs(b));
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Tagged core Value → the raw shape the labels use. */
export function rawValue(v: Value | null): unknown {
  if (v === null) return null;
  switch (v.t) {
    case "money":
      return { amount: v.amount, currency: v.currency, per: v.per ?? null };
    case "number":
      return v.n;
    case "text":
      return v.s;
    case "location":
      return v.address;
    case "bool":
      return v.b;
    case "date":
      return v.iso;
    case "date_range":
      return { from: v.from, to: v.to };
    case "list":
      return v.items;
  }
}

export function valueMatches(type: AttrType, gold: unknown, pred: unknown): boolean {
  if (gold === null || gold === undefined) return pred === null || pred === undefined;
  if (pred === null || pred === undefined) return false;
  switch (type) {
    case "money":
      return isObj(gold) && isObj(pred) && near(pred.amount as number, gold.amount as number)
        && String(pred.currency).toUpperCase() === String(gold.currency).toUpperCase() && (pred.per ?? null) === (gold.per ?? null);
    case "number":
      return typeof pred === "number" && near(pred, gold as number);
    case "text":
    case "location":
      return typeof pred === "string" && fold(pred) === fold(gold as string);
    case "bool":
      return pred === gold;
    case "date":
      return pred === gold;
    case "date_range":
      return isObj(pred) && isObj(gold) && pred.from === gold.from && pred.to === gold.to;
    case "list": {
      if (!Array.isArray(pred) || !Array.isArray(gold)) return false;
      const a = new Set(pred.map((x) => fold(String(x))));
      const b = new Set(gold.map((x) => fold(String(x))));
      return a.size === b.size && [...a].every((x) => b.has(x));
    }
  }
}

export function scoreField(type: AttrType, label: Pick<LabelField, "v" | "alt">, pred: unknown): boolean {
  return [label.v, ...(label.alt ?? [])].some((g) => valueMatches(type, g ?? null, pred ?? null));
}

function resolveOps(op: ExpectedFilter["op"], eq: Equivalence): Op[] {
  if (Array.isArray(op)) return op;
  if (op.startsWith("@")) {
    const ops = eq[op];
    if (!ops) throw new Error(`unknown equivalence class ${op}`);
    return ops;
  }
  return [op as Op];
}

function filterValueEq(exp: ExpectedFilter["value"], got: Filter["value"]): boolean {
  if (Array.isArray(exp)) return Array.isArray(got) && near(got[0], exp[0]) && near(got[1], exp[1]);
  if (typeof exp === "number") return typeof got === "number" && near(got, exp);
  if (typeof exp === "boolean") return got === exp;
  return typeof got === "string" && fold(got) === fold(exp);
}

/** Exact set match, order-free, against any accepted alternative set. */
export function matchFilterSet(alternatives: ExpectedFilter[][], eq: Equivalence, got: Pick<Filter, "attr" | "op" | "value">[]): boolean {
  return alternatives.some((exp) => {
    if (exp.length !== got.length) return false;
    const used = new Array<boolean>(got.length).fill(false);
    const assign = (i: number): boolean => {
      if (i === exp.length) return true;
      for (let j = 0; j < got.length; j++) {
        const e = exp[i]!;
        const g = got[j]!;
        if (!used[j] && e.attr === g.attr && resolveOps(e.op, eq).includes(g.op) && filterValueEq(e.value, g.value)) {
          used[j] = true;
          if (assign(i + 1)) return true;
          used[j] = false;
        }
      }
      return false;
    };
    return assign(0);
  });
}

/** Every expected keyword appears in a returned phrase; extra phrases fail unless allowed. */
export function unmappedOk(keywords: string[], allowExtra: boolean, got: string[]): boolean {
  const g = got.map(fold);
  const k = keywords.map(fold);
  if (!k.every((kw) => g.some((p) => p.includes(kw)))) return false;
  return allowExtra || g.every((p) => k.some((kw) => p.includes(kw)));
}

/** Problems with the fixtures; empty means every gold answer passes our own checks and scores 100%. */
export function preflight(d: EvalData): string[] {
  const errs: string[] = [];
  for (const c of d.cases) {
    const segs = goldSegments(c);
    if (segs.length !== c.options.length) {
      errs.push(`${c.id}: ${segs.length} gold segments for ${c.options.length} options`);
      continue;
    }
    c.options.forEach((o, i) => {
      const seg = segs[i]!;
      const t = checkCell("text", { value: o.title.v, span: o.title.span ?? null }, seg);
      if (!scoreField("text", o.title, rawValue(t.value))) errs.push(`${c.id} option ${i + 1}: gold title fails`);
      for (const a of c.catalog) {
        const lab = o.fields[a.key];
        if (!lab) {
          errs.push(`${c.id} option ${i + 1}: no label for ${a.key}`);
          continue;
        }
        const cell = checkCell(a.type, { value: lab.v, span: lab.span ?? null }, seg);
        if (!scoreField(a.type, lab, rawValue(cell.value))) errs.push(`${c.id} option ${i + 1}: gold ${a.key} fails`);
      }
    });
  }
  for (const f of d.filterCases) if (!d.boards.has(f.board)) errs.push(`${f.id}: unknown board ${f.board}`);
  return errs;
}
